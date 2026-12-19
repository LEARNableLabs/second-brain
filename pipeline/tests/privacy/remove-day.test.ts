import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeDatabase, getDatabase, getDatabasePath } from '../../src/db/connection.js';
import { migrate } from '../../src/db/migrate.js';
import { saveDatedCaptures } from '../../src/db/operations.js';
import { saveContent } from '../../src/db/content-operations.js';
import { searchCaptures } from '../../src/db/search-operations.js';
import { getRemovalState, readDayRemoval } from '../../src/db/removed-days.js';
import { saveDayNote } from '../../src/generators/writer.js';
import { DAILY_NOTE_MARKER, replayStagingPrefix } from '../../src/privacy/day-files.js';
import { removeDay } from '../../src/privacy/remove-day.js';

const date = '2026-04-10';
const other = '2026-04-11';
const capture = { title: 'Familiar topic', url: 'https://example.org/theme', domain: 'example.org', timestamp: 1, source: 'manual' as const };

async function configure() {
  const output = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'notes');
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'config.json'), JSON.stringify({ outputDir: output }));
  return output;
}

function readSnapshotOfCapturedDay() {
  const writer = getDatabase();
  try {
    migrate(writer);
    saveDatedCaptures(writer, [{ date, capture }]);
  } finally { closeDatabase(writer); }

  const reader = getDatabase();
  reader.exec('BEGIN');
  expect(reader.prepare('SELECT title FROM captures WHERE date = ?').pluck().get(date)).toBe(capture.title);
  return reader;
}

