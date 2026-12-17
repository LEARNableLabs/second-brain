import { readFile } from 'node:fs/promises';
import { sampleReplay, sampleTranscript } from '@second-brain/shared/sample-replay';
import { phoneReplayBox } from './phone-video.js';

export async function readBundledSampleVideo(format: 'video' | 'phone-replay'): Promise<Buffer> {
  const video = await readFile(new URL('../../../mobile/demo/res/raw/sample_replay_video.mp4', import.meta.url));
  if (format === 'video') return video;
  const scenes = sampleTranscript.map(({ title, paragraphs }) => ({ title, speech: paragraphs }));
  return Buffer.concat([video, phoneReplayBox(sampleReplay, scenes)]);
}
