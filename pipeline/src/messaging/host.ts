/**
 * Native Messaging Host - handles messages from the browser extension.
 *
 * Supported actions:
 * - getCaptures: Extension sends all captures; host returns success confirmation
 * - ping: Health check; host returns { pong: true }
 * - getReplay and streamReplay: Read a day's local lesson and captures
 * - getReplayVideo and getPhoneReplayVideo: Read or render a replay for one of the day's captured sources
 * - getDailyVideoSettings and setDailyVideoEnabled: Read or change the local video preference
 *
 * CRITICAL: All logging to stderr via console.error(). Never console.log().
 */

import { NativePortClosed, readMessage, writeMessage } from './protocol.js';
import { createModuleLogger } from '@second-brain/shared/logger';
import path from 'node:path';
import { ExportResponseSchema, REPLAY_TRANSFER_CHUNK_BYTES, ReplayVideoViewSchema, SavedPassageSchema, focusReplay, replaySource } from '@second-brain/shared/schemas';
import { z } from 'zod';
import { getDatabase, closeDatabase } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { getLatestCaptureDateBefore, saveDatedCaptures } from '../db/operations.js';
import { loadConfig, getOutputDir } from '../config/reader.js';
import { dailyVideoEnabled, hourlyAutomationActive, setDailyVideoEnabled } from '../config/daily-video.js';
import { dateFromCaptureBucket, parseDate } from '../config/date.js';
import { readReplay } from '../replay/read.js';
import { removeDay } from '../privacy/remove-day.js';
import { getRemovalState, readDayRemoval } from '../db/removed-days.js';
import { hasReplayVideo, ReplayChanged, sendReplayVideo, sendStandaloneReplay } from './replay-video.js';
import { buildReplayStoryboard } from '../replay/storyboard.js';
import { ensureReplayMedia } from '../replay/video.js';
import { getCachedSourceLesson, getSourceReview, prepareSourceLesson, resolveSourcePassage } from '../replay/source-lesson.js';
import { reviewExplicitProcedure } from '../ai/generated-lesson.js';
import { checkLocalCuration, isLocalProvider, listLocalTextModels, LocalCurationUnavailable } from '../ai/provider.js';
import { getLocalModelPreference, localCurationConfig, localOllamaTarget, setLocalModelPreference } from '../config/local-model.js';
import { checkVideoTools, VideoToolsUnavailable } from '../replay/video-tools.js';

const logger = createModuleLogger('messaging:host');

export interface GetCapturesMessage {
  action: 'getCaptures';
  captures: Record<string, any[]>;
}

export interface PingMessage {
  action: 'ping';
}

export type NativeMessage = GetCapturesMessage | PingMessage
  | { action: 'getReplay'; date: unknown; videoOnDemand?: unknown; includeCaptureTimestamps?: unknown; streamLargeReplay?: unknown }
  | { action: 'getPreviousReplayDate'; before: unknown }
  | { action: 'getDailyVideoSettings' }
  | { action: 'checkVideoTools' }
  | { action: 'checkLocalCuration' }
  | { action: 'listLocalLessonModels' }
  | { action: 'setLocalLessonModel'; model: unknown }
  | { action: 'setDailyVideoEnabled'; enabled: unknown }
  | { action: 'getSourceReview'; date: unknown; sourceUrl: unknown; prepare?: unknown }
  | { action: 'resolveSourcePassage'; date: unknown; sourceUrl: unknown; browserPassage: unknown; desktopPassage: unknown; choice: unknown }
  | { action: 'removeDay'; date: unknown }
  | { action: 'syncCaptures'; captures: Record<string, unknown[]>; exportedAt: number };

async function readReplayResponse(date: unknown, onDemand: unknown) {
  let day: string;
  try {
    if (typeof date !== 'string') return { result: { error: 'Invalid replay date' } };
    day = parseDate(date);
  } catch {
    return { result: { error: 'Invalid replay date' } };
  }
  const outputDir = getOutputDir(await loadConfig());
  const replay = await readReplay(day, outputDir);
  const removal = !replay ? readDayRemoval(day) : undefined;
  const video = replay && await hasReplayVideo(replay.bundle, outputDir, 'webm', buildReplayStoryboard(replay.bundle, replay.videoEvidence));
  const result = { replay: replay?.bundle ?? null, ...(replay?.passage ? { passage: replay.passage } : {}),
    ...(removal ? { removal } : {}), ...(video ? { video: true } : {}),
    ...(replay && onDemand === true ? { videoOnDemand: true, phoneVideo: true, standaloneReplay: true, sourceLessons: true } : {}) };
  return { result, replay };
}

