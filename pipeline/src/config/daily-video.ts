import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import writeFileAtomic from 'write-file-atomic';
import { getDataDir } from '../db/connection.js';

const filename = 'daily-video.json';
const run = promisify(execFile);

export async function dailyVideoEnabled(defaultValue = false): Promise<boolean> {
  let stored: string;
  try {
    stored = (await fs.readFile(path.join(getDataDir(), filename), 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultValue;
    throw error;
  }
  if (stored === 'true') return true;
  if (stored === 'false') return false;
  throw new Error('Invalid local daily video preference');
}

export async function setDailyVideoEnabled(enabled: boolean): Promise<void> {
  const directory = getDataDir();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  // Keep the browser-controlled setting apart from provider credentials and other manual configuration.
  await writeFileAtomic(path.join(directory, filename), JSON.stringify(enabled) + '\n', { mode: 0o600 });
}

export async function hourlyAutomationActive(): Promise<boolean> {
  const options = { windowsHide: true, timeout: 2_000, maxBuffer: 64 * 1024 };
  try {
    if (process.platform === 'linux') {
      await run('systemctl', ['--user', 'is-active', '--quiet', 'second-brain.timer'], options);
      return true;
    }
    if (process.platform === 'darwin' && process.getuid) {
      await run('/bin/launchctl', ['print', `gui/${process.getuid()}/com.secondbrain.hourly`], options);
      return true;
    }
  } catch {
    // The preferred job may be unloaded or the local session may have no user service manager.
  }
  return false;
}
