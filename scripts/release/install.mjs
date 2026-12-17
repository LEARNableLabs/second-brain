import {
  closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync,
  symlinkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { atomicWrite, nativeHostDirectory, registerNativeHost, shellQuote, validateExtensionId }
  from './pipeline/manifests/register-host.mjs';
import { uninstallCompanion } from './uninstall.mjs';

const archive = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: {
  'extension-id': { type: 'string' },
  browser: { type: 'string', multiple: true },
  uninstall: { type: 'boolean' },
  help: { type: 'boolean' },
} });

if (values.help) {
  console.log('Usage: ./install.sh [--extension-id ID] [--browser chrome|chromium|edge|comet|chrome-for-testing]');
  console.log('The installer registers the local companion and preserves your existing capture database.');
  console.log('Run ./install.sh --uninstall to remove the companion software and keep your library.');
  process.exit(0);
}

const data = path.join(os.homedir(), '.second-brain');
const companion = path.join(data, 'companion');
const builds = path.join(companion, 'builds');
const current = path.join(companion, 'current');
const hostLauncher = path.join(data, 'native-host.sh');
const cliLauncher = path.join(data, 'bin', 'second-brain');

function launcher(entry) {
  return '#!/bin/sh\nset -eu\n'
    + 'APP_DIR="$(cd ' + shellQuote(current) + ' && pwd -P)"\n'
    + 'exec "$APP_DIR/runtime/node" "$APP_DIR/' + entry + '" "$@"\n';
}

function install(extensionId, browsers) {
  mkdirSync(builds, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(path.join(builds, '.install-'));
  const published = path.join(builds, 'release-' + path.basename(staging).slice('.install-'.length));
  try {
    for (const name of ['runtime', 'pipeline', 'shared', 'mobile', 'node_modules', 'package.json', 'LICENSE']) {
      cpSync(path.join(archive, name), path.join(staging, name), { recursive: true, verbatimSymlinks: true });
    }
    renameSync(staging, published);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  const linkStage = mkdtempSync(path.join(companion, '.activate-'));
  try {
    const link = path.join(linkStage, 'current');
    symlinkSync(path.relative(companion, published), link, 'dir');
    renameSync(link, current);
  } finally {
    rmSync(linkStage, { recursive: true, force: true });
  }
  atomicWrite(hostLauncher, launcher('pipeline/bin/native-host.js'), 0o700);
  atomicWrite(cliLauncher, launcher('pipeline/bin/second-brain.js'), 0o700);
  for (const browser of browsers) {
    const manifest = registerNativeHost({ browser, extensionId, launcher: hostLauncher });
    console.log(`Registered ${browser}: ${manifest}`);
  }
  console.log(`Second Brain CLI: ${cliLauncher}`);
  console.log(`For local video setup, run ${shellQuote(cliLauncher)} doctor.`);
  const scheduler = process.platform === 'darwin' ? 'launchd' : 'systemd';
  const enableScheduler = shellQuote(path.join(current, 'pipeline', scheduler, 'install.sh'));
  console.log('To enable hourly recaps, run this command.');
  console.log(`  ${enableScheduler}`);
  console.log('Open the extension popup and choose Sync now.');
}

function withCompanionLock(operation) {
  // SQLite releases this lock even if the installer is interrupted. Library traffic uses a separate database.
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const filename = path.join(data, 'companion-install.db');
  closeSync(openSync(filename, 'a', 0o600));
  const lock = new DatabaseSync(filename);
  try {
    lock.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
    operation();
    lock.exec('COMMIT');
  } finally {
    lock.close();
  }
}

if (values.uninstall) {
  if (values['extension-id'] !== undefined || values.browser) throw new Error('Use --uninstall by itself to remove the companion.');
  if (existsSync(data)) {
    withCompanionLock(() => uninstallCompanion({ companion, builds, current, hostLauncher, cliLauncher, launcher }));
  } else {
    console.log('No local companion installation found.');
  }
} else {
  const installedId = path.join(archive, 'extension-id.txt');
  const extensionId = validateExtensionId(values['extension-id'] ?? (existsSync(installedId) ? readFileSync(installedId, 'utf8').trim() : ''));
  const browsers = [...new Set(values.browser ?? ['chrome'])];
  for (const browser of browsers) nativeHostDirectory(browser);
  withCompanionLock(() => install(extensionId, browsers));
}