async function getReplay(date: unknown, onDemand: unknown, includeCaptureTimestamps: unknown, streamLargeReplay: unknown) {
  const { replay, result } = await readReplayResponse(date, onDemand);
  // Chrome rejects native-host replies larger than one MiB.
  const maximumReplyBytes = 1024 * 1024;
  if (replay && includeCaptureTimestamps === true) {
    const dated = { ...result, captureTimestamps: replay.captureTimestamps };
    if (Buffer.byteLength(JSON.stringify(dated), 'utf8') <= maximumReplyBytes) return dated;
    if (streamLargeReplay === true) return { streamReplay: true };
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > maximumReplyBytes) {
    if (streamLargeReplay === true) return { streamReplay: true };
    return { error: 'Replay is too large to open in the extension' };
  }
  return result;
}

async function streamReplay(date: unknown, onDemand: unknown, includeCaptureTimestamps: unknown): Promise<void> {
  const { replay, result } = await readReplayResponse(date, onDemand);
  const payload = replay && includeCaptureTimestamps === true
    ? { ...result, captureTimestamps: replay.captureTimestamps } : result;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const db = replay ? getDatabase() : undefined;
  try {
    // Send one snapshot. A concurrent deletion or capture change invalidates the entire transfer.
    const checkCurrent = () => {
      if (!db || !replay) return;
      const removal = getRemovalState(db, replay.bundle.date);
      if (removal) return removal;
      if (replay.isCurrent?.(db) === false) throw new ReplayChanged();
    };
    const send = async (frame: object) => {
      const removal = checkCurrent();
      await writeMessage(removal ? { replay: null, removal } : frame);
      return !removal;
    };
    if (!await send({ kind: 'start', bytes: body.length })) return;
    for (let offset = 0; offset < body.length; offset += REPLAY_TRANSFER_CHUNK_BYTES) {
      const data = body.subarray(offset, offset + REPLAY_TRANSFER_CHUNK_BYTES).toString('base64');
      if (!await send({ kind: 'chunk', data })) return;
    }
    await send({ kind: 'end' });
  } finally {
    if (db) closeDatabase(db);
  }
}

async function getSourceLesson(date: unknown, sourceUrl: unknown, prepare: unknown) {
  if (typeof date !== 'string' || typeof sourceUrl !== 'string') return { error: 'Invalid source review' };
  const day = parseDate(date);
  let saved = getSourceReview(day, sourceUrl);
  if (!saved) {
    const cached = getCachedSourceLesson(day, sourceUrl);
    return { canPrepare: Boolean(cached), ...(cached ? { lesson: cached.lesson } : {}) };
  }
  const llm = await localCurationConfig((await loadConfig()).llm);
  const localModel = llm && isLocalProvider(llm) ? llm : undefined;
  const canPrepare = Boolean(localModel || reviewExplicitProcedure(saved.passage.text));
  if (prepare === true && !saved.lesson) {
    if (!canPrepare) return { error: 'Set up local Ollama to prepare a lesson from this passage.' };
    try {
      await prepareSourceLesson(day, sourceUrl, localModel);
    } catch (error) {
      if (error instanceof LocalCurationUnavailable) return { error: error.message };
      throw error;
    }
    saved = getSourceReview(day, sourceUrl);
    if (!saved?.lesson) return { error: 'Could not prepare a lesson supported by this passage. You can still review the source.' };
  }
  const { passage, lesson, evidence } = saved;
  return { passage, lesson, evidence, canPrepare, canResolve: true };
}

const ResolutionSchema = z.object({ date: z.iso.date(), sourceUrl: z.url(), browserPassage: SavedPassageSchema,
  desktopPassage: SavedPassageSchema, choice: z.enum(['browser', 'desktop']) });

async function localLessonModels() {
  const config = await loadConfig();
  try {
    const [models, selected] = await Promise.all([listLocalTextModels(localOllamaTarget(config.llm)), getLocalModelPreference()]);
    return { models, selected };
  } catch (error) {
    if (error instanceof LocalCurationUnavailable) return { error: error.message };
    throw error;
  }
}

