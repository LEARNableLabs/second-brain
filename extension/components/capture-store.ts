import browser from 'webextension-polyfill';
import { z } from 'zod';
import { AUTOMATIC_CAPTURE_PERMISSIONS, CaptureEntrySchema, DwellTimestampsSchema, type CaptureEntry } from './types';
import { withCaptureLock } from './capture-lock';
import { DESCRIPTION_LIMIT } from './page-description';

const prefix = 'captures:';
const removalPrefix = 'removedDay:';
const reflectionPrefix = 'reflection:';
const recallDraftPrefix = 'recallDraft:';
const playbackPrefix = 'playback:';
const layoutKey = 'captureLayout';
// The description stays in this browser. CaptureEntrySchema leaves it out of sync and exports.
const StoredCaptureSchema = CaptureEntrySchema.extend({
  acknowledged: z.boolean().optional(), description: z.string().max(DESCRIPTION_LIMIT).optional().catch(undefined),
});
const DaySchema = z.array(StoredCaptureSchema);
const LegacySchema = z.record(z.string(), z.array(CaptureEntrySchema));
export type StoredCapture = z.infer<typeof StoredCaptureSchema>;
export type DayRemoval = 'pending' | 'removed' | 'archived';
export const REFLECTION_LIMIT = 4000;
const replaceLoneSurrogates = (text: string) => text.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
const ReflectionDraftSchema = z.object({
  text: z.string().trim().min(1).max(REFLECTION_LIMIT).transform(replaceLoneSurrogates),
  prompt: z.string().max(REFLECTION_LIMIT).transform(replaceLoneSurrogates),
});
const ReflectionSchema = ReflectionDraftSchema.extend({ revision: z.uuid() });
const RecallDraftsSchema = z.array(z.object({ url: z.url(), prompt: z.string(), text: z.string().max(REFLECTION_LIMIT) }));
const PlaybackKeySchema = z.string().regex(/^[0-9a-f]{64}$/u);
const PlaybackPositionsSchema = z.record(PlaybackKeySchema, z.number().min(5));
type RecallDraftContext = { date: string; url: string; prompt: string };
export type ReplayReflection = z.infer<typeof ReflectionSchema>;

const DatedCapturesSchema = z.record(z.iso.date(), z.array(CaptureEntrySchema));
const CaptureBackupSchema = z.object({
  captures: DatedCapturesSchema,
  exportedAt: z.number().int().nonnegative(),
});
const BrowserBackupSchema = CaptureBackupSchema.extend({
  format: z.enum(['second-brain-browser-backup', 'second-brain-library-backup']),
  version: z.literal(1),
  reflections: z.record(z.iso.date(), ReflectionDraftSchema),
  removedDates: z.array(z.iso.date()),
});

export function captureDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function migrateLegacy() {
  const state = await browser.storage.local.get([layoutKey, 'captures']);
  if (state[layoutKey] === 1) return;
  if (state[layoutKey] !== undefined) throw new Error('Unsupported browser capture storage');
  const days = LegacySchema.parse(state.captures ?? {});
  const update: Record<string, unknown> = { [layoutKey]: 1, captures: {} };
  for (const [date, entries] of Object.entries(days)) update[prefix + date] = entries;
  // Replace the legacy value and commit the new buckets in the same write.
  await browser.storage.local.set(update);
}

async function readDay(date: string): Promise<StoredCapture[]> {
  const key = prefix + date;
  const data = await browser.storage.local.get(key);
  return DaySchema.parse(data[key] ?? []);
}

export function getStoredDay(date: string): Promise<StoredCapture[]> {
  return withCaptureLock(async () => {
    await migrateLegacy();
    return readDay(date);
  });
}

export function getStoredDays(): Promise<Record<string, StoredCapture[]>> {
  return withCaptureLock(async () => {
    await migrateLegacy();
    const state = await browser.storage.local.get();
    const days = Object.entries(state).filter(([key]) => key.startsWith(prefix));
    return Object.fromEntries(days.map(([key, value]) => [key.slice(prefix.length), DaySchema.parse(value)]));
  });
}

