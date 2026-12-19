import browser from 'webextension-polyfill';
import { z } from 'zod';
import {
  lessonQuotesMatchPassage, REPLAY_TRANSFER_CHUNK_BYTES, ReplayBundleSchema, ReplayLessonSchema, ReplayTransferFrameSchema,
  SavedPassageSchema, replaySource, type ReplayBundle, type ReplayCapture,
} from '@second-brain/shared/schemas';
import { NATIVE_HOST } from './native-sync';
import { confirmPassageChoice, getDayRemoval, getStoredDay, recordDayRemoval, type DayRemoval } from './capture-store';

export { focusReplay } from '@second-brain/shared/schemas';

const ReplayPassageSchema = SavedPassageSchema.extend({ url: z.string().url() });
export type ReplayPassage = z.infer<typeof ReplayPassageSchema> & { pendingSync?: boolean };

type ReplayReply = {
  replay?: unknown; captureTimestamps?: unknown; passage?: unknown; removal?: unknown; error?: unknown;
  video?: unknown; videoOnDemand?: unknown; phoneVideo?: unknown; standaloneReplay?: unknown;
  sourceLessons?: unknown; streamReplay?: unknown;
};
const replayRequestOptions = { videoOnDemand: true, includeCaptureTimestamps: true };
const replayTransferFailure = 'Could not read the full day from the local companion.';
const ReplayRemovalResponseSchema = z.object({ replay: z.null(), removal: z.enum(['pending', 'removed']) });

function streamDailyReplay(date: string): Promise<ReplayReply> {
  return new Promise((resolve, reject) => {
    const port = browser.runtime.connectNative(NATIVE_HOST);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text: string[] = [];
    let expected = 0;
    let received = 0;
    let timeout: ReturnType<typeof setTimeout>;

    function stop() {
      clearTimeout(timeout);
      port.onMessage.removeListener(message);
      port.onDisconnect.removeListener(failed);
      port.disconnect();
    }

    function failed() {
      stop();
      reject(new Error(replayTransferFailure));
    }

    function waitForFrame() {
      clearTimeout(timeout);
      timeout = setTimeout(failed, 30_000);
    }

    function message(payload: unknown) {
      const removal = ReplayRemovalResponseSchema.safeParse(payload);
      if (removal.success) {
        stop();
        resolve(removal.data);
        return;
      }
      try {
        const frame = ReplayTransferFrameSchema.parse(payload);
        waitForFrame();
        switch (frame.kind) {
          case 'start':
            if (expected) throw new Error('Duplicate replay header');
            expected = frame.bytes;
            break;
          case 'chunk': {
            const raw = atob(frame.data);
            if (received >= expected || raw.length !== Math.min(REPLAY_TRANSFER_CHUNK_BYTES, expected - received)) {
              throw new Error('Invalid replay chunk size');
            }
            const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
            text.push(decoder.decode(bytes, { stream: true }));
            received += bytes.length;
            break;
          }
          case 'end': {
            if (!expected || received !== expected) throw new Error('Incomplete replay');
            text.push(decoder.decode());
            const reply = JSON.parse(text.join('')) as ReplayReply;
            if (!reply || typeof reply !== 'object' || !('replay' in reply)) throw new Error('Invalid replay response');
            stop();
            resolve(reply);
            break;
          }
        }
      } catch {
        failed();
      }
    }

    port.onMessage.addListener(message);
    port.onDisconnect.addListener(failed);
    waitForFrame();
    try {
      port.postMessage({ action: 'streamReplay', date, ...replayRequestOptions });
    } catch {
      failed();
    }
  });
}

