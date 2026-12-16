import browser from 'webextension-polyfill';
import { z } from 'zod';
import { readReplayChapters, REPLAY_VIDEO_CHUNK_BYTES, ReplayVideoFrameSchema, type ReplayChapter, type ReplayVideoView } from '@second-brain/shared/schemas';
import { NATIVE_HOST } from './native-sync';

const VideoFailureSchema = z.object({ code: z.enum(['video-tools', 'replay-changed']), error: z.string().min(1).max(250) });
export class VideoToolsUnavailable extends Error {}
export class ReplayChanged extends Error {}

export type TranscriptSection = { title?: string; paragraphs: string[] };

function readTranscript(captions: string, chapters: ReplayChapter[]): TranscriptSection[] {
  // The local renderer emits plain WebVTT cues and escapes these three characters.
  const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };
  const sections: TranscriptSection[] = chapters.length
    ? chapters.map(({ title }) => ({ title, paragraphs: [] }))
    : [{ paragraphs: [] }];
  let chapterIndex = 0;
  for (const cue of captions.split(/\r?\n\r?\n/)) {
    const [timing, ...lines] = cue.split(/\r?\n/);
    const start = timing.match(/^(\d+):(\d{2}):(\d{2}\.\d{3}) --> /);
    const text = lines.join(' ').trim();
    if (!start || !text) continue;
    const seconds = Number(start[1]) * 3600 + Number(start[2]) * 60 + Number(start[3]);
    while (chapterIndex + 1 < chapters.length && chapters[chapterIndex + 1].start <= seconds) chapterIndex++;
    sections[chapterIndex].paragraphs.push(text.replace(/&(?:amp|lt|gt);/g, match => entities[match as keyof typeof entities]));
  }
  return sections.filter(({ paragraphs }) => paragraphs.length > 0);
}

export function loadReplayVideo(
  date: string, signal: AbortSignal, request?: {
    sourceUrl?: string; render?: boolean; format?: 'mp4'; sourceLesson?: true; expectedView?: ReplayVideoView;
  },
): Promise<{ video: Blob; captions: Blob; chapters: ReplayChapter[]; transcript: TranscriptSection[] }> {
  const { format = 'webm', ...options } = request ?? {};
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const port = browser.runtime.connectNative(NATIVE_HOST);
    const chunks: ArrayBuffer[] = [];
    let bytes = 0;
    let expected = 0;
    let captions = '';
    let timeout: ReturnType<typeof setTimeout>;

    function stop() {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      port.onMessage.removeListener(message);
      port.onDisconnect.removeListener(disconnected);
      port.disconnect();
    }

    function abort() {
      stop();
      reject(signal.reason);
    }

    function disconnected() {
      stop();
      reject(new Error('The local video is unavailable'));
    }

    function waitForFrame(milliseconds = 30_000) {
      clearTimeout(timeout);
      timeout = setTimeout(disconnected, milliseconds);
    }

    function message(payload: unknown) {
      const failure = VideoFailureSchema.safeParse(payload);
      if (failure.success) {
        stop();
        const { code, error } = failure.data;
        reject(code === 'video-tools' ? new VideoToolsUnavailable(error) : new ReplayChanged(error));
        return;
      }
      try {
        const frame = ReplayVideoFrameSchema.parse(payload);
        waitForFrame();
        switch (frame.kind) {
          case 'start':
            if (expected || !frame.captions.startsWith('WEBVTT')) throw new Error('Invalid video metadata');
            expected = frame.bytes;
            captions = frame.captions;
            break;
          case 'chunk': {
            const raw = atob(frame.data);
            if (bytes >= expected || raw.length !== Math.min(REPLAY_VIDEO_CHUNK_BYTES, expected - bytes)) {
              throw new Error('Invalid video frame');
            }
            const chunk = new Uint8Array(raw.length);
            for (let index = 0; index < raw.length; index++) chunk[index] = raw.charCodeAt(index);
            chunks.push(chunk.buffer);
            bytes += raw.length;
            break;
          }
          case 'end': {
            if (!expected || bytes !== expected) throw new Error('Incomplete video');
            const chapters = readReplayChapters(captions);
            const transcript = format === 'webm' ? readTranscript(captions, chapters) : [];
            stop();
            resolve({
              video: new Blob(chunks, { type: `video/${format}` }),
              captions: new Blob([captions], { type: 'text/vtt' }),
              chapters,
              transcript,
            });
            break;
          }
        }
      } catch {
        disconnected();
      }
    }

    port.onMessage.addListener(message);
    port.onDisconnect.addListener(disconnected);
    signal.addEventListener('abort', abort, { once: true });
    waitForFrame(request?.render ? 930_000 : undefined);
    try {
      port.postMessage({ action: format === 'mp4' ? 'getPhoneReplayVideo' : 'getReplayVideo', date, ...options });
    } catch {
      disconnected();
    }
  });
}