export async function exportBrowserCaptures(): Promise<{
  captures: Record<string, CaptureEntry[]>;
  exportedAt: number;
}> {
  const days = await getStoredDays();
  const captures = Object.fromEntries(
    Object.entries(days).filter(([, entries]) => entries.length > 0).map(([date, entries]) => [
      date, entries.map(entry => CaptureEntrySchema.parse(entry)),
    ]),
  );
  return { captures, exportedAt: Date.now() };
}

export async function createBrowserBackup(range?: { start: string; end: string }): Promise<z.infer<typeof BrowserBackupSchema>> {
  if (range) {
    const date = z.iso.date();
    if (!date.safeParse(range.start).success || !date.safeParse(range.end).success || range.start > range.end) {
      throw new RangeError('Choose a start date on or before the end date.');
    }
  }
  return withCaptureLock(async () => {
    await migrateLegacy();
    const keys = range && (await storageKeys()).filter(key => {
      const separator = key.indexOf(':');
      const kind = key.slice(0, separator + 1);
      const date = key.slice(separator + 1);
      return (kind === prefix || kind === reflectionPrefix || kind === removalPrefix)
        && date >= range.start && date <= range.end;
    });
    const state = await browser.storage.local.get(keys);
    const captures: Record<string, CaptureEntry[]> = {};
    const reflections: Record<string, z.infer<typeof ReflectionDraftSchema>> = {};
    const removedDates: string[] = [];
    for (const [key, value] of Object.entries(state)) {
      const separator = key.indexOf(':');
      if (separator < 0) continue;
      const kind = key.slice(0, separator + 1);
      const date = key.slice(separator + 1);
      if (kind === removalPrefix && isRemoval(value)) removedDates.push(date);
      else if (kind === prefix && !isRemoval(state[removalPrefix + date])) {
        const entries = DaySchema.parse(value);
        if (entries.length) captures[date] = entries.map(entry => CaptureEntrySchema.parse(entry));
      } else if (kind === reflectionPrefix && value != null) {
        if (!isRemoval(state[removalPrefix + date])) reflections[date] = ReflectionDraftSchema.parse(value);
      }
    }
    return BrowserBackupSchema.parse({ format: 'second-brain-browser-backup', version: 1, exportedAt: Date.now(),
      captures, reflections, removedDates: removedDates.sort() });
  });
}

export async function restoreBrowserBackup(data: unknown) {
  const candidate = data && typeof data === 'object' && !('format' in data)
    ? { ...data, format: 'second-brain-browser-backup', version: 1, reflections: {}, removedDates: [] }
    : data;
  const parsed = BrowserBackupSchema.safeParse(candidate);
  if (!parsed.success) throw new Error('Choose a valid Second Brain backup.');
  const { captures, reflections, removedDates } = parsed.data;
  const archivedDates = new Set(removedDates);
  const dates = new Set([...Object.keys(captures), ...Object.keys(reflections), ...archivedDates]);
  return withCaptureLock(async () => {
    await migrateLegacy();
    const state = await browser.storage.local.get([...dates].flatMap(date => [prefix + date, reflectionPrefix + date, removalPrefix + date]));
    const update: Record<string, unknown> = {};
    const result = { captures: 0, reflections: 0, excludedDates: 0, archivedDates: 0 };
    for (const date of dates) {
      if (isRemoval(state[removalPrefix + date])) {
        if (captures[date]?.length || Object.hasOwn(reflections, date)) result.excludedDates++;
        continue;
      }
      const current = DaySchema.parse(state[prefix + date] ?? []);
      if (archivedDates.has(date)) {
        if (current.length === 0 && state[reflectionPrefix + date] == null) {
          update[removalPrefix + date] = 'archived';
          update[recallDraftPrefix + date] = null;
          update[playbackPrefix + date] = null;
          result.archivedDates++;
        } else {
          result.excludedDates++;
        }
        continue;
      }
      const merged = new Map(current.map(entry => [entry.url, entry]));
      const changed = new Set<string>();
      for (const entry of captures[date] ?? []) {
        const previous = merged.get(entry.url);
        if (!previous) {
          const { passage, ...capture } = entry;
          merged.set(entry.url, entry.source === 'manual' && passage ? entry : capture);
          changed.add(entry.url);
        } else if (entry.source === 'manual') {
          const newerPassage = entry.passage && entry.passage.savedAt > (previous.passage?.savedAt ?? -1);
          if (previous.source !== 'manual' || newerPassage) {
            previous.source = 'manual';
            if (newerPassage) previous.passage = entry.passage;
            delete previous.acknowledged;
            changed.add(entry.url);
          }
        }
      }
      if (changed.size) update[prefix + date] = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp);
      result.captures += changed.size;
      const reflection = reflections[date];
      if (reflection && state[reflectionPrefix + date] == null) {
        update[reflectionPrefix + date] = { ...reflection, revision: crypto.randomUUID() };
        result.reflections++;
      }
    }
    if (Object.keys(update).length) await browser.storage.local.set(update);
    return result;
  });
}

