import type Database from 'better-sqlite3';
import { closeDatabase, getDatabase } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { isDayRemoved } from '../db/removed-days.js';

export type DayPublishCheck = (db: Database.Database) => boolean;

/** Keep the final filesystem rename in the same transaction as the replay validity check. */
export function publishForDay(date: string, commit: () => void, isCurrent?: DayPublishCheck): boolean {
  const db = getDatabase();
  try {
    migrate(db);
    return db.transaction(() => {
      if (isDayRemoved(db, date) || isCurrent?.(db) === false) return false;
      commit();
      return true;
    }).immediate();
  } finally {
    closeDatabase(db);
  }
}
