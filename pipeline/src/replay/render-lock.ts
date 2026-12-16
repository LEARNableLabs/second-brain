import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { getDataDir } from '../db/connection.js';

const renderLimit = 16 * 60 * 1000;

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export async function renderOnce(
  destination: string, ready: () => boolean, render: () => Promise<boolean>,
): Promise<boolean> {
  if (ready()) return true;
  const data = getDataDir();
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const filename = path.join(data, 'replay-renders.db');
  closeSync(openSync(filename, 'a', 0o600));
  const db = new Database(filename);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS active_renders (
      destination TEXT PRIMARY KEY, owner TEXT NOT NULL, pid INTEGER NOT NULL, expires INTEGER NOT NULL
    )`);
    const key = createHash('sha256').update(destination).digest('hex');
    const owner = randomUUID();
    const active = db.prepare('SELECT pid, expires FROM active_renders WHERE destination = ?');
    function occupied(): boolean {
      const current = active.get(key) as { pid: number; expires: number } | undefined;
      return Boolean(current && current.expires > Date.now() && processIsRunning(current.pid));
    }
    const claim = db.transaction(() => {
      if (occupied()) return false;
      const now = Date.now();
      db.prepare('DELETE FROM active_renders WHERE expires <= ?').run(now);
      db.prepare(`INSERT INTO active_renders (destination, owner, pid, expires) VALUES (?, ?, ?, ?)
        ON CONFLICT(destination) DO UPDATE SET owner = excluded.owner, pid = excluded.pid, expires = excluded.expires`)
        .run(key, owner, process.pid, now + renderLimit);
      return true;
    });
    const deadline = performance.now() + renderLimit;
    while (performance.now() < deadline) {
      if (ready()) return true;
      if (!occupied() && claim.immediate()) {
        try {
          return ready() || await render();
        } finally {
          db.prepare('DELETE FROM active_renders WHERE destination = ? AND owner = ?').run(key, owner);
        }
      }
      await setTimeout(500);
    }
    throw new Error('Another replay render is still running');
  } finally {
    db.close();
  }
}