export function getCaptureDates(): Promise<string[]> {
  return withCaptureLock(async () => {
    await migrateLegacy();
    const keys = await storageKeys();
    return keys.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)).sort();
  });
}

export async function readPlaybackPosition(date: string, video: string): Promise<number | undefined> {
  const key = playbackPrefix + z.iso.date().parse(date);
  const values = await browser.storage.local.get([key, removalPrefix + date]);
  if (isRemoval(values[removalPrefix + date])) return;
  return PlaybackPositionsSchema.parse(values[key] ?? {})[PlaybackKeySchema.parse(video)];
}

export function writePlaybackPosition(date: string, video: string, seconds: number | undefined): Promise<void> {
  return withCaptureLock(async () => {
    const key = playbackPrefix + z.iso.date().parse(date);
    const values = await browser.storage.local.get([key, removalPrefix + date]);
    if (isRemoval(values[removalPrefix + date])) return;
    const positions = PlaybackPositionsSchema.parse(values[key] ?? {});
    const digest = PlaybackKeySchema.parse(video);
    if (seconds === undefined) delete positions[digest];
    else positions[digest] = seconds;
    if (Object.keys(positions).length) await browser.storage.local.set({ [key]: PlaybackPositionsSchema.parse(positions) });
    else await browser.storage.local.remove(key);
  });
}

async function storageKeys(): Promise<string[]> {
  return typeof chrome.storage.local.getKeys === 'function'
    ? chrome.storage.local.getKeys()
    : Object.keys(await browser.storage.local.get());
}

export async function getReflection(date: string): Promise<ReplayReflection | undefined> {
  const key = reflectionPrefix + z.iso.date().parse(date);
  const values = await browser.storage.local.get([key, removalPrefix + date]);
  if (values[removalPrefix + date] || values[key] == null) return;
  return ReflectionSchema.parse(values[key]);
}

export function readRecallDraft({ date, url, prompt }: RecallDraftContext): Promise<string> {
  return withCaptureLock(async () => {
    const key = recallDraftPrefix + z.iso.date().parse(date);
    const values = await browser.storage.local.get([key, removalPrefix + date]);
    if (isRemoval(values[removalPrefix + date])) return '';
    const drafts = RecallDraftsSchema.parse(values[key] ?? []);
    return drafts.find(draft => draft.url === url && draft.prompt === prompt)?.text ?? '';
  });
}

export function writeRecallDraft({ date, url, prompt }: RecallDraftContext, text: string): Promise<void> {
  return withCaptureLock(async () => {
    const key = recallDraftPrefix + z.iso.date().parse(date);
    const values = await browser.storage.local.get([key, removalPrefix + date]);
    if (isRemoval(values[removalPrefix + date])) return;
    const drafts = RecallDraftsSchema.parse(values[key] ?? []);
    const remaining = drafts.filter(draft => draft.url !== url || draft.prompt !== prompt);
    if (text.trim()) remaining.push({ url, prompt, text });
    if (!remaining.length) await browser.storage.local.remove(key);
    else await browser.storage.local.set({ [key]: RecallDraftsSchema.parse(remaining) });
  });
}

