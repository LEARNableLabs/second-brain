import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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
  const replay = JSON.parse(video.subarray(boxOffset + 24, -12).toString('utf8'));
  assert.equal(video.subarray(boxOffset - 8, boxOffset).toString('ascii'), 'SBTXTV01', 'The demo MP4 includes its narration transcript');
  const transcriptLength = video.readUInt32BE(boxOffset - 12);
  const transcript = JSON.parse(video.subarray(boxOffset - 12 - transcriptLength, boxOffset - 12).toString('utf8'));
  const rationale = replay.lesson.why.trim().replace(/\s+/gu, ' ');
  assert.ok(transcript[0].speech.join(' ').startsWith(rationale), 'The demo MP4 opens with the reason to explore its lesson');
  const recallIndex = transcript.findIndex(scene => scene.speech.join(' ') === replay.lesson.question);
  assert.ok(recallIndex > 0, 'The demo MP4 narrates the recall question');
  assert.equal(transcript[recallIndex + 1]?.speech.join(' '), replay.lesson.answer,
    'The demo MP4 narrates the complete answer in the chapter after recall');
  const corrupt = Buffer.from(video);
  corrupt[boxOffset + 24] = 0;
  for (const badVideo of [video.subarray(0, boxOffset), corrupt]) {
    const bad = packageDemo(html.replace(encoded, badVideo.toString('base64')));
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /must contain a valid phone replay/u);
    assert.deepEqual(readFileSync(archive), originalArchive);
    assert.deepEqual(readFileSync(`${archive}.sha256`), originalChecksum);
  }

  const { date } = replay;
  const standalone = `<video controls><source src="data:video/mp4;base64,${encoded}" type="video/mp4"></video>`;
  const dayArchive = path.join(directory, `second-brain-${date}-replay.zip`);
  const daily = packageDemo(standalone);
  assert.equal(daily.status, 0, daily.stderr);
  const extracted = path.join(directory, 'extracted');
  execFileSync('unzip', ['-q', dayArchive, '-d', extracted], { stdio: 'inherit' });
  assert.ok(readFileSync(path.join(extracted, `${date}-standalone.html`)).equals(Buffer.from(standalone)));
  assert.ok(readFileSync(path.join(extracted, `${date}.second-brain.mp4`)).equals(video));
  assert.match(readFileSync(path.join(extracted, 'Open the replay.txt'), 'utf8'), /Read the video transcript/u);
  const originalDay = readFileSync(dayArchive);
  const originalDayChecksum = readFileSync(`${dayArchive}.sha256`);
  const invalid = packageDemo(standalone.replace(encoded, corrupt.toString('base64')));
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /must contain a valid phone replay/u);
  assert.deepEqual(readFileSync(dayArchive), originalDay);
  assert.deepEqual(readFileSync(`${dayArchive}.sha256`), originalDayChecksum);
  assert.deepEqual(readFileSync(archive), originalArchive);
  assert.deepEqual(readFileSync(`${archive}.sha256`), originalChecksum);
  console.log('Demo packaging preserves the exact offline HTML and phone MP4 and rejects damaged replays before replacing an archive.');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
