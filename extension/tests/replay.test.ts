import { beforeEach, describe, expect, it, vi } from 'vitest';
import { replaySource, type ReplayBundle } from '@second-brain/shared/schemas';
import { chooseSourcePassage, focusReplay, loadDailyReplay, loadSourceReview } from '../components/replay';

const date = '2026-12-13';
const capture = { url: 'https://example.org/study', title: 'A source', domain: 'example.org', source: 'live' };
const lesson = {
  topic: 'One idea', sourceUrl: capture.url, why: 'It came up today', idea: 'Think about it',
  exercise: 'Try it', question: 'How?', answer: 'Compare against the source',
};

beforeEach(() => {
  chrome.storage.local.get = vi.fn(async () => ({
    captureLayout: 1,
    [`captures:${date}`]: [{ ...capture, source: 'manual', timestamp: 1 }],
  })) as any;
});

describe('Daily Replay', () => {
  it('exports a source review focused on a chosen capture and keeps the suggested lesson intact', () => {
    const first = { ...capture, source: 'live' as const };
    const other = { ...first, url: 'https://example.org/other' };
    const replay: ReplayBundle = { format: 'second-brain-replay', version: 1, date, captures: [first, other], lesson };
    const sourceReview = focusReplay(replay, other.url);
    expect(JSON.parse(JSON.stringify(sourceReview))).toEqual({
      format: replay.format, version: 1, date, captures: replay.captures, focusUrl: other.url,
    });
    expect(replay.lesson).toEqual(lesson);
    expect(() => focusReplay(replay, 'https://example.org/unseen')).toThrow();
  });

  it('preserves the companion lesson and merges a newer manual capture', async () => {
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture], lesson },
      video: true,
    })) as any;
    const result = await loadDailyReplay(date);
    expect(result.browserOnly).toBe(false);
    expect(result.video).toBe(true);
    expect(result.bundle?.lesson).toEqual(lesson);
    expect(result.bundle?.captures).toEqual([{ ...capture, source: 'manual' }]);
  });

  it('uses browser captures offline and ignores a companion response for a different date', async () => {
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date: '2026-12-12', captures: [capture], lesson },
    })) as any;
    const result = await loadDailyReplay(date);
    expect(result.browserOnly).toBe(true);
    expect(result.bundle?.lesson).toBeUndefined();
    expect(result.bundle?.date).toBe(date);
    expect(await loadDailyReplay('2026-12-11')).toEqual({ browserOnly: true });
  });

  it('keeps mixed captures chronological and suggests the latest manual save', async () => {
    const desktop = { ...capture, source: 'manual', url: 'https://example.org/desktop' };
    const local = { ...capture, source: 'manual', url: 'https://example.org/browser' };
    const latest = { ...capture, url: 'https://example.org/latest' };
    chrome.storage.local.get = vi.fn(async () => ({ captureLayout: 1, [`captures:${date}`]: [
      { ...local, timestamp: 10 }, { ...latest, timestamp: 30 },
    ] })) as any;
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [desktop] },
      captureTimestamps: [20],
    })) as any;
    const { bundle } = await loadDailyReplay(date);
    expect(bundle?.captures).toEqual([local, desktop, latest]);
    expect(bundle && replaySource(bundle)).toEqual(desktop);
  });

  it('keeps the existing merge order when an older companion has unknown capture times', async () => {
    const local = { ...capture, url: 'https://example.org/browser' };
    chrome.storage.local.get = vi.fn(async () => ({ captureLayout: 1, [`captures:${date}`]: [
      { ...local, timestamp: 10 },
    ] })) as any;
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture] },
    })) as any;
    expect((await loadDailyReplay(date)).bundle?.captures).toEqual([capture, local]);
  });

  it('keeps a video hidden when a newer browser-only passage changes the recommended source', async () => {
    const other = { ...capture, url: 'https://example.org/other', source: 'manual', timestamp: 2,
      passage: { text: 'A newer passage', savedAt: 2 } };
    chrome.storage.local.get = vi.fn(async () => ({ captureLayout: 1, [`captures:${date}`]: [other] })) as any;
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture] }, video: true, videoOnDemand: true, phoneVideo: true,
    })) as any;
    const replay = await loadDailyReplay(date);
    expect(replay.bundle?.focusUrl).toBe(other.url);
    expect(replay.video).toBeUndefined();
    expect(replay.videoSources).toEqual([capture.url]);
    expect(replay.phoneVideo).toBe(true);
    expect(replay.passages?.[0].text).toBe('A newer passage');
  });

  it('shows an unconfirmed browser passage even if the desktop has a more recent timestamp', async () => {
    chrome.storage.local.get = vi.fn(async () => ({ captureLayout: 1, [`captures:${date}`]: [{ ...capture,
      source: 'manual', timestamp: 1, passage: { text: 'Browser copy', savedAt: 2 } }] })) as any;
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture] },
      passage: { url: capture.url, text: 'Desktop copy', savedAt: 3 },
    })) as any;
    expect((await loadDailyReplay(date)).passages).toEqual([
      { url: capture.url, text: 'Browser copy', savedAt: 2, pendingSync: true },
    ]);
  });

  it.each([true, false])('checks the browser draft before showing a quoted companion lesson (supported: %s)', async supported => {
    const rule = 'Compare air temperature at the same height.';
    const explanation = 'Sensor height can affect the reading.';
    const browserText = supported ? `${rule}\n${explanation}` : `${rule} Use shielded instruments.`;
    const companionLesson = { ...lesson, idea: `“${rule}”`, answer: `“${rule}”`, why: `“${explanation}”` };
    chrome.storage.local.get = vi.fn(async () => ({
      captureLayout: 1,
      [`captures:${date}`]: [{ ...capture, source: 'manual', timestamp: 1, passage: { text: browserText, savedAt: 2 } }],
    })) as any;
    chrome.runtime.sendNativeMessage = vi.fn(async () => ({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture], lesson: companionLesson },
      passage: { url: capture.url, text: `${rule} ${explanation}`, savedAt: 3 },
      video: true, videoOnDemand: true, phoneVideo: true, sourceLessons: true,
    })) as any;
    const replay = await loadDailyReplay(date);
    expect(replay.passages?.[0]).toMatchObject({ text: browserText, pendingSync: true });
    expect(replay.bundle?.lesson).toEqual(supported ? companionLesson : undefined);
    expect(replay.lessonAwaitingPassageSync).toBe(supported ? undefined : capture.url);
    expect(replay.video).toBe(supported ? true : undefined);
    expect(replay.sourceLessons).toBe(true);
    if (!supported) expect(replay.bundle?.focusUrl).toBe(capture.url);
  });

  it('uses the saved browser edit made while the companion replay is opening', async () => {
    const old = 'Take two readings at the same height.';
    const edited = 'Wait for both thermometers to settle.';
    const companionLesson = { ...lesson, idea: `“${old}”`, answer: `“${old}”` };
    let passage = { text: old, savedAt: 1 };
    chrome.storage.local.get = vi.fn(async () => ({
      captureLayout: 1,
      [`captures:${date}`]: [{ ...capture, source: 'manual', timestamp: 1, passage }],
    })) as any;
    let finishReplay!: (reply: unknown) => void;
    const response = new Promise(resolve => { finishReplay = resolve; });
    const native = vi.fn(() => response);
    chrome.runtime.sendNativeMessage = native as any;

    const opening = loadDailyReplay(date);
    await vi.waitFor(() => expect(native).toHaveBeenCalledOnce());
    passage = { text: edited, savedAt: 2 };
    finishReplay({
      replay: { format: 'second-brain-replay', version: 1, date, captures: [capture], lesson: companionLesson },
      passage: { url: capture.url, text: old, savedAt: 1 }, video: true, videoOnDemand: true, phoneVideo: true,
    });

    const replay = await opening;
    expect(replay.passages).toEqual([{ url: capture.url, ...passage, pendingSync: true }]);
    expect(replay.bundle?.focusUrl).toBe(capture.url);
    expect(replay.bundle?.lesson).toBeUndefined();
    expect(replay.video).toBeUndefined();
    expect(replay.lessonAwaitingPassageSync).toBe(capture.url);
  });

  it('updates the browser passage only after an explicit choice is confirmed', async () => {
    const browserPassage = { url: capture.url, text: 'Browser copy', savedAt: 2, pendingSync: true };
    const desktopPassage = { url: capture.url, text: 'Desktop copy', savedAt: 3 };
    const key = `captures:${date}`;
    const state = { [key]: [{ ...capture, source: 'manual', timestamp: 1, passage: { text: 'Browser copy', savedAt: 2 } }] };
    chrome.storage.local.get = vi.fn(async () => structuredClone(state)) as any;
    chrome.storage.local.set = vi.fn(async update => Object.assign(state, structuredClone(update))) as any;
    const native = vi.fn().mockResolvedValueOnce({ error: 'The desktop passage changed.' })
      .mockResolvedValueOnce({ passage: { ...desktopPassage, savedAt: 4 } });
    chrome.runtime.sendNativeMessage = native as any;
    await expect(chooseSourcePassage(date, browserPassage, desktopPassage, 'desktop')).rejects.toThrow('desktop passage changed');
    expect(state[key][0].passage.text).toBe('Browser copy');
    await expect(chooseSourcePassage(date, browserPassage, desktopPassage, 'desktop'))
      .resolves.toEqual({ ...desktopPassage, savedAt: 4 });
    expect(state[key][0]).toMatchObject({ acknowledged: true, passage: { text: 'Desktop copy', savedAt: 4 } });
    expect(native.mock.calls[1][1]).toMatchObject({ action: 'resolveSourcePassage', choice: 'desktop' });
    await expect(chooseSourcePassage(date, browserPassage, desktopPassage, 'browser')).rejects.toThrow('browser passage changed');
    expect(native).toHaveBeenCalledTimes(2);
  });
  it('loads only the requested source lesson and rejects a reply for a different source', async () => {
    const evidence = { start: 8, end: 20 };
    const native = vi.fn(async (_host: string, _request: object) => ({ canPrepare: true, lesson,
      evidence, passage: { url: capture.url, text: 'Compare two readings at the same height.', savedAt: 1 } }));
    chrome.runtime.sendNativeMessage = native as any;
    expect(await loadSourceReview(date, capture.url, true)).toMatchObject({ lesson, evidence, canPrepare: true });
    expect(native.mock.calls[0][1]).toEqual({ action: 'getSourceReview', date, sourceUrl: capture.url, prepare: true });
    await expect(loadSourceReview(date, 'https://example.org/other', false)).rejects.toThrow('another source');
    evidence.end = 100;
    expect(await loadSourceReview(date, capture.url, false)).toMatchObject({ lesson, evidence: undefined });
  });

});
