import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { focusReplay, REPLAY_VIDEO_CHUNK_BYTES, type ReplayBundle, type ReplayVideoFrame } from '@second-brain/shared/schemas';
import { buildReplayStoryboard } from '../../src/replay/storyboard.js';
import { replayVideoDigest } from '../../src/replay/video.js';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { getDatabase, closeDatabase } from '../../src/db/connection.js';
import { getCaptureStats } from '../../src/db/operations.js';
import { localDate } from '../../src/config/date.js';

const host = fileURLToPath(new URL('../../bin/native-host.js', import.meta.url));
function runFrames(payload: Buffer) {
  const result = spawnSync(process.execPath, [host], {
    cwd: os.tmpdir(), input: payload, timeout: 10_000,
    env: { ...process.env, LOG_LEVEL: 'info' },
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const frames: any[] = [];
  let offset = 0;
  while (offset < result.stdout.length) {
    const length = result.stdout.readUInt32LE(offset);
    expect(length).toBeLessThan(1024 * 1024);
    const end = offset + 4 + length;
    expect(end).toBeLessThanOrEqual(result.stdout.length);
    frames.push(JSON.parse(result.stdout.subarray(offset + 4, end).toString()));
    offset = end;
  }
  return frames;
}

function request(message: object) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

function run(payload: Buffer) {
  const frames = runFrames(payload);
  expect(frames).toHaveLength(1);
  return frames[0];
}

function send(message: object) { return run(request(message)); }

describe('native host executable', () => {
  it('works outside the repo with logging enabled and persists real framed input', () => {
    expect(send({ action: 'syncCaptures', exportedAt: Date.now(), captures: { today: [{ url: 'https://example.com', title: 'Example', domain: 'example.com', timestamp: Date.now(), source: 'live' }] } })).toMatchObject({ success: true, inserted: 1 });
    const db = getDatabase();
    try { expect(getCaptureStats(db).total).toBe(1); } finally { closeDatabase(db); }
  });
  it('serves a dated replay and refuses invalid dates over the native protocol', () => {
    const timestamp = Date.now();
    const date = localDate(new Date(timestamp));
    const capture = { url: 'https://example.org/source', title: 'Saved', domain: 'example.org', source: 'manual' };
    send({ action: 'syncCaptures', exportedAt: timestamp, captures: { [date]: [{ ...capture, timestamp }] } });
    expect(send({ action: 'getReplay', date })).toEqual({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture] },
    });
    expect(send({ action: 'getReplay', date: '../../config' })).toEqual({ error: 'Invalid replay date' });
  }, 30_000);
  it('delivers a current video in bounded native frames and blocks it after removal', async () => {
    const date = '2026-11-18';
    const capture = { url: 'https://example.org/video', title: 'Saved', domain: 'example.org', source: 'manual' as const };
    const outputDir = process.env.SECOND_BRAIN_DATA_DIR!;
    writeFileSync(path.join(outputDir, 'config.json'), JSON.stringify({ outputDir }));
    const other = { ...capture, source: 'live', url: 'https://example.org/other-video', title: 'Alternate source' };
    send({ action: 'syncCaptures', exportedAt: Date.now(),
      captures: { [date]: [{ ...capture, timestamp: 1 }, { ...other, timestamp: 2 }] } });
    const response = send({ action: 'getReplay', date, videoOnDemand: true });
    expect(response).toMatchObject({ videoOnDemand: true });
    const replay: ReplayBundle = response.replay;
    const digest = await replayVideoDigest(JSON.stringify(buildReplayStoryboard(replay)), 'webm');
    const mediaDir = path.join(outputDir, 'recaps', date + '-video', digest);
    mkdirSync(mediaDir, { recursive: true });
    const expected = Buffer.alloc(REPLAY_VIDEO_CHUNK_BYTES + 40, 0x25);
    expected.writeUInt32BE(0x1a45dfa3);
    writeFileSync(path.join(mediaDir, 'replay.webm'), expected);
    writeFileSync(path.join(mediaDir, 'replay.vtt'), 'WEBVTT\n\n');
    expect(send({ action: 'getReplay', date })).toMatchObject({ video: true });

    const frames: ReplayVideoFrame[] = runFrames(request({ action: 'getReplayVideo', date }));
    expect(frames.map(frame => frame.kind)).toEqual(['start', 'chunk', 'chunk', 'end']);
    expect(Buffer.concat(frames.flatMap(frame => frame.kind === 'chunk' ? [Buffer.from(frame.data, 'base64')] : [])))
      .toEqual(expected);

    const alternate = focusReplay(replay, other.url);
    const alternateDigest = await replayVideoDigest(JSON.stringify(buildReplayStoryboard(alternate)), 'webm');
    const alternateDir = path.join(outputDir, 'recaps', date + '-video', alternateDigest);
    mkdirSync(alternateDir);
    const alternateVideo = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.from('alternate')]);
    writeFileSync(path.join(alternateDir, 'replay.webm'), alternateVideo);
    writeFileSync(path.join(alternateDir, 'replay.vtt'), 'WEBVTT\n\n');
    expect(runFrames(request({ action: 'getReplayVideo', date, sourceUrl: other.url, render: true }))[1])
      .toEqual({ kind: 'chunk', data: alternateVideo.toString('base64') });
    expect(send({ action: 'getReplayVideo', date, sourceUrl: 'https://example.org/uncaptured', render: true }))
      .toHaveProperty('error');

    writeFileSync(path.join(outputDir, `${date}.md`), [
      '## Highlights', '### Deep Dive', '- Topic: A new lesson', `- Source: ${capture.url}`,
      '- Why: It came up today', '- Idea: Compare measurements', '- Exercise: Pick two sources',
      '- Question: What makes them comparable?', '- Answer: The setup',
    ].join('\n'));
    const expectedView = { sourceUrl: capture.url, lesson: null };
    for (const action of ['getReplayVideo', 'getPhoneReplayVideo']) {
      expect(send({ action, date, expectedView, render: true })).toMatchObject({ code: 'replay-changed' });
    }
    expect(runFrames(request({ action: 'getReplayVideo', date, sourceUrl: capture.url, expectedView }))[1])
      .toEqual(frames[1]);
    expect(send({ action: 'getReplayVideo', date, expectedView: { ...expectedView, sourceUrl: other.url } }))
      .toMatchObject({ code: 'replay-changed' });
    expect(send({ action: 'getReplayVideo', date, sourceUrl: capture.url,
      expectedView: { ...expectedView, passage: 'A passage that only exists in the browser.' } }))
      .toMatchObject({ code: 'replay-changed' });

    send({ action: 'removeDay', date });
    expect(send({ action: 'getReplayVideo', date })).toHaveProperty('error');
    expect(send({ action: 'getReplayVideo', date: '../../config' })).toHaveProperty('error');
  }, 45_000);
  it('responds to truncated input instead of silently exiting', () => {
    expect(run(Buffer.from([20, 0, 0, 0, 123]))).toHaveProperty('error');
  });
  it('exits quietly if the browser closes its native output pipe before receiving the reply', async () => {
    const child = spawn(process.execPath, [host], {
      cwd: os.tmpdir(), timeout: 10_000,
      env: { ...process.env, LOG_LEVEL: 'info' },
    });
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
    const exited = once(child, 'close');
    child.stdout.destroy();
    child.stdin.end(request({ action: 'ping' }));

    expect(await exited).toEqual([0, null]);
    expect(diagnostics).toContain('received message');
    expect(diagnostics).not.toContain('response sent');
    expect(diagnostics).not.toContain('native host error');
  }, 15_000);
  it('persists only the daily video preference and supports existing configuration', () => {
    const directory = process.env.SECOND_BRAIN_DATA_DIR!;
    const configPath = path.join(directory, 'config.json');
    const config = JSON.stringify({ dailyVideo: true, llm: { provider: 'claude', apiKey: 'test-key' } });
    writeFileSync(configPath, config);
    const original = send({ action: 'getDailyVideoSettings' });
    expect(Object.keys(original).sort()).toEqual(['automationActive', 'enabled', 'platform']);
    expect(original.enabled).toBe(true);
    expect(send({ action: 'setDailyVideoEnabled', enabled: 'false' })).toHaveProperty('error');
    expect(send({ action: 'setDailyVideoEnabled', enabled: false })).toEqual({ enabled: false });
    expect(send({ action: 'getDailyVideoSettings' }).enabled).toBe(false);
    expect(statSync(path.join(directory, 'daily-video.json')).mode & 0o777).toBe(0o600);
    expect(send({ action: 'setDailyVideoEnabled', enabled: true })).toEqual({ enabled: true });
    expect(send({ action: 'getDailyVideoSettings' }).enabled).toBe(true);
    expect(readFileSync(configPath, 'utf8')).toBe(config);
  }, 30_000);
});
