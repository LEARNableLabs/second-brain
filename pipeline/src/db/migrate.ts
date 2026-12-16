import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationDir = path.join(__dirname, 'migrations');

function listMigrations() {
  return fs.readdirSync(migrationDir)
    .filter(f => f.endsWith('.sql'))
    .sort()
    .map(file => ({ file, version: parseInt(file.split('_')[0], 10) }));
}

export function getLatestSchemaVersion(): number {
  return listMigrations().at(-1)?.version ?? 0;
}

export function migrate(db: Database.Database): { applied: number; current: number } {
  const currentVersion = getSchemaVersion(db);
  const migrations = listMigrations();
  if (!migrations.some(migration => migration.version > currentVersion)) return { applied: 0, current: currentVersion };

  return db.transaction(() => {
    const latest = getSchemaVersion(db);
    let applied = 0;
    for (const { file, version } of migrations) {
      if (version <= latest) continue;
      db.exec(fs.readFileSync(path.join(migrationDir, file), 'utf-8'));
      applied++;
    }
    return { applied, current: getSchemaVersion(db) };
  }).immediate();
}

export function getSchemaVersion(db: Database.Database): number {
  return db.pragma('user_version', { simple: true }) as number;
}