async function setLocalLessonModel(value: unknown) {
  if (value === null) {
    await setLocalModelPreference(null);
    return { selected: null };
  }
  if (typeof value !== 'string' || !value) return { error: 'Choose an installed local model.' };
  const available = await localLessonModels();
  if (available.error) return { error: available.error };
  if (!available.models?.includes(value)) return { error: 'That model is no longer available for local lessons. Refresh the installed models.' };
  await setLocalModelPreference(value);
  return { selected: value };
}

function getPreviousReplayDate(before: unknown) {
  const parsed = z.iso.date().safeParse(before);
  if (!parsed.success) return { error: 'Invalid replay date' };
  const db = getDatabase();
  try {
    migrate(db);
    return { date: getLatestCaptureDateBefore(db, parsed.data) };
  } finally {
    closeDatabase(db);
  }
}

export function handleMessage(msg: NativeMessage): any {
  if (!msg || typeof msg !== 'object') return { error: 'Invalid message' };
  logger.info({ action: msg.action }, 'handling message');
  switch (msg.action) {
    case 'getReplay':
      return getReplay(msg.date, msg.videoOnDemand, msg.includeCaptureTimestamps, msg.streamLargeReplay);
    case 'getPreviousReplayDate':
      return getPreviousReplayDate(msg.before);
    case 'getDailyVideoSettings':
      return Promise.all([loadConfig().then(config => dailyVideoEnabled(config.dailyVideo)), hourlyAutomationActive()])
        .then(([enabled, automationActive]) => ({ enabled, automationActive,
          platform: process.platform === 'linux' || process.platform === 'darwin' ? process.platform : 'other' }));
    case 'checkVideoTools':
      return checkVideoTools();
    case 'checkLocalCuration':
      return loadConfig().then(async ({ llm }) => checkLocalCuration(await localCurationConfig(llm)));
    case 'listLocalLessonModels':
      return localLessonModels();
    case 'setLocalLessonModel':
      return setLocalLessonModel(msg.model);
    case 'setDailyVideoEnabled': {
      const { enabled } = msg;
      if (typeof enabled !== 'boolean') return { error: 'Choose whether to generate daily videos.' };
      return setDailyVideoEnabled(enabled).then(() => ({ enabled }));
    }
    case 'getSourceReview':
      return getSourceLesson(msg.date, msg.sourceUrl, msg.prepare);
    case 'resolveSourcePassage': {
      const parsed = ResolutionSchema.safeParse(msg);
      if (!parsed.success) return { error: 'Could not read the passage choice.' };
      const { date, sourceUrl, browserPassage, desktopPassage, choice } = parsed.data;
      const passage = resolveSourcePassage(date, sourceUrl, browserPassage, desktopPassage, choice);
      return passage ? { passage } : { error: 'The desktop passage changed. Reopen the day to compare the latest versions.' };
    }
    case 'removeDay':
      if (typeof msg.date !== 'string') return { error: 'Invalid replay date' };
      return removeDay(msg.date).then(() => ({ removed: true }));
    case 'syncCaptures': {
      const parsed = ExportResponseSchema.safeParse(msg);
      if (!parsed.success) return { error: 'Invalid captures payload' };
      const entries = Object.entries(parsed.data.captures).flatMap(([key, captures]) => captures.map(capture => ({
        capture, date: dateFromCaptureBucket(key, capture.timestamp),
      })));
      const db = getDatabase();
      try {
        migrate(db);
        const result = saveDatedCaptures(db, entries);
        // Acknowledge only after the transaction commits. Keep responses small.
        return { success: true, received: entries.length, ...result,
          ...(entries.some(({ capture }) => capture.passage)
            ? { passagesSupported: true, passageConflicts: result.passageConflicts ?? [] } : {}) };
      } finally {
        closeDatabase(db);
      }
    }
    case 'getCaptures': {
      const capturesByDate = msg.captures || {};
      let totalCount = 0;
      for (const dateKey of Object.keys(capturesByDate)) {
        totalCount += capturesByDate[dateKey].length;
      }
      logger.info({ totalCount, days: Object.keys(capturesByDate).length }, 'received captures');
      return { success: true, received: totalCount, captures: capturesByDate };
    }
    case 'ping':
      logger.debug('ping received');
      return { pong: true };
    default:
      logger.warn({ action: (msg as any).action }, 'unknown action');
      return { error: `Unknown action: ${(msg as any).action}` };
  }
}

