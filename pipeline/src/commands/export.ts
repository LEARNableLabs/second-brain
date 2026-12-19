import { getDatabase, closeDatabase, getDatabasePath } from '../db/connection.js';
import { migrate, getSchemaVersion } from '../db/migrate.js';
import { saveDatedCaptures } from '../db/operations.js';
import { dateFromCaptureBucket, localDate, parseDate } from '../config/date.js';
import { CaptureEntrySchema } from '@second-brain/shared/schemas';
import type { CaptureEntry } from '@second-brain/shared';
import { createRequestLogger } from '@second-brain/shared/logger';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import os from 'os';

interface ExportOptions {
  dryRun?: boolean;
  file?: string;
}

/**
 * Import a legacy capture snapshot. Current extensions sync directly to SQLite.
 */
export async function exportCommand(options: ExportOptions = {}): Promise<void> {
  const requestId = crypto.randomUUID();
  const logger = createRequestLogger('cmd:export', requestId);
  logger.info({ requestId }, 'export command started');
  const db = getDatabase();

  try {
    // Run migrations
    const { applied, current } = migrate(db);
    if (applied > 0) {
      logger.info({ applied, current }, 'applied migrations');
      console.error(`Applied ${applied} migration(s). Schema now at v${current}.`);
    }

    // Read an optional legacy snapshot.
    const { captures, removedDates } = await readCaptureSnapshot(options.file);

    if (Object.keys(captures).length === 0 && removedDates.size === 0) {
      console.log(options.file ? 'No captures to import.' : 'No captures to export.');
      console.log(`  Database: ${getDatabasePath()}`);
      console.log(`  Schema: v${getSchemaVersion(db)}`);
      return;
    }

    // Flatten day-keyed captures into array
    const allEntries: { capture: CaptureEntry; date: string }[] = [];
    let invalidCount = 0;
    let excludedCount = 0;

    for (const [dateKey, entries] of Object.entries(captures)) {
      for (const entry of entries) {
        const result = CaptureEntrySchema.safeParse(entry);
        if (result.success) {
          const capture = result.data;
          const date = options.file ? dateFromCaptureBucket(dateKey, capture.timestamp) : localDate(new Date(capture.timestamp));
          if (removedDates.has(date)) {
            excludedCount++;
            continue;
          }
          allEntries.push({ capture, date });
        } else {
          invalidCount++;
        }
      }
    }

    if (invalidCount > 0) {
      console.error(`Warning: ${invalidCount} invalid entries skipped during validation.`);
    }

    if (options.dryRun) {
      console.log(`[DRY RUN] Would ${options.file ? 'import' : 'export'} ${allEntries.length} captures`);
      return;
    }

    const { inserted, skipped, removed } = db.transaction(() => {
      // Record removals on dates with an empty desktop library. An import never issues deletions.
      if (removedDates.size) {
        const archiveDay = db.prepare(`INSERT OR IGNORE INTO removed_days (date, cleanup_pending) SELECT ?, 0
          WHERE NOT EXISTS (SELECT 1 FROM captures WHERE date = ?)
            AND NOT EXISTS (SELECT 1 FROM content WHERE date = ?)`);
        for (const day of removedDates) archiveDay.run(day, day, day);
      }
      return saveDatedCaptures(db, allEntries);
    }).immediate();
    const manualCount = allEntries.filter(entry => entry.capture.source === 'manual').length;

    // D-09: Summary stats output
    console.log(`${options.file ? 'Imported' : 'Exported'} ${inserted + skipped} captures (${inserted} new, ${skipped} existing)`);
    const removedCount = (removed ?? 0) + excludedCount;
    if (removedCount) console.log(`Skipped ${removedCount} captures from removed days.`);
    if (manualCount > 0) {
      console.log(`  ⭐ ${manualCount} manual saves`);
    }
    console.log(`  Database: ${getDatabasePath()}`);
    console.log(`  Schema: v${getSchemaVersion(db)}`);

  } catch (err) {
    logger.error({ err }, 'export failed');
    console.error('Export failed:', err);
    process.exitCode = 1;
  } finally {
    logger.info('export command finished');
    closeDatabase(db);
  }
}

/**
 * Read a legacy export.json without deleting the retryable source snapshot.
 */
async function readCaptureSnapshot(file?: string): Promise<{ captures: Record<string, unknown[]>; removedDates: Set<string> }> {
  const exportPath = file ?? path.join(
    process.env.SECOND_BRAIN_DATA_DIR || path.join(os.homedir(), '.second-brain'),
    'export.json'
  );

  if (!file && !fs.existsSync(exportPath)) {
    console.error('No export file found. Current extensions sync directly to the database.');
    console.error('Open the extension popup and select Sync now to verify the connection.');
    return { captures: {}, removedDates: new Set() };
  }

  try {
    const raw = fs.readFileSync(exportPath, 'utf-8');
    const data = JSON.parse(raw);

    // Validate overall structure
    if (data.captures && typeof data.captures === 'object') {
      // Keep the snapshot for retries and dry runs. Database imports are idempotent.
      if (Array.isArray(data.captures) || Object.values(data.captures).some(entries => !Array.isArray(entries))) {
        throw new Error('Each capture date must contain an array');
      }
      const removedDates = new Set<string>();
      if (file && (data.format === 'second-brain-browser-backup' || data.format === 'second-brain-library-backup')) {
        if (data.version !== 1 || !Array.isArray(data.removedDates)) throw new Error('Invalid library backup metadata');
        for (const date of data.removedDates) {
          if (typeof date !== 'string') throw new Error('Invalid removed date in the library backup');
          removedDates.add(parseDate(date));
        }
      }
      return { captures: data.captures, removedDates };
    }

    throw new Error('Export file has unexpected structure. Expected { captures: { ... } }');
  } catch (err) {
    throw new Error(`Failed to read export file: ${err}`);
  }
}
