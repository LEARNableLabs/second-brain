import Database from 'better-sqlite3';
import type { CaptureEntry, ProcessingStatus } from '@second-brain/shared';
import { createModuleLogger } from '@second-brain/shared/logger';
import { localDate } from '../config/date.js';
import { isDayRemoved } from './removed-days.js';

const logger = createModuleLogger('db:operations');

export interface CaptureRow {
  id: number;
  url: string;
  title: string;
  domain: string;
  timestamp: number;
  date: string;
  source: 'live' | 'backfill' | 'manual';
  status: ProcessingStatus;
  created_at: number;
}

export function saveCaptures(db: Database.Database, entries: CaptureEntry[]) {
  return saveDatedCaptures(db, entries.map(capture => ({ capture, date: localDate(new Date(capture.timestamp)) })));
}

export function saveDatedCaptures(db: Database.Database, entries: { capture: CaptureEntry; date: string }[]) {
  logger.info({ count: entries.length }, 'saving captures');
  const insert = db.prepare(`
    INSERT INTO captures (url, title, domain, timestamp, date, source, status)
    VALUES (@url, @title, @domain, @timestamp, @date, @source, 'captured')
    ON CONFLICT(url, date) DO NOTHING
  `);

  const insertMany = db.transaction(() => {
    const upgrade = db.prepare("UPDATE captures SET source = 'manual' WHERE url = ? AND date = ? AND source != 'manual'");
    const savePassage = db.prepare(`
      INSERT INTO saved_passages (date, url, text, saved_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(date, url) DO UPDATE SET text = excluded.text, saved_at = excluded.saved_at
      WHERE excluded.saved_at > saved_passages.saved_at
    `);
    const blocked = new Map<string, boolean>();
    const removedDates = new Set<string>();
    const passages: { index: number; date: string; url: string; text: string }[] = [];
    let inserted = 0;
    let removed = 0;
    for (const [index, { capture, date }] of entries.entries()) {
      if (!blocked.has(date)) blocked.set(date, isDayRemoved(db, date));
      if (blocked.get(date)) {
        removed++;
        removedDates.add(date);
        continue;
      }
      const result = insert.run({ ...capture, date });
      if (result.changes > 0) inserted++;
      if (capture.source === 'manual') {
        upgrade.run(capture.url, date);
        if (capture.passage) savePassage.run(date, capture.url, capture.passage.text, capture.passage.savedAt);
      }
      if (capture.passage) passages.push({ index, date, url: capture.url, text: capture.passage.text });
    }
    const savedText = db.prepare('SELECT 1 FROM saved_passages WHERE date = ? AND url = ? AND text = ?');
    const passageConflicts = passages.filter(({ date, url, text }) => !savedText.get(date, url, text)).map(({ index }) => index);
    return { inserted, removed, removedDates: [...removedDates], passageConflicts };
  });

  const { inserted, removed, removedDates, passageConflicts } = insertMany.immediate();
  const skipped = entries.length - inserted - removed;
  logger.info({ inserted, skipped, removed }, 'captures saved');
  return { inserted, skipped, ...(removed ? { removed, removedDates } : {}),
    ...(passageConflicts.length ? { passageConflicts } : {}) };
}

export function getSavedPassages(db: Database.Database, date: string): { url: string; text: string; savedAt: number }[] {
  return db.prepare('SELECT url, text, saved_at AS savedAt FROM saved_passages WHERE date = ? ORDER BY saved_at DESC, url')
    .all(date) as ReturnType<typeof getSavedPassages>;
}

export function updateStatus(db: Database.Database, url: string, date: string, newStatus: ProcessingStatus): boolean {
  logger.debug({ url, date, newStatus }, 'updating capture status');
  const stmt = db.prepare('UPDATE captures SET status = ? WHERE url = ? AND date = ?');
  const result = stmt.run(newStatus, url, date);
  return result.changes > 0;
}

export function getByStatus(db: Database.Database, status: ProcessingStatus): CaptureRow[] {
  logger.debug({ status }, 'querying captures by status');
  const stmt = db.prepare('SELECT * FROM captures WHERE status = ? ORDER BY timestamp ASC');
  return stmt.all(status) as CaptureRow[];
}

export function getByDate(db: Database.Database, date: string): CaptureRow[] {
  logger.debug({ date }, 'querying captures by date');
  const stmt = db.prepare('SELECT * FROM captures WHERE date = ? ORDER BY timestamp ASC');
  return stmt.all(date) as CaptureRow[];
}

export function getLatestCaptureDateBefore(db: Database.Database, before: string): string | null {
  const row = db.prepare(`
    SELECT MAX(captures.date) AS date
    FROM captures
    WHERE captures.date < ? AND NOT EXISTS (
      SELECT 1 FROM removed_days WHERE removed_days.date = captures.date
    )
  `).get(before) as { date: string | null };
  return row.date;
}

export function getCaptureStats(db: Database.Database): { total: number; byStatus: Record<string, number>; bySource: Record<string, number> } {
  logger.debug('querying capture stats');
  const total = (db.prepare('SELECT COUNT(*) as count FROM captures').get() as { count: number }).count;
  const statusRows = db.prepare('SELECT status, COUNT(*) as count FROM captures GROUP BY status').all() as { status: string; count: number }[];
  const sourceRows = db.prepare('SELECT source, COUNT(*) as count FROM captures GROUP BY source').all() as { source: string; count: number }[];
  const byStatus: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  for (const row of statusRows) byStatus[row.status] = row.count;
  for (const row of sourceRows) bySource[row.source] = row.count;
  return { total, byStatus, bySource };
}
