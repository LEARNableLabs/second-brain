import type Database from 'better-sqlite3';
import { closeSync, readFileSync, readSync, promises as fs } from 'node:fs';
import path from 'node:path';
import {
  REPLAY_HTML_MAX_BYTES, REPLAY_TRANSFER_CHUNK_BYTES, REPLAY_VIDEO_CHUNK_BYTES,
  type ReplayBundle, type ReplayTransferFrame, type ReplayVideoFrame,
} from '@second-brain/shared/schemas';
import { closeDatabase, getDatabase } from '../db/connection.js';
import { isDayRemoved } from '../db/removed-days.js';
import { buildReplayStoryboard } from '../replay/storyboard.js';
import { phoneReplayBox } from '../replay/phone-video.js';
import { renderStandaloneReplayPage, replayVideoDigest } from '../replay/video.js';
import { openReplayFiles, type ReplayVideoFormat } from '../replay/media-files.js';

export class ReplayChanged extends Error {
  constructor() {
    super('This replay changed or was removed. Reopen the day to check for updates.');
  }
}

async function openReplayMedia(replay: ReplayBundle, outputDir: string, format: ReplayVideoFormat,
  storyboard: ReturnType<typeof buildReplayStoryboard>) {
  const base = await fs.realpath(outputDir);
  const phoneBox = format === 'mp4' ? phoneReplayBox(replay, storyboard.scenes) : undefined;
  const digest = await replayVideoDigest(JSON.stringify(storyboard), format, phoneBox);
  const directory = path.join(base, 'recaps', replay.date + (format === 'mp4' ? '-mobile-video' : '-video'), digest);
  // The browser supplies a date. The actual media paths come from the app's current lesson.
  if (await fs.realpath(directory) !== directory) throw new Error('Replay media is unavailable');
  return openReplayFiles(directory, format);
}

export async function hasReplayVideo(
  replay: ReplayBundle, outputDir: string, format: ReplayVideoFormat = 'webm',
  storyboard = buildReplayStoryboard(replay),
): Promise<boolean> {
  try {
    const { video } = await openReplayMedia(replay, outputDir, format, storyboard);
    closeSync(video.fd);
    return true;
  } catch {
    return false;
  }
}

async function withAvailableReplayMedia(
  replay: ReplayBundle, outputDir: string, format: ReplayVideoFormat, storyboard: ReturnType<typeof buildReplayStoryboard>,
  isCurrent: ((db: Database.Database) => boolean) | undefined,
  transfer: (media: ReturnType<typeof openReplayFiles>, checkAvailable: () => void) => Promise<void>,
) {
  const db = getDatabase();
  try {
    const checkAvailable = () => {
      if (isDayRemoved(db, replay.date) || isCurrent?.(db) === false) throw new ReplayChanged();
    };
    checkAvailable();
    const media = await openReplayMedia(replay, outputDir, format, storyboard);
    try {
      checkAvailable();
      await transfer(media, checkAvailable);
    } finally {
      closeSync(media.video.fd);
    }
  } finally {
    closeDatabase(db);
  }
}

export async function sendReplayVideo(
  replay: ReplayBundle, outputDir: string, send: (frame: ReplayVideoFrame) => Promise<void>, format: ReplayVideoFormat = 'webm',
  isCurrent?: (db: Database.Database) => boolean, storyboard = buildReplayStoryboard(replay),
): Promise<void> {
  await withAvailableReplayMedia(replay, outputDir, format, storyboard, isCurrent, async ({ video, captions }, checkAvailable) => {
    await send({ kind: 'start', bytes: video.size, captions });
    const buffer = Buffer.alloc(REPLAY_VIDEO_CHUNK_BYTES);
    let offset = 0;
    while (offset < video.size) {
      const length = Math.min(buffer.length, video.size - offset);
      const bytesRead = readSync(video.fd, buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error('Replay video is unavailable');
      checkAvailable();
      offset += bytesRead;
      await send({ kind: 'chunk', data: buffer.toString('base64', 0, bytesRead) });
    }
    checkAvailable();
    await send({ kind: 'end' });
  });
}

export async function sendStandaloneReplay(
  replay: ReplayBundle, outputDir: string, send: (frame: ReplayTransferFrame) => Promise<void>,
  isCurrent?: (db: Database.Database) => boolean, storyboard = buildReplayStoryboard(replay),
): Promise<void> {
  await withAvailableReplayMedia(replay, outputDir, 'mp4', storyboard, isCurrent, async ({ video, captions }, checkAvailable) => {
    const page = Buffer.from(renderStandaloneReplayPage(replay, storyboard, readFileSync(video.fd), captions));
    if (page.length > REPLAY_HTML_MAX_BYTES) throw new Error('The offline replay is too large to download');
    checkAvailable();
    await send({ kind: 'start', bytes: page.length });
    for (let offset = 0; offset < page.length; offset += REPLAY_TRANSFER_CHUNK_BYTES) {
      checkAvailable();
      await send({ kind: 'chunk', data: page.subarray(offset, offset + REPLAY_TRANSFER_CHUNK_BYTES).toString('base64') });
    }
    checkAvailable();
    await send({ kind: 'end' });
  });
}
