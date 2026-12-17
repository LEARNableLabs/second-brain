import { z } from 'zod';
import { CaptureEntrySchema, SAVED_PASSAGE_LIMIT } from './types.js';

// Schema for native messaging export response from extension
export const ExportResponseSchema = z.object({
  captures: z.record(z.string(), z.array(CaptureEntrySchema)),
  exportedAt: z.number(),
});
export type ExportResponse = z.infer<typeof ExportResponseSchema>;

export const ReplayCaptureSchema = CaptureEntrySchema.pick({
  url: true, title: true, domain: true, source: true,
});
export type ReplayCapture = z.infer<typeof ReplayCaptureSchema>;

const reviewSourcePriority: Record<ReplayCapture['source'], number> = { manual: 0, live: 1, backfill: 2 };

export function rankReviewSources<T extends ReplayCapture>(captures: readonly T[]): T[] {
  return captures.slice().reverse().sort((a, b) => reviewSourcePriority[a.source] - reviewSourcePriority[b.source]);
}

export function chooseReviewSource(captures: ReplayCapture[]): ReplayCapture | undefined {
  return rankReviewSources(captures)[0];
}

export const ReplayLessonSchema = z.object({
  topic: z.string().min(1),
  sourceUrl: z.string().url(),
  why: z.string().min(1),
  idea: z.string().min(1),
  example: z.string().trim().min(1).optional(),
  exercise: z.string().min(1),
  question: z.string().min(1),
  answer: z.string().min(1),
});

export type FocusedLesson = z.infer<typeof ReplayLessonSchema>;

export function lessonQuotesMatchPassage(lesson: Pick<FocusedLesson, 'idea' | 'answer' | 'why'>, passage?: string): boolean {
  const guidance = lesson.idea === lesson.answer ? lesson.answer.match(/^“(.+)”$/u)?.[1] : undefined;
  if (!guidance) return true;
  const explanation = lesson.why.match(/^“(.+)”$/u)?.[1];
  const evidence = passage?.replace(/\s+/gu, ' ');
  return Boolean(evidence?.includes(guidance) && (!explanation || evidence.includes(explanation)));
}

export const ReplayVideoViewSchema = z.object({
  sourceUrl: z.string().url(),
  lesson: ReplayLessonSchema.nullable(),
  passage: z.string().max(SAVED_PASSAGE_LIMIT).optional(),
});
export type ReplayVideoView = z.infer<typeof ReplayVideoViewSchema>;

export const ReplayBundleSchema = z.object({
  format: z.literal('second-brain-replay'),
  version: z.literal(1),
  date: z.iso.date(),
  captures: z.array(ReplayCaptureSchema).min(1),
  lesson: ReplayLessonSchema.optional(),
  focusUrl: z.string().url().optional(),
}).refine(
  bundle => !bundle.lesson || bundle.captures.some(capture => capture.url === bundle.lesson?.sourceUrl),
  { path: ['lesson', 'sourceUrl'], message: 'Lesson source must be one of the captures' },
).refine(
  bundle => !bundle.focusUrl || (!bundle.lesson && bundle.captures.some(capture => capture.url === bundle.focusUrl)),
  { path: ['focusUrl'], message: 'A source review must focus on one of its captures' },
);
export type ReplayBundle = z.infer<typeof ReplayBundleSchema>;

export function replaySource(bundle: ReplayBundle): ReplayCapture | undefined {
  const selected = bundle.lesson?.sourceUrl ?? bundle.focusUrl;
  return bundle.captures.find(capture => capture.url === selected) ?? chooseReviewSource(bundle.captures);
}

export function focusReplay(bundle: ReplayBundle, url: string): ReplayBundle {
  return ReplayBundleSchema.parse({ ...bundle, lesson: undefined, focusUrl: url });
}

// Re-export for convenience
export { CaptureEntrySchema, SAVED_PASSAGE_LIMIT, SavedPassageSchema } from './types.js';

const ReplayChapterSchema = z.object({
  start: z.number().min(0).lt(600),
  title: z.string().trim().min(1).max(280),
});
export type ReplayChapter = z.infer<typeof ReplayChapterSchema>;

export function readReplayChapters(captions: string): ReplayChapter[] {
  const note = captions.match(/(?:^|\r?\n\r?\n)NOTE Second Brain chapters\r?\n([^\r\n]+)/);
  if (!note) return [];
  try {
    const chapters = z.array(ReplayChapterSchema).min(2).max(32).parse(JSON.parse(note[1]));
    if (chapters[0].start !== 0 || chapters.some((chapter, index) => index > 0 && chapter.start <= chapters[index - 1].start)) return [];
    return chapters;
  } catch {
    return [];
  }
}

// Base64 expansion still leaves room for the native JSON envelope below Chrome's one-MiB limit.
export const REPLAY_TRANSFER_CHUNK_BYTES = 512 * 1024;
export const ReplayTransferFrameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('start'), bytes: z.number().int().positive() }),
  z.object({ kind: z.literal('chunk'), data: z.string().min(4).max(Math.ceil(REPLAY_TRANSFER_CHUNK_BYTES / 3) * 4) }),
  z.object({ kind: z.literal('end') }),
]);
export type ReplayTransferFrame = z.infer<typeof ReplayTransferFrameSchema>;

export const REPLAY_VIDEO_CHUNK_BYTES = 512 * 1024;
export const REPLAY_VIDEO_MAX_BYTES = 64 * 1024 * 1024;
// Leave room for base64-encoded video, the captured-item list, and recall markup.
export const REPLAY_HTML_MAX_BYTES = 2 * REPLAY_VIDEO_MAX_BYTES;
export const REPLAY_CAPTION_MAX_BYTES = 128 * 1024;

export const ReplayVideoFrameSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('start'),
    bytes: z.number().int().positive().max(REPLAY_VIDEO_MAX_BYTES),
    captions: z.string().max(REPLAY_CAPTION_MAX_BYTES),
  }),
  z.object({ kind: z.literal('chunk'), data: z.string().min(4).max(Math.ceil(REPLAY_VIDEO_CHUNK_BYTES / 3) * 4) }),
  z.object({ kind: z.literal('end') }),
]);
export type ReplayVideoFrame = z.infer<typeof ReplayVideoFrameSchema>;
