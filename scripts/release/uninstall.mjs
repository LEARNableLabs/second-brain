import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, readlinkSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nativeHostManifests, userConfigDirectory } from './pipeline/manifests/register-host.mjs';

function stat(file) {
  return lstatSync(file, { throwIfNoEntry: false });
}

function readRegularFile(file) {
  if (stat(file)?.isFile()) return readFileSync(file, 'utf8');
}

function readManifest(file) {
  const contents = readRegularFile(file);
  if (!contents) return;
  try { return JSON.parse(contents); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

function removeEmptyDirectory(directory) {
  if (stat(directory)?.isDirectory() && readdirSync(directory).length === 0) rmdirSync(directory);
}

function runServiceCommand(command, ...args) {
  return execFileSync(command, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'inherit'] });
}

function stopHourlyProcessing(runners) {
  if (process.platform === 'darwin') {
    const name = 'com.secondbrain.hourly';
    const plist = path.join(os.homedir(), 'Library/LaunchAgents', name + '.plist');
    const contents = readRegularFile(plist);
    const escapeXML = runner => runner.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (!contents || !runners.some(runner => contents.includes(`<string>${escapeXML(runner)}</string>`))) return;
    const jobs = runServiceCommand('launchctl', 'list');
    if (jobs.split('\n').some(line => line.trim().split(/\s+/).at(-1) === name)) {
      runServiceCommand('launchctl', 'unload', plist);
    }
    rmSync(plist);
    return;
  }

  const units = path.join(userConfigDirectory(), 'systemd/user');
  const service = path.join(units, 'second-brain.service');
  const timer = path.join(units, 'second-brain.timer');
  const contents = readRegularFile(service);
  const ownsService = contents && runners.some(runner => contents.split(/\r?\n/).includes(
    'ExecStart=:/bin/bash ' + JSON.stringify(runner.replaceAll('%', '%%')),
  ));
  if (!ownsService) return;
  const hasTimer = stat(timer)?.isFile();
  if (hasTimer) {
    runServiceCommand('systemctl', '--user', 'disable', '--now', 'second-brain.timer');
  }
  runServiceCommand('systemctl', '--user', 'stop', 'second-brain.service');
  if (hasTimer) rmSync(timer);
  rmSync(service);
  runServiceCommand('systemctl', '--user', 'daemon-reload');
}

export function uninstallCompanion({ companion, builds, current, hostLauncher, cliLauncher, launcher }) {
  const ownsLayout = stat(companion)?.isDirectory() && stat(builds)?.isDirectory();
  const installed = ownsLayout ? readdirSync(builds, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^release-[a-zA-Z0-9]{6}$/.test(entry.name))
    .map(entry => path.join(builds, entry.name))
    .filter(directory => stat(path.join(directory, 'runtime/node'))?.isFile()
      && readManifest(path.join(directory, 'pipeline/package.json'))?.name === 'pipeline') : [];

  const runners = [current, ...installed].map(directory => path.join(directory, 'pipeline/launchd/run-pipeline.sh'));
  stopHourlyProcessing(runners);

  const browserLauncher = readRegularFile(hostLauncher);
  if (browserLauncher === launcher('pipeline/bin/native-host.js') || !stat(hostLauncher)) {
    for (const file of nativeHostManifests()) {
      const manifest = readManifest(file);
      if (manifest?.name === 'com.second_brain.export_host' && manifest.path === hostLauncher && manifest.type === 'stdio') {
        rmSync(file);
        console.log(`Unregistered browser companion: ${file}`);
      }
    }
    if (browserLauncher) rmSync(hostLauncher);
  }
  if (readRegularFile(cliLauncher) === launcher('pipeline/bin/second-brain.js')) rmSync(cliLauncher);

  if (ownsLayout && stat(current)?.isSymbolicLink()) {
    const target = path.resolve(companion, readlinkSync(current));
    if (installed.includes(target)) unlinkSync(current);
  }
  for (const release of installed) rmSync(release, { recursive: true });
  if (ownsLayout) {
    removeEmptyDirectory(builds);
    removeEmptyDirectory(companion);
  }
  console.log('Companion removal finished. The local library and configuration are available for reinstall.');
}