describe('remove a day', () => {
  it('removes owned files and search results, and rejects republishing and stale ingestion', async () => {
    const output = await configure();
    const recap = path.join(output, 'recaps');
    const media = path.join(recap, date + '-video', 'a'.repeat(64));
    await fs.mkdir(media, { recursive: true });
    await fs.writeFile(path.join(media, 'replay.webm'), 'generated fixture');
    await fs.writeFile(path.join(media, 'field-notes.txt'), 'user file');
    const staged = await fs.mkdtemp(path.join(recap, replayStagingPrefix(date)));
    await fs.mkdir(path.join(staged, 'daily-replay-crashed'));
    await fs.writeFile(path.join(staged, 'story.json'), 'abandoned storyboard');
    await fs.writeFile(path.join(staged, 'daily-replay-crashed', 'narration.wav'), 'abandoned audio');
    const otherStage = await fs.mkdtemp(path.join(recap, replayStagingPrefix(other)));
    await fs.writeFile(path.join(otherStage, 'story.json'), 'other storyboard');
    const linkedStage = path.join(recap, `${replayStagingPrefix(date)}Abc123`);
    await fs.symlink(otherStage, linkedStage);
    await fs.writeFile(path.join(output, date + '.md'), DAILY_NOTE_MARKER + '\nA generated note');
    await fs.writeFile(path.join(output, other + '.md'), 'A handwritten note');
    const db = getDatabase();
    try {
      migrate(db);
      saveDatedCaptures(db, [{ date, capture }, { date: other, capture }]);
      saveContent(db, capture.url, date, {
        title: capture.title, body: 'Source body', contentType: 'general', wordCount: 2, extractedAt: 1,
      });
    } finally { closeDatabase(db); }

    await removeDay(date);
    expect(readDayRemoval(date)).toBe('removed');
    expect(await saveDayNote(date, path.join(output, date + '.md'), 'Old writer output')).toBe(false);
    await expect(fs.stat(path.join(output, date + '.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(media, 'replay.webm'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(staged)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(otherStage, 'story.json'), 'utf8')).toBe('other storyboard');
    expect((await fs.lstat(linkedStage)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(media, 'field-notes.txt'), 'utf8')).toBe('user file');
    expect(await fs.readFile(path.join(output, other + '.md'), 'utf8')).toBe('A handwritten note');

    const verification = getDatabase();
    try {
      expect(verification.prepare('SELECT date FROM recap_revisions ORDER BY date').pluck().all()).toEqual([other]);
      expect(saveDatedCaptures(verification, [{ date, capture }])).toMatchObject({ inserted: 0, removedDates: [date] });
      expect(searchCaptures(verification, 'Familiar').map(result => result.date)).toEqual([other]);
      expect(verification.prepare('SELECT * FROM content WHERE date = ?').all(date)).toEqual([]);
    } finally { closeDatabase(verification); }
  });

  it('clears removed text from the SQLite file and keeps other days searchable', async () => {
    await configure();
    const removedTitle = 'discardablelearningtokenxtwqzg';
    const removedBody = 'discardablesourcebodyyqrjm';
    const db = getDatabase();
    try {
      migrate(db);
      saveDatedCaptures(db, [{ date, capture: { ...capture, title: removedTitle } }, { date: other, capture }]);
      saveContent(db, capture.url, date, {
        title: removedTitle, body: removedBody, contentType: 'general', wordCount: 1, extractedAt: 1,
      });
    } finally { closeDatabase(db); }

    const dbPath = getDatabasePath();
    const before = await fs.readFile(dbPath);
    expect(before.includes(removedTitle)).toBe(true);
    expect(before.includes(removedBody)).toBe(true);

    await removeDay(date);

    const database = await fs.readFile(dbPath);
    const wal = await fs.readFile(dbPath + '-wal').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return Buffer.alloc(0);
    });
    for (const file of [database, wal]) {
      expect(file.includes(removedTitle)).toBe(false);
      expect(file.includes(removedBody)).toBe(false);
    }
    const verification = getDatabase();
    try {
      expect(searchCaptures(verification, 'Familiar').map(result => result.date)).toEqual([other]);
    } finally { closeDatabase(verification); }
  });

  it('keeps cleanup pending for an unsafe output path and completes on retry', async () => {
    const output = await configure();
    const linked = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'unrelated');
    await fs.mkdir(linked);
    await fs.writeFile(path.join(linked, date + '.html'), 'unrelated');
    await fs.symlink(linked, path.join(output, 'recaps'));
    await expect(removeDay(date)).rejects.toThrow('not a regular directory');
    expect(readDayRemoval(date)).toBe('pending');
    expect(await fs.readFile(path.join(linked, date + '.html'), 'utf8')).toBe('unrelated');
    await fs.unlink(path.join(output, 'recaps'));
    await removeDay(date);
    expect(readDayRemoval(date)).toBe('removed');
  });

  it('finishes physical cleanup after a short-lived reader releases its snapshot', async () => {
    const output = await configure();
    const note = path.join(output, date + '.md');
    await fs.writeFile(note, DAILY_NOTE_MARKER + '\nA generated note');
    const reader = readSnapshotOfCapturedDay();
    const release = setTimeout(() => reader.exec('ROLLBACK'), 100);
    try {
      await removeDay(date);
      expect(reader.inTransaction).toBe(false);
      expect(readDayRemoval(date)).toBe('removed');
      expect((await fs.readFile(getDatabasePath())).includes(capture.title)).toBe(false);
      await expect(fs.stat(note)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      clearTimeout(release);
      reader.close();
    }
  });

  it('keeps a day blocked if a reader holds its snapshot past the cleanup timeout', async () => {
    await configure();
    const reader = readSnapshotOfCapturedDay();
    try {
      await expect(removeDay(date)).rejects.toThrow('A database reader delayed cleanup');
      const observer = getDatabase();
      try {
        expect(getRemovalState(observer, date)).toBe('pending');
        expect(saveDatedCaptures(observer, [{ date, capture }])).toMatchObject({ inserted: 0, removedDates: [date] });
      } finally { observer.close(); }
    } finally { reader.close(); }
    await removeDay(date);
    expect(readDayRemoval(date)).toBe('removed');
  }, 15_000);

  it('leaves handwritten notes at the selected date alone', async () => {
    const output = await configure();
    const file = path.join(output, date + '.md');
    await fs.writeFile(file, 'My notes');
    await removeDay(date);
    expect(await fs.readFile(file, 'utf8')).toBe('My notes');
  });
});
