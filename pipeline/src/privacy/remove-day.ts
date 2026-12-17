import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig, getOutputDir } from '../config/reader.js';
import { parseDate } from '../config/date.js';
import { getDatabase } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { getRemovalState } from '../db/removed-days.js';
import { isDailyNote, isReplayBundle, isReplayPage, MEDIA_VERSION, replayMedia, replayPageSuffixes, replayStagingPrefix } from './day-files.js';

async function statIfPresent(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function removeGeneratedFile(file: string, owns: (content: string) => boolean) {
  if (!(await statIfPresent(file))?.isFile()) return;
  let content: string;
  try {
    content = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (owns(content)) await fs.rm(file, { force: true });
}

async function removeEmptyDirectory(directory: string) {
  try {
    await fs.rmdir(directory);
  } catch (error) {
    if (!['ENOTEMPTY', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

async function removeVideoFiles(directory: string, format: 'webm' | 'mp4') {
  if (!(await statIfPresent(directory))?.isDirectory()) return;
  const versions = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const version of versions) {
    if (!version.isDirectory() || !MEDIA_VERSION.test(version.name)) continue;
    const folder = path.join(directory, version.name);
    for (const name of [`replay.${format}`, 'replay.vtt']) {
      const file = path.join(folder, name);
      if ((await statIfPresent(file))?.isFile()) await fs.rm(file, { force: true });
    }
    await removeEmptyDirectory(folder);
  }
  await removeEmptyDirectory(directory);
}

async function removeGeneratedDayFiles(outputDir: string, date: string) {
  await removeGeneratedFile(path.join(outputDir, `${date}.md`), isDailyNote);
  const recaps = path.join(outputDir, 'recaps');
  const directory = await statIfPresent(recaps);
  if (!directory) return;
  if (!directory.isDirectory()) throw new Error('The configured recap directory is not a regular directory');
  const staging = replayStagingPrefix(date);
  for (const entry of await fs.readdir(recaps, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(staging) && /^[A-Za-z0-9]{6}$/.test(entry.name.slice(staging.length))) {
      await fs.rm(path.join(recaps, entry.name), { recursive: true, force: true, maxRetries: 3 });
    }
  }
  for (const suffix of replayPageSuffixes) {
    await removeGeneratedFile(path.join(recaps, date + suffix),
      content => isReplayPage(content, date, suffix !== '.html'));
  }
  await removeGeneratedFile(path.join(recaps, `${date}.second-brain.json`),
    content => isReplayBundle(content, date));
  for (const { suffix, format } of replayMedia) {
    await removeVideoFiles(path.join(recaps, date + suffix), format);
  }
}

async function truncateRemovalWal(db: ReturnType<typeof getDatabase>) {
  const busyTimeout = db.pragma('busy_timeout', { simple: true }) as number;
  const deadline = performance.now() + busyTimeout;
  // A concurrent checkpoint can return SQLITE_BUSY without honoring SQLite's busy timeout.
  db.pragma('busy_timeout = 0');
  try {
    while (true) {
      const [checkpoint] = db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[];
      if (checkpoint?.busy === 0) return;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error('A database reader delayed cleanup. Retry removal to finish.');
      await delay(Math.min(50, remaining));
    }
  } finally {
    db.pragma(`busy_timeout = ${busyTimeout}`);
  }
}

export async function removeDay(date: string): Promise<void> {
  const day = parseDate(date);
  const db = getDatabase();
  try {
    migrate(db);
    const compact = db.transaction(() => {
      const previous = getRemovalState(db, day);
      db.prepare(`INSERT INTO removed_days (date) VALUES (?)
        ON CONFLICT(date) DO UPDATE SET cleanup_pending = 1`).run(day);
      const content = db.prepare('DELETE FROM content WHERE date = ?').run(day);
      const captures = db.prepare('DELETE FROM captures WHERE date = ?').run(day);
      // FTS5 normally keeps old index entries behind delete markers until a merge.
      // Rebuild also clears the index for days removed by an earlier release.
      if (captures.changes || previous) {
        db.exec("INSERT INTO captures_fts(captures_fts) VALUES ('rebuild')");
      }
      return Boolean(content.changes || captures.changes || previous);
    }).immediate();

    if (compact) {
      // Historical updates may have left data in pages that are already free.
      db.exec('VACUUM');
      await truncateRemovalWal(db);
    }
    // Keep the date blocked even if disk cleanup fails. Retrying is safe.
    await removeGeneratedDayFiles(getOutputDir(await loadConfig()), day);
    db.prepare('UPDATE removed_days SET cleanup_pending = 0 WHERE date = ?').run(day);
  } finally {
    db.close();
  }
}
