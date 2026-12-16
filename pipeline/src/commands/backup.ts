import Database from 'better-sqlite3';
import { constants, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseDate } from '../config/date.js';
import { ConfigSchema, getOutputDir, loadConfig } from '../config/reader.js';
import { closeDatabase, getDatabase, getDataDir } from '../db/connection.js';
import { getLatestSchemaVersion, getSchemaVersion, migrate } from '../db/migrate.js';
import { isDailyNote, isReplayBundle, isReplayPage, MEDIA_VERSION, replayMedia } from '../privacy/day-files.js';

async function entries(directory: string) {
  try {
    if (!(await fs.lstat(directory)).isDirectory()) return [];
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function copyOwnedFile(
  source: string, target: string, owns?: (content: string) => boolean,
): Promise<void> {
  const file = await fs.open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ELOOP') return undefined;
      throw error;
    });
  if (!file) return;
  try {
    if (!(await file.stat()).isFile()) return;
    if (owns) {
      const contents = await file.readFile();
      if (!owns(contents.toString('utf8'))) return;
      await fs.mkdir(path.dirname(target), { mode: 0o700, recursive: true });
      await fs.writeFile(target, contents, { mode: 0o600, flag: 'wx' });
    } else {
      await fs.mkdir(path.dirname(target), { mode: 0o700, recursive: true });
      await pipeline(file.createReadStream({ autoClose: false }), createWriteStream(target, { mode: 0o600, flags: 'wx' }));
    }
  } finally {
    await file.close();
  }
}

async function copyNotes(source: string, target: string, removed: Set<string>) {
  function candidateDate(name: string): string | undefined {
    try {
      const date = parseDate(name.slice(0, 10));
      if (!removed.has(date)) return date;
    } catch {
      // The configured folder may also be a personal notes vault.
    }
  }

  for (const entry of await entries(source)) {
    const date = candidateDate(entry.name);
    if (date && entry.isFile() && entry.name === `${date}.md`) {
      await copyOwnedFile(path.join(source, entry.name), path.join(target, entry.name), isDailyNote);
    }
  }

  const recaps = path.join(source, 'recaps');
  const targetRecaps = path.join(target, 'recaps');
  for (const entry of await entries(recaps)) {
    const date = candidateDate(entry.name);
    if (!date) continue;
    const from = path.join(recaps, entry.name);
    const to = path.join(targetRecaps, entry.name);
    const suffix = entry.name.slice(10);
    if (entry.isFile() && suffix === '.second-brain.json') {
      await copyOwnedFile(from, to, content => isReplayBundle(content, date));
    } else if (entry.isFile() && (suffix === '.html' || replayMedia.some(media => suffix === media.suffix + '.html'))) {
      await copyOwnedFile(from, to, content => isReplayPage(content, date, suffix !== '.html'));
    } else if (entry.isDirectory()) {
      const media = replayMedia.find(candidate => suffix === candidate.suffix);
      if (!media) continue;
      for (const version of await entries(from)) {
        if (!version.isDirectory() || !MEDIA_VERSION.test(version.name)) continue;
        for (const file of [`replay.${media.format}`, 'replay.vtt']) {
          await copyOwnedFile(path.join(from, version.name, file), path.join(to, version.name, file));
        }
      }
    }
  }
}

