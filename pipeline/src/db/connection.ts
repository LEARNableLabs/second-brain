import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createModuleLogger } from '@second-brain/shared/logger';

const logger = createModuleLogger('db:connection');

export function getDataDir(directory = process.env.SECOND_BRAIN_DATA_DIR): string {
  if (directory) {
    // Validate against path traversal: ensure it resolves to a directory under user's home or temp
    const resolved = path.resolve(directory);
    const homeDir = os.homedir();
    const tmpDir = os.tmpdir();

    const allowed = [homeDir, tmpDir].some(parent => {
      const relative = path.relative(parent, resolved);
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    });
    if (!allowed) {
      throw new Error(`Invalid SECOND_BRAIN_DATA_DIR: must be under home (${homeDir}) or temp (${tmpDir}), got ${resolved}`);
    }

    return resolved;
  }

  return path.join(os.homedir(), '.second-brain');
}

export function getDatabase(): Database.Database {
  const dataDir = getDataDir();
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    logger.info({ dataDir }, 'created data directory');
  }
  const dbPath = path.join(dataDir, 'data.db');
  // Create private files even if the caller's umask permits broader access.
  fs.closeSync(fs.openSync(dbPath, 'a', 0o600));
  logger.info({ dbPath }, 'opening database');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('secure_delete = ON');
  db.pragma('cache_size = -8000');
  db.pragma('foreign_keys = ON');
  return db;
}

export function closeDatabase(db: Database.Database): void {
  logger.info('closing database');
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
}

export function getDatabasePath(): string {
  return path.join(getDataDir(), 'data.db');
}