export type ReflectionHistoryEntry = Pick<ReplayReflection, 'prompt' | 'text'> & { date: string };

export async function listReflections(): Promise<ReflectionHistoryEntry[]> {
  const keys = await storageKeys();
  const dates = keys.filter(key => key.startsWith(reflectionPrefix)).map(key => key.slice(reflectionPrefix.length));
  if (!dates.length) return [];
  const values = await browser.storage.local.get(dates.flatMap(date => [reflectionPrefix + date, removalPrefix + date]));
  const reflections: ReflectionHistoryEntry[] = [];
  for (const date of dates.sort().reverse()) {
    if (!z.iso.date().safeParse(date).success || values[removalPrefix + date]) continue;
    const entry = ReflectionSchema.safeParse(values[reflectionPrefix + date]);
    if (entry.success) reflections.push({ date, prompt: entry.data.prompt, text: entry.data.text });
  }
  return reflections;
}

export async function listReflectionDates(): Promise<string[]> {
  return (await listReflections()).map(({ date }) => date);
}

export function writeReflection(
  date: string, reflection: { text: string; prompt: string } | null, expectedRevision?: string,
): Promise<ReplayReflection | undefined> {
  return withCaptureLock(async () => {
    const key = reflectionPrefix + z.iso.date().parse(date);
    if (await getDayRemoval(date)) throw new Error('This day was removed.');
    const current = await getReflection(date);
    if (current?.revision !== expectedRevision) throw new Error('The reflection changed elsewhere. Reopen the day to see it.');
    if (reflection === null) {
      await browser.storage.local.remove(key);
      return;
    }
    const updated = ReflectionSchema.parse({
      ...reflection, text: reflection.text.trim(), revision: crypto.randomUUID(),
    });
    await browser.storage.local.set({ [key]: updated });
    return updated;
  });
}

/** Add to what the reader already wrote for this day, keeping the question each answer belongs to. */
export async function addTakeaway(date: string, prompt: string, text: string): Promise<void> {
  const current = await getReflection(date);
  const added = text.trim();
  if (!current) {
    await writeReflection(date, { prompt, text: added });
    return;
  }
  const combined = current.prompt === prompt ? `${current.text}\n\n${added}` : `${current.text}\n\n${prompt}\n${added}`;
  if (combined.length > REFLECTION_LIMIT) throw new RangeError('This day’s reflection is full. Edit it in Daily Replay.');
  await writeReflection(date, { prompt: current.prompt, text: combined }, current.revision);
}

export function hasReflectionChange(changes: Record<string, unknown>): boolean {
  return Object.keys(changes).some(key => key.startsWith(reflectionPrefix));
}

export async function getDayRemoval(date: string): Promise<DayRemoval | undefined> {
  const key = removalPrefix + date;
  const value = (await browser.storage.local.get(key))[key];
  if (isRemoval(value)) return value;
}

function isRemoval(value: unknown): value is DayRemoval {
  return value === 'pending' || value === 'removed' || value === 'archived';
}

export function pendingDayRemovals(): Promise<string[]> {
  return withCaptureLock(async () => {
    const keys = (await storageKeys()).filter(key => key.startsWith(removalPrefix));
    if (!keys.length) return [];
    const state = await browser.storage.local.get(keys);
    return keys.filter(key => state[key] === 'pending').map(key => key.slice(removalPrefix.length));
  });
}