export async function backupCommand(directory: string): Promise<void> {
  const output = path.resolve(directory);
  const configuredNotes = getOutputDir(await loadConfig());
  const notes = await fs.realpath(configuredNotes).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return configuredNotes;
    throw error;
  });
  // Reserve the destination exclusively. The manifest is published last.
  await fs.mkdir(output, { mode: 0o700 });
  try {
    const databasePath = path.join(output, 'data.db');
    const createdAt = new Date().toISOString();
    const db = getDatabase();
    try {
      migrate(db);
      const placeholder = await fs.open(databasePath, 'wx', 0o600);
      await placeholder.close();
      // SQLite reads a consistent snapshot, including changes still in the WAL.
      // VACUUM also leaves discarded rows and free pages out of the export.
      db.prepare('VACUUM INTO ?').run(databasePath);
    } finally {
      closeDatabase(db);
    }
    const snapshot = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      const dates = snapshot.prepare('SELECT date FROM removed_days').pluck().all() as string[];
      const notesDestination = path.join(output, 'notes');
      await fs.mkdir(notesDestination, { mode: 0o700 });
      await copyNotes(notes, notesDestination, new Set(dates));
      const manifest = path.join(output, '.manifest.pending');
      await fs.writeFile(manifest, JSON.stringify({
        format: 'second-brain-desktop-backup',
        version: 1,
        createdAt,
        database: 'data.db',
        databaseVersion: getSchemaVersion(snapshot),
        notes: 'notes',
      }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await fs.rename(manifest, path.join(output, 'manifest.json'));
    } finally {
      snapshot.close();
    }
  } catch (error) {
    await fs.rm(output, { recursive: true, force: true });
    throw error;
  }
  console.error(`Wrote a local backup to ${output}`);
}

export async function restoreBackupCommand(directory: string, target: string): Promise<void> {
  const source = await fs.realpath(directory);
  const output = getDataDir(target);
  const parent = await fs.realpath(path.dirname(output));
  const relative = path.relative(source, path.join(parent, path.basename(output)));
  if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw new Error('Choose a new profile directory outside the backup.');
  }
  const config = ConfigSchema.parse({ outputDir: path.join(output, 'notes') });

  // Keep the database, notes, and config together until the restored profile is ready.
  const staging = await fs.mkdtemp(path.join(parent, '.second-brain-restore-'));
  try {
    const manifestSource = await fs.open(path.join(source, 'manifest.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let manifest;
    try {
      const info = await manifestSource.stat();
      if (!info.isFile() || info.size > 4096) throw new Error('Invalid desktop backup manifest.');
      manifest = JSON.parse(await manifestSource.readFile('utf8'));
    } finally {
      await manifestSource.close();
    }
    if (manifest?.format !== 'second-brain-desktop-backup' || manifest.version !== 1
      || manifest.database !== 'data.db' || manifest.notes !== 'notes'
      || !Number.isInteger(manifest.databaseVersion) || manifest.databaseVersion < 4) {
      throw new Error('Invalid desktop backup manifest.');
    }
    if (manifest.databaseVersion > getLatestSchemaVersion()) {
      throw new Error('This backup requires a newer version of Second Brain.');
    }

    const notes = path.join(source, 'notes');
    if (!(await fs.lstat(notes)).isDirectory()) throw new Error('Invalid desktop backup notes folder.');
    const database = path.join(staging, 'data.db');
    await copyOwnedFile(path.join(source, 'data.db'), database);
    const snapshot = new Database(database, { readonly: true, fileMustExist: true });
    let removed: string[];
    try {
      snapshot.pragma('trusted_schema = OFF');
      if (getSchemaVersion(snapshot) !== manifest.databaseVersion
        || snapshot.pragma('integrity_check(1)', { simple: true }) !== 'ok') {
        throw new Error('Invalid desktop backup database.');
      }
      removed = snapshot.prepare('SELECT date FROM removed_days').pluck().all() as string[];
    } finally {
      snapshot.close();
    }
    const restoredNotes = path.join(staging, 'notes');
    await fs.mkdir(restoredNotes, { mode: 0o700 });
    await copyNotes(notes, restoredNotes, new Set(removed));
    await fs.writeFile(path.join(staging, 'config.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });

    // Reserve the final name exclusively. rename then replaces only our empty directory.
    await fs.mkdir(output, { mode: 0o700 });
    try {
      await fs.rename(staging, output);
    } catch (error) {
      await fs.rmdir(output);
      throw error;
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
  console.error(`Restored a local Second Brain profile to ${output}`);
}
