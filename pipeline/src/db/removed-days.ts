import type Database from 'better-sqlite3';
import { closeDatabase, getDatabase } from './connection.js';
import { migrate } from './migrate.js';

export function isDayRemoved(db: Database.Database, date: string): boolean {
  return db.prepare('SELECT 1 FROM removed_days WHERE date = ?').get(date) !== undefined;
}

export function getRemovalState(db: Database.Database, date: string): 'pending' | 'removed' | undefined {
  const row = db.prepare('SELECT cleanup_pending FROM removed_days WHERE date = ?').get(date) as
    { cleanup_pending: number } | undefined;
  if (row) return row.cleanup_pending ? 'pending' : 'removed';
}

export function readDayRemoval(date: string): 'pending' | 'removed' | undefined {
  const db = getDatabase();
  try {
    migrate(db);
    return getRemovalState(db, date);
  } finally {
    closeDatabase(db);
  }
}
