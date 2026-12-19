import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { REPLAY_CAPTION_MAX_BYTES, REPLAY_VIDEO_MAX_BYTES } from '@second-brain/shared/schemas';

export type ReplayVideoFormat = 'webm' | 'mp4';

function openMediaFile(file: string, limit: number) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > limit) throw new Error('Replay media is unavailable');
    return { fd, size: stat.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function openReplayFiles(directory: string, format: ReplayVideoFormat) {
  const video = openMediaFile(path.join(directory, 'replay.' + format), REPLAY_VIDEO_MAX_BYTES);
  try {
    const header = Buffer.alloc(8);
    if (readSync(video.fd, header, 0, header.length, 0) !== header.length
        || (format === 'webm' ? header.readUInt32BE(0) !== 0x1a45dfa3 : header.toString('ascii', 4) !== 'ftyp')) {
      throw new Error('Replay video has an invalid container header');
    }

    const track = openMediaFile(path.join(directory, 'replay.vtt'), REPLAY_CAPTION_MAX_BYTES);
    try {
      const bytes = Buffer.alloc(track.size);
      if (readSync(track.fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error('Replay captions are unavailable');
      const captions = bytes.toString('utf8');
      if (!/^WEBVTT(?:[ \t][^\r\n]*)?\r?\n/.test(captions)) throw new Error('Replay captions are unavailable');
      return { video, captions };
    } finally {
      closeSync(track.fd);
    }
  } catch (error) {
    closeSync(video.fd);
    throw error;
  }
}

export function replayFilesReady(directory: string, format: ReplayVideoFormat): boolean {
  try {
    const { video } = openReplayFiles(directory, format);
    closeSync(video.fd);
    return true;
  } catch {
    return false;
  }
}