export function recordDayRemoval(date: string, state: Exclude<DayRemoval, 'archived'> = 'pending'): Promise<void> {
  return withCaptureLock(async () => {
    z.iso.date().parse(date);
    await migrateLegacy();
    const current = await getDayRemoval(date);
    if (current === 'removed' || current === state) return;
    const { dwellTimestamps } = await browser.storage.local.get('dwellTimestamps');
    const remaining = Object.fromEntries(Object.entries(DwellTimestampsSchema.parse(dwellTimestamps)).filter(([, { startTime }]) => {
      return captureDate(new Date(startTime)) !== date;
    }));
    await browser.storage.local.set({
      [removalPrefix + date]: state,
      [prefix + date]: [],
      [reflectionPrefix + date]: null,
      [recallDraftPrefix + date]: null,
      [playbackPrefix + date]: null,
      dwellTimestamps: remaining,
    });
  });
}

export function changedDayRemoval(changes: Record<string, unknown>, date: string): boolean {
  return Object.hasOwn(changes, removalPrefix + date);
}

export function hasDayRemovalChange(
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  state?: DayRemoval,
): boolean {
  return Object.entries(changes).some(([key, { oldValue, newValue }]) =>
    key.startsWith(removalPrefix) && oldValue !== newValue
    && isRemoval(newValue) && (state === undefined || newValue === state));
}

export function storeCapture(entry: CaptureEntry, description?: string): Promise<boolean> {
  return withCaptureLock(async () => {
    await migrateLegacy();
    if (entry.source === 'live') {
      const { automaticCapture } = await browser.storage.local.get('automaticCapture');
      if (automaticCapture !== true) return false;
    }
    const date = captureDate(new Date(entry.timestamp));
    if (await getDayRemoval(date)) return false;
    const captures = await readDay(date);
    const existing = captures.find(capture => capture.url === entry.url);
    if (existing) {
      if (entry.source !== 'manual') return false;
      if (existing.source !== 'manual') {
        existing.source = 'manual';
        delete existing.acknowledged;
      }
      if (entry.passage && entry.passage.text !== existing.passage?.text) {
        const savedAt = Math.max(entry.passage.savedAt, (existing.passage?.savedAt ?? -1) + 1);
        existing.passage = { text: entry.passage.text, savedAt };
        delete existing.acknowledged;
      }
      if (description) existing.description = description;
    } else {
      captures.push({ ...CaptureEntrySchema.parse(entry), ...(description ? { description } : {}) });
    }

    // Chrome can revoke a permission before its onRemoved listener updates the saved setting.
    if (entry.source === 'live' && !await browser.permissions.contains(AUTOMATIC_CAPTURE_PERMISSIONS)) return false;
    await browser.storage.local.set({
      [prefix + date]: captures,
      lastCaptureTimestamp: entry.source === 'manual' ? Date.now() : entry.timestamp,
    });
    return true;
  });
}

const PAGE_REMOVALS_KEY = 'pageRemovals';
const PageRemovalsSchema = z.record(z.string(), z.string());

/**
 * Remove one page from this browser, with its recall drafts. Returns an undo that resolves true only when it
 * put the page back: not after the day was removed, the page came back another way, or a newer removal took over.
 */
export function removeCapture(date: string, url: string): Promise<(() => Promise<boolean>) | undefined> {
  return withCaptureLock(async () => {
    const captures = await readDay(date);
    const removed = captures.find(capture => capture.url === url);
    if (!removed) return;
    const draftKey = recallDraftPrefix + date;
    const drafts = RecallDraftsSchema.catch([]).parse((await browser.storage.local.get(draftKey))[draftKey] ?? []);
    const removedDrafts = drafts.filter(draft => draft.url === url);
    // Each removal gets a token, so an older Undo cannot bring back a page that was saved and removed again since.
    const slot = `${date} ${url}`;
    const token = crypto.randomUUID();
    const removals = PageRemovalsSchema.catch({}).parse((await browser.storage.local.get(PAGE_REMOVALS_KEY))[PAGE_REMOVALS_KEY] ?? {});
    await browser.storage.local.set({
      [prefix + date]: captures.filter(capture => capture.url !== url),
      ...(drafts.length ? { [draftKey]: drafts.filter(draft => draft.url !== url) } : {}),
      [PAGE_REMOVALS_KEY]: { ...removals, [slot]: token },
    });
    return () => withCaptureLock(async () => {
      const owners = PageRemovalsSchema.catch({}).parse((await browser.storage.local.get(PAGE_REMOVALS_KEY))[PAGE_REMOVALS_KEY] ?? {});
      if (owners[slot] !== token || await getDayRemoval(date)) return false;
      const current = await readDay(date);
      const { [slot]: _done, ...rest } = owners;
      if (current.some(capture => capture.url === url)) {
        await browser.storage.local.set({ [PAGE_REMOVALS_KEY]: rest });
        return false;
      }
      // Bring the answers back too, without overwriting any written since the removal.
      const now = RecallDraftsSchema.catch([]).parse((await browser.storage.local.get(draftKey))[draftKey] ?? []);
      const kept = removedDrafts.filter(old => !now.some(draft => draft.url === old.url && draft.prompt === old.prompt));
      await browser.storage.local.set({
        [prefix + date]: [...current, removed].sort((a, b) => a.timestamp - b.timestamp),
        ...(kept.length ? { [draftKey]: [...now, ...kept] } : {}),
        [PAGE_REMOVALS_KEY]: rest,
      });
      return true;
    });
  });
}

