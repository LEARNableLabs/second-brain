import { describe, it, expect, beforeEach } from 'vitest';
import { exportCommand } from '../../src/commands/export.js';
import { getDatabase, closeDatabase } from '../../src/db/connection.js';
import { migrate } from '../../src/db/migrate.js';
import { getByDate, getCaptureStats } from '../../src/db/operations.js';
import { readDayRemoval } from '../../src/db/removed-days.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

describe('exportCommand', () => {
  let exportPath: string;

  beforeEach(() => {
    // Setup export.json path for tests
    const dataDir = process.env.SECOND_BRAIN_DATA_DIR || path.join(os.homedir(), '.second-brain');
    exportPath = path.join(dataDir, 'export.json');
  });

  it('restores a selected browser backup with its original day and leaves the file intact', async () => {
    const file = path.join(path.dirname(exportPath), 'browser-backup.json');
    const day = '2026-01-01';
    const capture = {
      url: 'https://example.org/saved', title: 'Saved page', domain: 'example.org',
      timestamp: Date.parse('2026-01-02T12:00:00Z'), source: 'manual',
    };
    const snapshot = JSON.stringify({ captures: { [day]: [capture] } });
    fs.writeFileSync(file, snapshot);
    await exportCommand({ file });
    await exportCommand({ file });
    const db = getDatabase();
    try {
      expect(getByDate(db, day)).toHaveLength(1);
      expect(fs.readFileSync(file, 'utf8')).toBe(snapshot);
    } finally { closeDatabase(db); }
  });

  it('remembers removed backup dates and skips stale captures without deleting desktop entries', async () => {
    const file = path.join(path.dirname(exportPath), 'portable-backup.json');
    const removed = '2026-01-01';
    const local = '2026-01-02';
    const capture = { url: 'https://example.org/saved', title: 'Saved page', domain: 'example.org',
      timestamp: Date.parse('2026-01-02T12:00:00Z'), source: 'manual' };
    fs.writeFileSync(file, JSON.stringify({ captures: { [local]: [capture] } }));
    await exportCommand({ file });

    const portable = { format: 'second-brain-library-backup', version: 1, exportedAt: 1,
      captures: { [removed]: [capture] }, reflections: {}, removedDates: [removed, local] };
    fs.writeFileSync(file, JSON.stringify(portable));
    await exportCommand({ file, dryRun: true });
    expect(readDayRemoval(removed)).toBeUndefined();
    await exportCommand({ file });
    expect(readDayRemoval(removed)).toBe('removed');
    expect(readDayRemoval(local)).toBeUndefined();

    fs.writeFileSync(file, JSON.stringify({ captures: { [removed]: [capture] } }));
    await exportCommand({ file });
    const db = getDatabase();
    try {
      expect(getByDate(db, removed)).toHaveLength(0);
      expect(getByDate(db, local)).toHaveLength(1);
    } finally { closeDatabase(db); }
  });

  it('saves mock captures to database and returns summary stats', async () => {
    // Write test export.json
    const testData = {
      captures: {
        '2026-04-10': [
          {
            url: 'https://example.com',
            title: 'Example Page',
            domain: 'example.com',
            timestamp: 1712764800000,
            source: 'live',
          },
          {
            url: 'https://test.com',
            title: 'Test Page',
            domain: 'test.com',
            timestamp: 1712764900000,
            source: 'backfill',
          },
        ],
      },
      exportedAt: 1712764800000,
    };
    fs.writeFileSync(exportPath, JSON.stringify(testData));

    await exportCommand();

    // Verify database has entries
    const db = getDatabase();
    try {
      const stats = getCaptureStats(db);
      expect(stats.total).toBe(2);
      expect(stats.byStatus['captured']).toBe(2);
    } finally {
      closeDatabase(db);
    }
  });

  it('validates entries with Zod and skips invalid ones', async () => {
    // Include one invalid entry (missing url field)
    const testData = {
      captures: {
        '2026-04-10': [
          {
            url: 'https://valid.com',
            title: 'Valid Page',
            domain: 'valid.com',
            timestamp: 1712764800000,
            source: 'live',
          },
          {
            // Invalid: missing url
            title: 'Invalid Page',
            domain: 'invalid.com',
            timestamp: 1712764900000,
            source: 'live',
          },
        ],
      },
      exportedAt: 1712764800000,
    };
    fs.writeFileSync(exportPath, JSON.stringify(testData));

    await exportCommand();

    // Should only save the valid entry
    const db = getDatabase();
    try {
      const stats = getCaptureStats(db);
      expect(stats.total).toBe(1);
    } finally {
      closeDatabase(db);
    }
  });

  it('deduplicates URL+date pairs', async () => {
    // First export
    const testData = {
      captures: {
        '2026-04-10': [
          {
            url: 'https://example.com',
            title: 'Example Page',
            domain: 'example.com',
            timestamp: 1712764800000,
            source: 'live',
          },
        ],
      },
      exportedAt: 1712764800000,
    };
    fs.writeFileSync(exportPath, JSON.stringify(testData));
    await exportCommand();

    // Second export with same URL+date
    fs.writeFileSync(exportPath, JSON.stringify(testData));
    await exportCommand();

    // Should still only have one entry
    const db = getDatabase();
    try {
      const stats = getCaptureStats(db);
      expect(stats.total).toBe(1);
    } finally {
      closeDatabase(db);
    }
  });

  it('counts manual saves separately in output', async () => {
    const testData = {
      captures: {
        '2026-04-10': [
          {
            url: 'https://live.com',
            title: 'Live Page',
            domain: 'live.com',
            timestamp: 1712764800000,
            source: 'live',
          },
          {
            url: 'https://manual.com',
            title: 'Manual Save',
            domain: 'manual.com',
            timestamp: 1712764900000,
            source: 'manual',
          },
        ],
      },
      exportedAt: 1712764800000,
    };
    fs.writeFileSync(exportPath, JSON.stringify(testData));

    await exportCommand();

    // Verify database has both entries with correct sources
    const db = getDatabase();
    try {
      const stats = getCaptureStats(db);
      expect(stats.total).toBe(2);
      expect(stats.bySource['manual']).toBe(1);
      expect(stats.bySource['live']).toBe(1);
    } finally {
      closeDatabase(db);
    }
  });

  it('outputs database path', async () => {
    const testData = {
      captures: {
        '2026-04-10': [
          {
            url: 'https://example.com',
            title: 'Example',
            domain: 'example.com',
            timestamp: 1712764800000,
            source: 'live',
          },
        ],
      },
      exportedAt: 1712764800000,
    };
    fs.writeFileSync(exportPath, JSON.stringify(testData));

    // Capture console output
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: any[]) => logs.push(args.join(' '));

    try {
      await exportCommand();
      const output = logs.join('\n');
      expect(output).toContain('Database:');
      expect(output).toContain('data.db');
    } finally {
      console.log = originalLog;
    }
  });

  it('outputs schema version number', async () => {
    const testData = {
      captures: {
        '2026-04-10': [
          {
            url: 'https://example.com',
            title: 'Example',
            domain: 'example.com',
            timestamp: 1712764800000,
            source: 'live',
          },
        ],
      },
      exportedAt: 1712764800000,
    };
    fs.writeFileSync(exportPath, JSON.stringify(testData));

    // Capture console output
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: any[]) => logs.push(args.join(' '));

    try {
      await exportCommand();
      const output = logs.join('\n');
      expect(output).toMatch(/Schema: v\d+/);
    } finally {
      console.log = originalLog;
    }
  });

  it('handles empty captures gracefully', async () => {
    // No export.json file
    if (fs.existsSync(exportPath)) {
      fs.unlinkSync(exportPath);
    }

    // Capture console output
    const logs: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: any[]) => logs.push(args.join(' '));
    console.error = (...args: any[]) => logs.push(args.join(' '));

    try {
      await exportCommand();
      const output = logs.join('\n');
      expect(output).toContain('No export file found');
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
  });
});
