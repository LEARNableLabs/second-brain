import { describe, it, expect, afterEach } from 'vitest';
import { getDatabase, closeDatabase, getDatabasePath } from '../../src/db/connection.js';
import { migrate, getSchemaVersion } from '../../src/db/migrate.js';
import fs from 'fs';

function applyMigrationsThrough(db: ReturnType<typeof getDatabase>, version: number) {
  const directory = new URL('../../src/db/migrations/', import.meta.url);
  for (const file of fs.readdirSync(directory).sort()) {
    if (file.endsWith('.sql') && Number.parseInt(file, 10) <= version) {
      db.exec(fs.readFileSync(new URL(file, directory), 'utf8'));
    }
  }
}

describe('Database Connection', () => {
  afterEach(() => {
    // Clean up any open connections
    const dbPath = getDatabasePath();
    if (fs.existsSync(dbPath)) {
      fs.unlinkSync(dbPath);
    }
  });

  it('Test 1: getDatabase() creates data directory if missing and returns open DB connection', () => {
    const db = getDatabase();
    expect(db).toBeDefined();
    expect(getDatabasePath()).toContain('second-brain');
    expect(fs.existsSync(getDatabasePath())).toBe(true);
    closeDatabase(db);
  });

  it('Test 2: getDatabase() enables WAL journal mode', () => {
    const db = getDatabase();
    const result = db.pragma('journal_mode', { simple: true });
    expect(result).toBe('wal');
    closeDatabase(db);
  });

  it('Test 3: migrate() applies all migrations and sets user_version', () => {
    const db = getDatabase();
    const result = migrate(db);
    expect(result.applied).toBe(8);
    expect(result.current).toBe(8);
    expect(getSchemaVersion(db)).toBe(8);
    closeDatabase(db);
  });

  it('Test 4: migrate() skips already-applied migrations (idempotent)', () => {
    const db = getDatabase();
    migrate(db);
    const secondRun = migrate(db);
    expect(secondRun.applied).toBe(0);
    expect(secondRun.current).toBe(8);
    closeDatabase(db);
  });

  it('queues existing captured days when upgrading a version 6 library', () => {
    const db = getDatabase();
    try {
      applyMigrationsThrough(db, 6);
      db.prepare(`INSERT INTO captures (url, title, domain, timestamp, date, source)
        VALUES ('https://example.org', 'An earlier capture', 'example.org', 1, '2026-04-10', 'manual')`).run();
      expect(migrate(db)).toEqual({ applied: 2, current: 8 });
      expect(db.prepare('SELECT * FROM recap_revisions').all()).toEqual([
        { date: '2026-04-10', revision: 1, completed: 0, attempted_at: 0 },
      ]);
    } finally { closeDatabase(db); }
  });

  it('requeues completed days with local content when upgrading a version 7 library', () => {
    const db = getDatabase();
    try {
      applyMigrationsThrough(db, 7);
      db.exec(`INSERT INTO captures (url, title, domain, timestamp, date, source) VALUES
        ('https://example.org/guide', 'A guide', 'example.org', 1, '2026-04-10', 'live'),
        ('https://example.org/map', 'A map', 'example.org', 2, '2026-04-11', 'manual');
        INSERT INTO content (url, date, body, content_type) VALUES
          ('https://example.org/guide', '2026-04-10', 'Local guide text', 'article');
        UPDATE recap_revisions SET completed = revision;`);
      expect(migrate(db)).toEqual({ applied: 1, current: 8 });
      expect(db.prepare('SELECT date FROM recap_revisions WHERE revision > completed').all()).toEqual([{ date: '2026-04-10' }]);
    } finally { closeDatabase(db); }
  });

  it('Test 5: getDatabase() rejects path traversal in SECOND_BRAIN_DATA_DIR', () => {
    const originalEnv = process.env.SECOND_BRAIN_DATA_DIR;
    try {
      process.env.SECOND_BRAIN_DATA_DIR = '/etc/passwd';
      expect(() => getDatabase()).toThrow(/Invalid SECOND_BRAIN_DATA_DIR/);
    } finally {
      process.env.SECOND_BRAIN_DATA_DIR = originalEnv;
    }
  });
});
