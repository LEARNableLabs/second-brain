import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [source] = process.argv.slice(2);
const html = readFileSync(source, 'utf8');
const [, encoded] = html.match(/<video class="sample-video"[^>]*\bsrc="data:video\/mp4;base64,([A-Za-z0-9+/]+={0,2})"/u);
const video = Buffer.from(encoded, 'base64');
const packageScript = fileURLToPath(new URL('./package.mjs', import.meta.url));
const directory = mkdtempSync(path.join(os.tmpdir(), 'second-brain-demo-package-test-'));

try {
  const input = path.join(directory, 'demo.html');
  const archive = path.join(directory, 'second-brain-five-minute-recap.zip');
  const packageDemo = (markup) => {
    writeFileSync(input, markup);
    return spawnSync(process.execPath, [packageScript, 'demo', '--demo-html', input, '--out', directory], { encoding: 'utf8' });
  };
  const good = packageDemo(html);
  assert.equal(good.status, 0, good.stderr);
  const originalArchive = readFileSync(archive);
  const originalChecksum = readFileSync(`${archive}.sha256`);

  const boxOffset = video.length - video.readUInt32BE(video.length - 12) - 36;
  assert.ok(boxOffset >= 8);
  const corrupt = Buffer.from(video);
  corrupt[boxOffset + 24] = 0;
  for (const badVideo of [video.subarray(0, boxOffset), corrupt]) {
    const bad = packageDemo(html.replace(encoded, badVideo.toString('base64')));
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /must contain a valid phone replay/u);
    assert.deepEqual(readFileSync(archive), originalArchive);
    assert.deepEqual(readFileSync(`${archive}.sha256`), originalChecksum);
  }
  console.log('Demo packaging preserves the last archive when the MP4 lesson is missing or damaged.');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
