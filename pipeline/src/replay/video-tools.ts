import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getDataDir } from '../db/connection.js';

const run = promisify(execFile);
const checker = fileURLToPath(new URL('../../video/check.py', import.meta.url));
type VideoFormat = 'webm' | 'mp4';

export class VideoToolsUnavailable extends Error {}

function videoRuntime() {
  const python = path.join(getDataDir(), 'video-env', 'bin', 'python3');
  // A browser started from the desktop can lack the PATH extensions from a shell.
  const locations = [process.env.PATH, path.join(os.homedir(), '.local/bin'), '/usr/local/bin', '/usr/bin', '/bin'];
  if (process.platform === 'darwin') locations.splice(1, 0, '/opt/homebrew/bin');
  const env: NodeJS.ProcessEnv = {
    ...process.env, PATH: [...new Set(locations.filter(Boolean))].join(path.delimiter), PYTHONDONTWRITEBYTECODE: '1',
  };
  if (process.platform === 'darwin' && !env.SECOND_BRAIN_ESPEAK_LIBRARY) {
    const library = ['/opt/homebrew/lib/libespeak-ng.dylib', '/usr/local/lib/libespeak-ng.dylib'].find(existsSync);
    if (library) env.SECOND_BRAIN_ESPEAK_LIBRARY = library;
  }
  return { python: existsSync(python) ? python : 'python3', env };
}

export async function checkVideoTools(format?: VideoFormat): Promise<Partial<Record<VideoFormat, string | null>>> {
  const { python, env } = videoRuntime();
  const formats = format ? [format] : ['webm', 'mp4'] as const;
  try {
    const { stdout } = await run(python, [checker, ...(format ? ['--format', format] : [])], { env, timeout: 25_000 });
    const results = JSON.parse(stdout) as Partial<Record<VideoFormat, string | null>>;
    if (formats.every(key => results?.[key] === null || typeof results?.[key] === 'string')) return results;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return Object.fromEntries(formats.map(key => [key, 'Install Python 3 to render videos locally.']));
    }
  }
  return Object.fromEntries(formats.map(key => [key, 'Could not run the local video check. Verify Python and the companion installation.']));
}

export async function renderVideo(args: string[], format: VideoFormat): Promise<void> {
  const readiness = await checkVideoTools(format);
  if (readiness[format]) throw new VideoToolsUnavailable(readiness[format]);
  const { python, env } = videoRuntime();
  await run(python, args, { env, timeout: 15 * 60 * 1000 });
}

export async function videoDoctor() {
  const results = await checkVideoTools();
  for (const format of ['webm', 'mp4'] as const) {
    const label = format === 'webm' ? 'Browser video (WebM)' : 'Phone replay (MP4)';
    const issue = results[format];
    console.log(`${label} · ${issue ?? 'Ready'}`);
    if (issue) process.exitCode = 1;
  }
}
