import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { REPLAY_VIDEO_MAX_BYTES, type ReplayBundle } from '@second-brain/shared/schemas';
import { embedPhoneReplay, phoneReplayBox } from '../../src/replay/phone-video.js';

const replay: ReplayBundle = {
  format: 'second-brain-replay',
  version: 1,
  date: '2026-12-12',
  captures: [{ url: 'https://example.org/replay', title: 'Café 🌍', domain: 'example.org', source: 'manual' }],
};

it('adds one bounded box carrying the original UTF-8 replay', async () => {
  const movie = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'fixture.mp4');
  const simulatedVideo = Buffer.from([0, 0, 0, 8, 102, 116, 121, 112]);
  await fs.writeFile(movie, simulatedVideo);
  await embedPhoneReplay(movie, phoneReplayBox(replay));

  const written = await fs.readFile(movie);
  const jsonSize = written.readUInt32BE(written.length - 12);
  const offset = written.length - jsonSize - 36;
  expect(written.subarray(0, offset)).toEqual(simulatedVideo);
  expect(written.readUInt32BE(offset)).toBe(jsonSize + 36);
  expect(written.subarray(offset + 4, offset + 8).toString()).toBe('uuid');
  expect(written.subarray(offset + 8, offset + 24).toString('hex')).toBe('8d6ee87dd43645b1aca8138a04e6992d');
  expect(written.subarray(-8).toString()).toBe('SBMP4V01');
  expect(JSON.parse(written.subarray(offset + 24, -12).toString())).toEqual(replay);
});

it('keeps narration in a separate box before the unchanged replay record', () => {
  const box = phoneReplayBox(replay, [{ title: 'Field notes', speech: ['Compare both readings.\nUse the same height.'] }]);
  const transcriptLength = box.readUInt32BE(0);
  expect(box.subarray(4, 24).toString('hex')).toBe('75756964c6a205a9b63e4aacbedab68d08b4acbb');
  expect(box.subarray(transcriptLength - 8, transcriptLength).toString()).toBe('SBTXTV01');
  expect(JSON.parse(box.subarray(24, transcriptLength - 12).toString())).toEqual([
    { title: 'Field notes', speech: ['Compare both readings. Use the same height.'] },
  ]);
  expect(box.subarray(transcriptLength)).toEqual(phoneReplayBox(replay));
  expect(phoneReplayBox(replay, [{ title: 'Oversize', speech: ['x'.repeat(128 * 1024)] }])).toEqual(phoneReplayBox(replay));
});

it('rejects oversized metadata or transfers before modifying the original media', async () => {
  expect(() => phoneReplayBox({ ...replay, captures: [
    { ...replay.captures[0], title: 'x'.repeat(2 * 1024 * 1024) },
  ] })).toThrow('2 MB');
  const movie = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'large.mp4');
  await fs.writeFile(movie, '');
  await fs.truncate(movie, REPLAY_VIDEO_MAX_BYTES);
  await expect(embedPhoneReplay(movie, phoneReplayBox(replay))).rejects.toThrow('64 MB');
  expect((await fs.stat(movie)).size).toBe(REPLAY_VIDEO_MAX_BYTES);
});

it('keeps a transferable movie when only the optional transcript would exceed the limit', async () => {
  const movie = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'limit.mp4');
  const replayBox = phoneReplayBox(replay);
  await fs.writeFile(movie, '');
  await fs.truncate(movie, REPLAY_VIDEO_MAX_BYTES - replayBox.length);
  await embedPhoneReplay(movie, phoneReplayBox(replay, [{ title: 'Notes', speech: ['Compare the two readings.'] }]));
  const file = await fs.open(movie, 'r');
  try {
    expect((await file.stat()).size).toBe(REPLAY_VIDEO_MAX_BYTES);
    const tail = Buffer.alloc(replayBox.length);
    await file.read(tail, 0, tail.length, REPLAY_VIDEO_MAX_BYTES - tail.length);
    expect(tail).toEqual(replayBox);
  } finally {
    await file.close();
  }
});