export async function loadDailyReplay(date: string): Promise<{
  bundle?: ReplayBundle; passages?: ReplayPassage[]; browserOnly: boolean; removal?: DayRemoval; video?: boolean; videoSources?: string[];
  companionFocus?: string; phoneVideo?: boolean; standaloneReplay?: boolean; sourceLessons?: boolean; lessonAwaitingPassageSync?: string;
  companionLoadFailed?: boolean;
}> {
  const currentRemoval = await getDayRemoval(date);
  if (currentRemoval) return { browserOnly: true, removal: currentRemoval };
  let reply = await browser.runtime.sendNativeMessage(NATIVE_HOST, {
    action: 'getReplay', date, ...replayRequestOptions, streamLargeReplay: true,
  }).catch(() => null) as ReplayReply | null;
  if (reply?.streamReplay === true) {
    reply = await streamDailyReplay(date).catch(() => ({ error: replayTransferFailure }));
  }
  // A passage can be edited in the browser while the companion is opening the day.
  const local = await getStoredDay(date).catch(() => undefined);
  const simultaneousRemoval = await getDayRemoval(date);
  if (simultaneousRemoval) return { browserOnly: true, removal: simultaneousRemoval };
  if (reply?.removal === 'pending' || reply?.removal === 'removed') {
    await recordDayRemoval(date, reply.removal);
    return { browserOnly: false, removal: reply.removal };
  }
  const parsed = ReplayBundleSchema.safeParse(reply?.replay);
  const fromCompanion = parsed.success && parsed.data.date === date ? parsed.data : undefined;
  const browserOnly = !fromCompanion && reply?.replay !== null;
  const companionLoadFailed = !fromCompanion && typeof reply?.error === 'string';
  if (!fromCompanion && !local) throw new Error('Could not read local captures');

  const captures = new Map<string, { capture: ReplayCapture; timestamp?: number }>();
  const companionCaptures = fromCompanion?.captures ?? [];
  const parsedTimestamps = z.array(z.number()).safeParse(reply?.captureTimestamps);
  const timestamps = parsedTimestamps.success && parsedTimestamps.data.length === companionCaptures.length
    ? parsedTimestamps.data : [];
  for (const [index, capture] of companionCaptures.entries()) {
    captures.set(capture.url, { capture, timestamp: timestamps[index] });
  }
  const localCaptures = local ?? [];
  for (const capture of localCaptures) {
    const prior = captures.get(capture.url);
    const preferred = !prior || (prior.capture.source !== 'manual' && capture.source === 'manual') ? capture : prior.capture;
    captures.set(capture.url, { capture: preferred, timestamp: Math.min(prior?.timestamp ?? capture.timestamp, capture.timestamp) });
  }
  if (!captures.size) return { browserOnly, ...(companionLoadFailed ? { companionLoadFailed } : {}) };
  const ordered = [...captures.values()];
  // Older companions can omit timestamps. Keep their existing order when the merged day is incomplete.
  if (ordered.every(item => item.timestamp !== undefined)) ordered.sort((a, b) => a.timestamp! - b.timestamp!);
  const candidate = ReplayPassageSchema.safeParse(fromCompanion ? reply?.passage : undefined);
  const desktopPassage = candidate.success ? candidate.data : undefined;
  const passages = new Map<string, ReplayPassage>();
  if (desktopPassage) passages.set(desktopPassage.url, desktopPassage);
  for (const { url, source, passage, acknowledged } of localCaptures) {
    const existing = passages.get(url);
    if (source === 'manual' && passage && (!acknowledged || !existing || passage.savedAt > existing.savedAt)) {
      passages.set(url, { url, ...passage, pendingSync: !acknowledged });
    }
  }
  const byRecency = [...passages.values()].filter(item => captures.has(item.url)).sort((a, b) => b.savedAt - a.savedAt);
  const companionLesson = fromCompanion?.lesson;
  const lessonPassage = companionLesson && passages.get(companionLesson.sourceUrl);
  const lessonAwaitingPassageSync = companionLesson && lessonPassage && lessonPassage !== desktopPassage
    && !lessonQuotesMatchPassage(companionLesson, lessonPassage.text) ? companionLesson.sourceUrl : undefined;
  const lesson = lessonAwaitingPassageSync ? undefined : companionLesson;
  const focusUrl = lesson ? undefined : lessonAwaitingPassageSync ?? byRecency[0]?.url ?? fromCompanion?.focusUrl;
  const bundle = ReplayBundleSchema.parse({
    format: 'second-brain-replay',
    version: 1,
    date,
    lesson,
    ...(focusUrl ? { focusUrl } : {}),
    captures: ordered.map(item => item.capture),
  });
  const companionFocus = fromCompanion && replaySource(fromCompanion)?.url;
  const videoSource = fromCompanion
    ? fromCompanion.lesson?.sourceUrl ?? fromCompanion.focusUrl ?? desktopPassage?.url ?? companionFocus : undefined;
  return {
    browserOnly: !fromCompanion,
    ...(companionLoadFailed ? { companionLoadFailed } : {}),
    ...(byRecency.length ? { passages: byRecency } : {}),
    ...(reply?.videoOnDemand === true && fromCompanion ? { videoSources: fromCompanion.captures.map(capture => capture.url) } : {}),
    ...(companionFocus ? { companionFocus } : {}),
    ...(reply?.sourceLessons === true && fromCompanion ? { sourceLessons: true } : {}),
    ...(reply?.phoneVideo === true && fromCompanion ? { phoneVideo: true } : {}),
    ...(reply?.standaloneReplay === true && fromCompanion ? { standaloneReplay: true } : {}),
    ...(lessonAwaitingPassageSync ? { lessonAwaitingPassageSync } : {}),
    ...(reply?.video === true && !lessonAwaitingPassageSync && videoSource === replaySource(bundle)?.url ? { video: true } : {}),
    bundle,
  };
}

