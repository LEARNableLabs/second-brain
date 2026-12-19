import { promises as fs } from 'node:fs';
import { REPLAY_CAPTION_MAX_BYTES, REPLAY_VIDEO_MAX_BYTES, type ReplayBundle } from '@second-brain/shared/schemas';

const maxReplayBytes = 2 * 1024 * 1024;
const userType = Buffer.from('8d6ee87dd43645b1aca8138a04e6992d', 'hex');
const transcriptType = Buffer.from('c6a205a9b63e4aacbedab68d08b4acbb', 'hex');

function mp4Box(json: Buffer, type: Buffer, marker: string): Buffer {
  const box = Buffer.alloc(24 + json.length + 12);
  box.writeUInt32BE(box.length, 0);
  box.write('uuid', 4, 'ascii');
  type.copy(box, 8);
  json.copy(box, 24);
  box.writeUInt32BE(json.length, box.length - 12);
  box.write(marker, box.length - 8, 'ascii');
  return box;
}

// Keep narration with the picture and audio when importers remove the final replay record.
export function phoneReplayBox(replay: ReplayBundle, scenes?: readonly { title: string; speech: string[] }[]): Buffer {
  const json = Buffer.from(JSON.stringify(replay), 'utf8');
  if (json.length > maxReplayBytes) throw new Error('The replay exceeds the phone import limit of 2 MB.');
  const replayBox = mp4Box(json, userType, 'SBMP4V01');
  if (!scenes?.length) return replayBox;
  const transcript = Buffer.from(JSON.stringify(scenes.map(({ title, speech }) => ({
    title, speech: speech.map(line => line.trim().replace(/\s+/gu, ' ')),
  }))), 'utf8');
  if (transcript.length > REPLAY_CAPTION_MAX_BYTES) return replayBox;
  return Buffer.concat([mp4Box(transcript, transcriptType, 'SBTXTV01'), replayBox]);
}

export async function embedPhoneReplay(file: string, box: Buffer): Promise<void> {
  const { size } = await fs.stat(file);
  if (size + box.length <= REPLAY_VIDEO_MAX_BYTES) {
    await fs.appendFile(file, box);
    return;
  }
  const replayLength = box.readUInt32BE(box.length - 12) + 36;
  if (size + replayLength > REPLAY_VIDEO_MAX_BYTES) throw new Error('The video exceeds the phone import limit of 64 MB.');
  await fs.appendFile(file, box.subarray(-replayLength));
}