function sameCapture(current: CaptureEntry, sent: CaptureEntry): boolean {
  return current.url === sent.url && current.timestamp === sent.timestamp
    && current.source === sent.source && current.title === sent.title && current.domain === sent.domain
    && current.passage?.savedAt === sent.passage?.savedAt && current.passage?.text === sent.passage?.text;
}

type SavedPassage = NonNullable<CaptureEntry['passage']>;

export function confirmPassageChoice(date: string, url: string, expected: SavedPassage,
  confirm: () => Promise<SavedPassage>): Promise<SavedPassage> {
  return withCaptureLock(async () => {
    if (await getDayRemoval(date)) throw new Error('This day was removed.');
    const captures = await readDay(date);
    const current = captures.find(capture => capture.url === url);
    if (!current?.passage || current.passage.savedAt !== expected.savedAt || current.passage.text !== expected.text) {
      throw new Error('The browser passage changed. Reopen the day to compare the latest versions.');
    }
    const passage = await confirm();
    current.passage = { text: passage.text, savedAt: passage.savedAt };
    current.acknowledged = true;
    await browser.storage.local.set({ [prefix + date]: captures });
    return current.passage;
  });
}

export function acknowledgeCaptures(date: string, sent: CaptureEntry[]): Promise<void> {
  return withCaptureLock(async () => {
    const byUrl = new Map(sent.map(capture => [capture.url, capture]));
    const current = await readDay(date);
    let changed = false;
    for (const capture of current) {
      const original = byUrl.get(capture.url);
      if (!capture.acknowledged && original && sameCapture(capture, original)) {
        capture.acknowledged = true;
        changed = true;
      }
    }
    if (changed) await browser.storage.local.set({ [prefix + date]: current });
  });
}

export function pruneAcknowledgedDates(dates: string[], before: string): Promise<void> {
  return withCaptureLock(async () => {
    for (const date of dates) {
      if (date >= before) continue;
      const current = await readDay(date);
      const pending = current.filter(capture => !capture.acknowledged);
      if (pending.length === current.length) continue;
      if (pending.length) await browser.storage.local.set({ [prefix + date]: pending });
      else await browser.storage.local.remove(prefix + date);
    }
  });
}

export function hasNewPendingCaptures(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>): boolean {
  return Object.entries(changes).some(([key, change]) => {
    if (!key.startsWith(prefix) || !Array.isArray(change.newValue)) return false;
    const previous = new Map<string, StoredCapture>(
      (Array.isArray(change.oldValue) ? change.oldValue as StoredCapture[] : [])
        .filter(capture => !capture.acknowledged).map(capture => [capture.url, capture]),
    );
    return (change.newValue as StoredCapture[]).some(capture => {
      const prior = previous.get(capture.url);
      return !capture.acknowledged && (!prior || !sameCapture(capture, prior));
    });
  });
}