export async function runHost(): Promise<void> {
  logger.info('native messaging host starting');
  // A tab can close its port while the host is in the middle of sending a frame.
  process.stdout.on('error', error => logger.debug({ err: error }, 'native output closed'));
  try {
    const msg = await readMessage();
    logger.info({ action: msg?.action }, 'received message');
    if (msg?.action === 'streamReplay') {
      await streamReplay(msg.date, msg.videoOnDemand, msg.includeCaptureTimestamps);
    } else if (msg?.action === 'getReplayVideo' || msg?.action === 'getPhoneReplayVideo' || msg?.action === 'getStandaloneReplay') {
      const format = msg.action === 'getReplayVideo' ? 'webm' : 'mp4';
      if (typeof msg.date !== 'string') throw new Error('Video is unavailable for this date');
      const expected = ReplayVideoViewSchema.optional().parse(msg.expectedView);
      const date = parseDate(msg.date);
      const outputDir = getOutputDir(await loadConfig());
      const replay = await readReplay(date, outputDir);
      if (!replay) throw new ReplayChanged();
      let bundle = replay.bundle;
      if (msg.sourceUrl !== undefined) {
        if (typeof msg.sourceUrl !== 'string' || !bundle.captures.some(capture => capture.url === msg.sourceUrl)) {
          if (expected) throw new ReplayChanged();
          await writeMessage({ error: 'This source is not in the local companion’s replay.' });
          return;
        }
        if (expected || replaySource(bundle)?.url !== msg.sourceUrl) bundle = focusReplay(bundle, msg.sourceUrl);
      }
      const sourceReview = msg.sourceLesson === true && typeof msg.sourceUrl === 'string'
        ? getSourceReview(date, msg.sourceUrl) ?? getCachedSourceLesson(date, msg.sourceUrl) : undefined;
      if (msg.sourceLesson === true) {
        if (!sourceReview?.lesson) throw new ReplayChanged();
        bundle = { ...bundle, lesson: sourceReview.lesson, focusUrl: undefined };
      }
      if (expected && (replaySource(bundle)?.url !== expected.sourceUrl
          || JSON.stringify(bundle.lesson ?? null) !== JSON.stringify(expected.lesson))) throw new ReplayChanged();
      const passage = format === 'webm' && !bundle.lesson
        ? replay.passages.find(item => item.url === replaySource(bundle)?.url) : undefined;
      if (expected?.passage !== undefined && expected.passage !== passage?.text) throw new ReplayChanged();
      const sourceEvidence = format === 'webm' && !bundle.lesson ? passage ?? replay.videoEvidence : undefined;
      const storyboard = buildReplayStoryboard(bundle, sourceEvidence);
      const isLessonCurrent = sourceReview?.isLessonCurrent;
      const isCurrent = isLessonCurrent
        ? (db: Parameters<typeof isLessonCurrent>[0]) => replay.isCurrent?.(db) !== false && isLessonCurrent(db)
        : replay.isCurrent;
      if ((msg.render === true || format === 'mp4') && !await hasReplayVideo(bundle, outputDir, format, storyboard)) {
        const ready = await ensureReplayMedia(path.join(outputDir, 'recaps'), date, storyboard, format,
          format === 'mp4' ? bundle : undefined, isCurrent);
        if (!ready) throw new ReplayChanged();
      }
      if (msg.action === 'getStandaloneReplay') await sendStandaloneReplay(bundle, outputDir, writeMessage, isCurrent, storyboard);
      else await sendReplayVideo(bundle, outputDir, writeMessage, format, isCurrent, storyboard);
    } else {
      await writeMessage(await handleMessage(msg));
    }
    logger.info('response sent');
  } catch (err) {
    if (err instanceof NativePortClosed) return;
    logger.error({ err }, 'native host error');
    const failure = err instanceof VideoToolsUnavailable ? { error: err.message, code: 'video-tools' }
      : err instanceof ReplayChanged ? { error: err.message, code: 'replay-changed' }
      : { error: 'The local companion could not complete the request' };
    await writeMessage(failure).catch(() => {});
  }
}
