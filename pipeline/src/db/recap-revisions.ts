import { closeDatabase, getDatabase } from './connection.js';
import { migrate } from './migrate.js';
import type Database from 'better-sqlite3';

export interface ScheduledDay {
  date: string;
  revision: number;
}

export function readRecapRevision(db: Database.Database, date: string): ScheduledDay | undefined {
  return db.prepare('SELECT date, revision FROM recap_revisions WHERE date = ?').get(date) as ScheduledDay | undefined;
}

export function getRecapRevision(date: string): ScheduledDay | undefined {
  const db = getDatabase();
  try {
    migrate(db);
    return readRecapRevision(db, date);
  } finally {
    closeDatabase(db);
  }
}

export function takeOlderRecap(before: string): ScheduledDay | undefined {
  const db = getDatabase();
  try {
    migrate(db);
    return db.transaction(() => {
      const next = db.prepare(`SELECT date, revision FROM recap_revisions WHERE date < ? AND completed < revision
        ORDER BY attempted_at, date DESC LIMIT 1`).get(before) as ScheduledDay | undefined;
      if (next) db.prepare('UPDATE recap_revisions SET attempted_at = ? WHERE date = ?').run(Date.now(), next.date);
      return next;
    }).immediate();
  } finally {
    closeDatabase(db);
  }
}

export function finishRecap({ date, revision }: ScheduledDay): void {
  const db = getDatabase();
  try {
    db.prepare('UPDATE recap_revisions SET completed = revision WHERE date = ? AND revision = ?').run(date, revision);
  } finally {
    closeDatabase(db);
  }
}

export function isRecapRevisionCurrent(db: Database.Database, { date, revision }: ScheduledDay): boolean {
  return db.prepare('SELECT 1 FROM recap_revisions WHERE date = ? AND revision = ?').get(date, revision) !== undefined;
}