export async function getPreviousCompanionReplayDate(before: string): Promise<string | undefined> {
  const reply = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'getPreviousReplayDate', before })
    .catch(() => null);
  const date = z.object({ date: z.iso.date() }).safeParse(reply);
  if (date.success && date.data.date < before) return date.data.date;
}

const SourceEvidenceSchema = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() });
export type SourceEvidence = z.infer<typeof SourceEvidenceSchema>;

const SourceReviewSchema = z.object({
  canPrepare: z.boolean(),
  canResolve: z.boolean().optional(),
  passage: ReplayPassageSchema.optional(),
  lesson: ReplayLessonSchema.optional(),
  evidence: z.unknown().optional(),
});

const PassageChoiceResponse = z.union([
  z.object({ passage: ReplayPassageSchema }),
  z.object({ error: z.string().max(250) }),
]);

export async function chooseSourcePassage(date: string, browserPassage: ReplayPassage,
  desktopPassage: ReplayPassage, choice: 'browser' | 'desktop'): Promise<ReplayPassage> {
  const sourceUrl = browserPassage.url;
  if (sourceUrl !== desktopPassage.url) throw new Error('The passages are from different sources.');
  const passage = await confirmPassageChoice(date, sourceUrl, browserPassage, async () => {
    const response: unknown = await browser.runtime.sendNativeMessage(NATIVE_HOST, {
      action: 'resolveSourcePassage', date, sourceUrl, browserPassage: SavedPassageSchema.parse(browserPassage),
      desktopPassage: SavedPassageSchema.parse(desktopPassage), choice,
    });
    const result = PassageChoiceResponse.safeParse(response);
    const unconfirmed = 'The local companion could not confirm the passage choice.';
    if (!result.success) throw new Error(unconfirmed);
    if ('error' in result.data) throw new Error(result.data.error);
    const chosen = choice === 'browser' ? browserPassage : desktopPassage;
    const { passage: saved } = result.data;
    if (saved.url !== sourceUrl || saved.text !== chosen.text
        || saved.savedAt <= Math.max(browserPassage.savedAt, desktopPassage.savedAt)) throw new Error(unconfirmed);
    return saved;
  });
  return { url: sourceUrl, ...passage };
}

export async function loadSourceReview(date: string, sourceUrl: string, prepare: boolean) {
  const reply: unknown = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'getSourceReview', date, sourceUrl, prepare });
  const parsed = SourceReviewSchema.safeParse(reply);
  if (!parsed.success) {
    const failure = z.object({ error: z.string().max(250) }).safeParse(reply);
    throw new Error(failure.success ? failure.data.error : 'Could not open the local source lesson.');
  }
  const { lesson, passage } = parsed.data;
  if ((lesson && lesson.sourceUrl !== sourceUrl) || (passage && passage.url !== sourceUrl)) {
    throw new Error('The local lesson is for another source.');
  }
  const range = SourceEvidenceSchema.safeParse(parsed.data.evidence);
  const evidence = range.success && lesson && passage && range.data.start < range.data.end && range.data.end <= passage.text.length
    ? range.data : undefined;
  return { ...parsed.data, evidence };
}
