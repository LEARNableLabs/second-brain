import Database from 'better-sqlite3';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { backupCommand, restoreBackupCommand } from '../../src/commands/backup.js';
import { closeDatabase, getDatabase } from '../../src/db/connection.js';
import { migrate } from '../../src/db/migrate.js';
import { saveDatedCaptures } from '../../src/db/operations.js';
import { saveContent } from '../../src/db/content-operations.js';
import { DAILY_NOTE_MARKER } from '../../src/privacy/day-files.js';

it('backs up the live database and authored files without copying unrelated or deleted data', async () => {
  const data = process.env.SECOND_BRAIN_DATA_DIR!;
  const notes = path.join(data, 'vault');
  const output = path.join(data, 'backup');
  const day = '2026-11-12';
  const removed = '2026-11-11';
  const replay = path.join('recaps', day + '-video', 'a'.repeat(64), 'replay.webm');
  const note = DAILY_NOTE_MARKER + '\nMy notes';
  const capture = { title: 'A source', url: 'https://example.org/topic', domain: 'example.org',
    source: 'manual' as const, timestamp: 1 };
  await fs.mkdir(path.dirname(path.join(notes, replay)), { recursive: true });
  await fs.writeFile(path.join(data, 'config.json'), JSON.stringify({ outputDir: notes,
    llm: { provider: 'claude', apiKey: 'do not copy' } }));
  await fs.writeFile(path.join(notes, replay), 'local media');
  await fs.writeFile(path.join(notes, day + '.md'), note);
  await fs.writeFile(path.join(notes, removed + '.md'), note);
  await fs.writeFile(path.join(notes, '2026-11-10.md'), 'Handwritten');
  await fs.symlink(path.join(notes, day + '.md'), path.join(notes, '2026-11-09.md'));
  await fs.writeFile(path.join(notes, 'recaps', day + '.html'),
    `<!doctype html><title>Daily Replay · ${day}</title>`);
  const standalone = `<!doctype html><title>Daily Replay video · ${day}</title>`;
  const standalonePath = path.join('recaps', day + '-standalone.html');
  await fs.writeFile(path.join(notes, standalonePath), standalone);

  const live = getDatabase();
  try {
    migrate(live);
    live.prepare('INSERT INTO removed_days (date) VALUES (?)').run(removed);
    saveDatedCaptures(live, [{ date: day, capture }]);
    saveContent(live, capture.url, day, { title: capture.title, body: 'Read offline',
      contentType: 'article', wordCount: 2, extractedAt: 1 });
    await backupCommand(output);
  } finally {
    closeDatabase(live);
  }

  expect((await fs.readdir(output)).sort()).toEqual(['data.db', 'manifest.json', 'notes']);
  expect(JSON.parse(await fs.readFile(path.join(output, 'manifest.json'), 'utf8')))
    .toMatchObject({ format: 'second-brain-desktop-backup', version: 1 });
  expect((await fs.readdir(path.join(output, 'notes'))).sort()).toEqual([day + '.md', 'recaps']);
  expect(await fs.readFile(path.join(output, 'notes', replay), 'utf8')).toBe('local media');
  expect(await fs.readFile(path.join(output, 'notes', standalonePath), 'utf8')).toBe(standalone);
  expect(await fs.readFile(path.join(output, 'notes', day + '.md'), 'utf8')).toBe(note);

  const exported = new Database(path.join(output, 'data.db'), { readonly: true });
  try {
    expect(exported.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(exported.prepare('SELECT url FROM captures').pluck().all()).toEqual([capture.url]);
    expect(exported.prepare('SELECT body FROM content').pluck().all()).toEqual(['Read offline']);
    expect(exported.prepare('SELECT date FROM removed_days').pluck().all()).toEqual([removed]);
  } finally {
    exported.close();
  }
  await expect(backupCommand(output)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(path.join(output, 'notes', replay), 'utf8')).toBe('local media');

  const restored = path.join(data, 'restored profile');
  await restoreBackupCommand(output, restored);
  expect(JSON.parse(await fs.readFile(path.join(restored, 'config.json'), 'utf8')))
    .toEqual({ outputDir: path.join(restored, 'notes') });
  expect(await fs.readFile(path.join(restored, 'notes', replay), 'utf8')).toBe('local media');
  expect(await fs.readFile(path.join(restored, 'notes', standalonePath), 'utf8')).toBe(standalone);
  expect(await fs.readFile(path.join(restored, 'notes', day + '.md'), 'utf8')).toBe(note);
  const recovered = new Database(path.join(restored, 'data.db'), { readonly: true });
  try {
    expect(recovered.prepare('SELECT url FROM captures').pluck().all()).toEqual([capture.url]);
    expect(recovered.prepare('SELECT date FROM removed_days').pluck().all()).toEqual([removed]);
  } finally {
    recovered.close();
  }
  await expect(restoreBackupCommand(output, restored)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(path.join(restored, 'notes', replay), 'utf8')).toBe('local media');

  await fs.writeFile(path.join(output, 'data.db'), 'not a database');
  const invalid = path.join(data, 'invalid restore');
  await expect(restoreBackupCommand(output, invalid)).rejects.toThrow();
  expect(await fs.readdir(data)).not.toContain('invalid restore');
  expect((await fs.readdir(data)).some(name => name.startsWith('.second-brain-restore-'))).toBe(false);
});
