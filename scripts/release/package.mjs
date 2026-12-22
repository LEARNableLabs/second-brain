import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { validateExtensionId } from '../../pipeline/manifests/register-host.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    'extension-id': { type: 'string' },
    'extension-dir': { type: 'string' },
    'demo-html': { type: 'string' },
  },
});
const [target] = positionals;
const output = path.resolve(values.out ?? path.join(root, 'dist', 'release'));

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function publishArchive(name, build) {
  mkdirSync(output, { recursive: true });
  const staging = mkdtempSync(path.join(output, '.second-brain-package-'));
  try {
    const archive = path.join(staging, name);
    build(archive);
    const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
    writeFileSync(archive + '.sha256', `${sha256}  ${name}\n`);
    const destination = path.join(output, name);
    if (existsSync(destination + '.sha256')) rmSync(destination + '.sha256');
    renameSync(archive, destination);
    renameSync(archive + '.sha256', destination + '.sha256');
    return destination;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function validatePermissions(manifest) {
  const requirements = {
    permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'nativeMessaging', 'contextMenus', 'alarms'],
    optional_permissions: ['tabs', 'webNavigation', 'notifications'],
    host_permissions: [],
    optional_host_permissions: [],
    content_scripts: [],
  };
  for (const [key, expected] of Object.entries(requirements)) {
    const permissions = manifest[key] ?? [];
    if (!Array.isArray(permissions) || permissions.length !== expected.length || !expected.every(item => permissions.includes(item))) {
      throw new Error(`Packaged extension has unexpected ${key}.`);
    }
  }
}

function validateContentPolicy(manifest) {
  const expected = new Set([
    "default-src 'self'", "connect-src 'self'", "style-src 'self' 'unsafe-inline'", "media-src 'self' blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ]);
  const policy = manifest.content_security_policy?.extension_pages;
  const directives = typeof policy === 'string' ? policy.split(';').map(rule => rule.trim()).filter(Boolean) : [];
  if (manifest.sandbox || directives.length !== expected.size || !directives.every(rule => expected.delete(rule))) {
    throw new Error('Packaged extension has an unexpected content security policy.');
  }
}

function containsSymlink(directory) {
  return readdirSync(directory, { withFileTypes: true }).some(entry =>
    entry.isSymbolicLink() || (entry.isDirectory() && containsSymlink(path.join(directory, entry.name))));
}

function packageExtension() {
  const directory = realpathSync(values['extension-dir'] ?? path.join(root, 'extension/.output/chrome-mv3'));
  if (containsSymlink(directory)) throw new Error('The extension build contains symbolic links.');
  mkdirSync(output, { recursive: true });
  const relative = path.relative(directory, realpathSync(output));
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    throw new Error('The ZIP destination must be outside the extension build directory.');
  }
  const manifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3 || manifest.incognito !== 'not_allowed') {
    throw new Error('Expected a Manifest V3 build with incognito capture disabled.');
  }
  if (typeof manifest.version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(manifest.version)) {
    throw new Error('The extension manifest has an invalid version.');
  }
  validatePermissions(manifest);
  validateContentPolicy(manifest);
  for (const entry of [
    manifest.action?.default_popup, manifest.background?.service_worker, manifest.icons?.['128'], 'home.html', 'replay.html',
    'capture-setup.html', 'companion-setup.html', 'demo/heat-map.webm', 'demo/heat-map.vtt', 'demo/heat-map.second-brain.mp4',
    'privacy.html',
  ]) {
    if (!entry || path.isAbsolute(entry) || entry.split('/').includes('..')
      || !existsSync(path.join(directory, entry)) || !statSync(path.join(directory, entry)).isFile()) {
      throw new Error(`Missing packaged extension entry: ${entry}`);
    }
  }
  const packagedPrivacyPolicy = readFileSync(path.join(directory, 'privacy.html'));
  const releasePrivacyPolicy = readFileSync(path.join(root, 'docs/privacy/privacy.html'));
  if (!packagedPrivacyPolicy.equals(releasePrivacyPolicy)) {
    throw new Error('The packaged extension privacy notice differs from docs/privacy/privacy.html. Rebuild the extension.');
  }
  const icon = readFileSync(path.join(directory, manifest.icons['128']));
  if (icon.length < 33 || icon.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || icon.readUInt32BE(16) !== 128 || icon.readUInt32BE(20) !== 128) {
    throw new Error('The Chrome Web Store icon must be a 128×128 PNG.');
  }
  return publishArchive(`second-brain-extension-${manifest.version}.zip`, archive => {
    run('zip', ['-qr', archive, '.'], directory);
  });
}

function packageDemo() {
  const source = values['demo-html'];
  if (!source) throw new Error('Pass a standalone Daily Replay HTML file with --demo-html.');
  const html = readFileSync(source, 'utf8');
  const sample = /<video class="sample-video"[^>]*\bsrc="data:video\/mp4;base64,([A-Za-z0-9+/]+={0,2})"/u.exec(html);
  const standalone = /<video\s+[^>]*>\s*<source src="data:video\/mp4;base64,([A-Za-z0-9+/]+={0,2})" type="video\/mp4">/u.exec(html);
  const encoded = (sample ?? standalone)?.[1];
  const video = encoded && Buffer.from(encoded, 'base64');
  if (!video || video.length < 12 || video.subarray(4, 8).toString('ascii') !== 'ftyp'
      || video.toString('base64') !== encoded) {
    throw new Error('The standalone recap must contain its MP4 video.');
  }
  const { date, captures } = checkDemoPhoneReplay(video, Boolean(sample));
  const archiveName = sample ? 'second-brain-five-minute-recap.zip' : `second-brain-${date}-replay.zip`;
  const htmlName = sample ? 'second-brain-generated-demo.html' : `${date}-standalone.html`;
  const videoName = sample ? 'second-brain-five-minute-recap.mp4' : `${date}.second-brain.mp4`;
  const instructions = sample ? `Second Brain Daily Replay

Extract the ZIP to a folder first. Open ${htmlName} in a browser.
Use Chapters to jump ahead. Choose Browse ${captures.length} captured items and select Review beside a visit
to practice recalling it. Use Start recall to try the video’s question before revealing its answer.
Choose Download reflection to keep the question and your answer in a local text file.

Open ${videoName} in a video player, or choose Download MP4 in the demo
to save a copy. Both files work offline. You can import the MP4 into Second Brain on a phone.
` : `Second Brain Daily Replay

Extract the ZIP to a folder first. Open ${htmlName} in a browser to watch the replay offline.
Use Chapters to revisit a section, or choose Read the video transcript to read the narration.
The captured items button opens the day’s visits. Select Review beside a visit to revisit it.
Choose Start recall to answer the question and Download reflection to save your answer locally.

Open ${videoName} in a video player, or move it to your phone and choose Import replay in Second Brain.
The MP4 includes the video, transcript, and captured titles and links.
`;

  return publishArchive(archiveName, archive => {
    const directory = path.join(path.dirname(archive), 'preview');
    mkdirSync(directory);
    writeFileSync(path.join(directory, htmlName), html);
    writeFileSync(path.join(directory, videoName), video);
    writeFileSync(path.join(directory, sample ? 'Open the demo.txt' : 'Open the replay.txt'), instructions);
    run('zip', ['-qr', archive, '.'], directory);
  });
}

function checkDemoPhoneReplay(video, sample) {
  const missingLesson = sample ? 'The standalone recap MP4 must contain a valid phone replay with a lesson and its captures.'
    : 'The standalone recap MP4 must contain a valid phone replay and its captures.';
  if (video.length < 45 || video.length > 64 * 1024 * 1024 || video.subarray(-8).toString('ascii') !== 'SBMP4V01') {
    throw new Error(missingLesson);
  }
  const size = video.readUInt32BE(video.length - 12);
  const boxSize = size + 36;
  const offset = video.length - boxSize;
  // The same UUID and footer delimit the replay JSON in the Android and iOS readers.
  if (size === 0 || size > 2 * 1024 * 1024 || offset < 8 || video.readUInt32BE(offset) !== boxSize
    || video.subarray(offset + 4, offset + 24).toString('hex') !== '757569648d6ee87dd43645b1aca8138a04e6992d') {
    throw new Error(missingLesson);
  }
  const json = video.subarray(offset + 24, video.length - 12);
  let replay;
  try {
    replay = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    throw new Error(missingLesson);
  }
  const lesson = replay?.lesson;
  const lessonText = ['topic', 'sourceUrl', 'why', 'idea', 'exercise', 'question', 'answer'];
  const hasText = value => typeof value === 'string' && value.trim().length > 0;
  const captures = replay?.captures;
  if (replay?.format !== 'second-brain-replay' || replay.version !== 1
    || typeof replay.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(replay.date)
    || !Array.isArray(captures) || captures.length === 0 || captures.some(capture => !hasText(capture?.url))
    || (sample && !hasText(lesson?.example))
    || (lesson !== undefined && (!lessonText.every(field => hasText(lesson?.[field]))
      || !captures.some(capture => capture.url === lesson.sourceUrl)))
    || (replay.focusUrl !== undefined && !captures.some(capture => capture.url === replay.focusUrl))) {
    throw new Error(missingLesson);
  }
  return { date: replay.date, captures };
}

function packageCompanion() {
  if (!['darwin', 'linux'].includes(process.platform)) throw new Error('Build the companion on Linux or macOS.');
  const id = values['extension-id'] === undefined ? undefined : validateExtensionId(values['extension-id']);
  const version = JSON.parse(readFileSync(path.join(root, 'pipeline/package.json'), 'utf8')).version;
  const nodeLicense = process.env.SECOND_BRAIN_NODE_LICENSE
    ?? path.resolve(path.dirname(process.execPath), '../LICENSE');
  if (!existsSync(nodeLicense)) throw new Error('Set SECOND_BRAIN_NODE_LICENSE to the LICENSE for the Node binary being bundled.');

  const staging = mkdtempSync(path.join(os.tmpdir(), 'second-brain-package-'));
  const folder = 'second-brain-companion';
  const bundle = path.join(staging, folder);
  try {
    for (const name of [
      'package.json', 'package-lock.json', 'LICENSE', 'extension/package.json',
      'pipeline/package.json', 'pipeline/bin', 'pipeline/src', 'pipeline/tsconfig.json',
      'pipeline/video/check.py', 'pipeline/video/render.py', 'pipeline/manifests', 'pipeline/launchd', 'pipeline/systemd',
      'shared/package.json', 'shared/src',
      'mobile/demo/res/raw/sample_replay_video.mp4',
    ]) {
      cpSync(path.join(root, name), path.join(bundle, name), { recursive: true });
    }
    run('npm', [
      'ci', '--omit=dev', '--workspace=pipeline', '--workspace=@second-brain/shared',
      '--include-workspace-root=false', '--no-audit', '--no-fund',
    ], bundle);
    // The extension workspace is only needed while npm reads the workspace lockfile.
    rmSync(path.join(bundle, 'node_modules', 'extension'), { force: true, recursive: true });
    rmSync(path.join(bundle, 'extension'), { force: true, recursive: true });
    mkdirSync(path.join(bundle, 'runtime'));
    cpSync(process.execPath, path.join(bundle, 'runtime/node'));
    chmodSync(path.join(bundle, 'runtime/node'), 0o755);
    cpSync(nodeLicense, path.join(bundle, 'runtime/LICENSE'));
    for (const name of ['install.mjs', 'install.sh', 'uninstall.mjs']) cpSync(path.join(root, 'scripts/release', name), path.join(bundle, name));
    chmodSync(path.join(bundle, 'install.sh'), 0o755);
    chmodSync(path.join(bundle, 'pipeline/systemd/install.sh'), 0o755);
    if (id) writeFileSync(path.join(bundle, 'extension-id.txt'), id + '\n');
    return publishArchive(`second-brain-companion-${version}-${process.platform}-${process.arch}.tar.gz`, archive => {
      run('tar', ['-czf', archive, '-C', staging, folder], root);
    });
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

const packagers = new Map([['extension', packageExtension], ['companion', packageCompanion], ['demo', packageDemo]]);
const packageTarget = packagers.get(target);
if (positionals.length !== 1 || !packageTarget) {
  throw new Error('Usage: node scripts/release/package.mjs extension|companion|demo [--out DIRECTORY]');
}
console.log(packageTarget());
