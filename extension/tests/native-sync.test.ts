import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PASSAGE_SYNC_CONFLICT, PASSAGE_SYNC_UNSUPPORTED, syncCaptures } from '../components/native-sync';
import { handleGetCaptures } from '../entrypoints/background';
import { getDayRemoval, getStoredDays, hasNewPendingCaptures, recordDayRemoval, storeCapture } from '../components/capture-store';

let state: Record<string, any>;
const send = vi.fn();
const date = '2026-01-01';
const key = `captures:${date}`;
const entry = { url: 'https://example.com', title: 'Example', domain: 'example.com', timestamp: 1, source: 'live' };
const excerpt = { ...entry, url: `${entry.url}/example`, source: 'manual', passage: { text: 'Compare measurements', savedAt: 4 } };

beforeEach(() => {
  state = { captures: { [date]: [entry] } };
  chrome.storage.local.get = vi.fn(async () => structuredClone(state)) as any;
  chrome.storage.local.set = vi.fn(async (values) => { Object.assign(state, structuredClone(values)); }) as any;
  chrome.storage.local.remove = vi.fn(async (key) => { delete state[key]; }) as any;
  chrome.runtime.sendNativeMessage = send;
  send.mockReset();
});

describe('native sync', () => {
  it('migrates old captures and prunes them only after confirmation', async () => {
    send.mockResolvedValue({ success: true, received: 1 });
    expect(await syncCaptures()).toBe(true);
    expect(send).toHaveBeenCalledWith('com.second_brain.export_host', expect.objectContaining({
      action: 'syncCaptures', captures: { [date]: [entry] },
    }));
    expect(state.captures).toEqual({});
    expect(state[key]).toBeUndefined();
    expect(state.lastExportTimestamp).toBeGreaterThan(0);
    expect(state.syncError).toBe('');
  });

  it('retains captures during backoff and supports an explicit retry', async () => {
    send.mockRejectedValueOnce(new Error('Host unavailable'));
    expect(await syncCaptures()).toBe(false);
    expect(state[key]).toEqual([entry]);
    expect(state.lastExportTimestamp).toBeUndefined();
    expect(state.syncError).toContain('Host unavailable');
    expect(await syncCaptures()).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValue({ success: true, received: 1 });
    expect(await syncCaptures(true)).toBe(true);
    expect(state.syncError).toBe('');
    expect(state.syncRetryAt).toBe(0);
  });

  it('commits a full first batch even if the second batch is interrupted', async () => {
    const entries = Array.from({ length: 101 }, (_, i) => ({ ...entry, url: `https://example.com/${i}` }));
    state.captures[date] = entries;
    send.mockResolvedValueOnce({ success: true, received: 100 }).mockRejectedValueOnce(new Error('Interrupted'));
    expect(await syncCaptures()).toBe(false);
    expect(state[key].filter((capture: { acknowledged?: boolean }) => capture.acknowledged)).toHaveLength(100);
    send.mockResolvedValue({ success: true, received: 1 });
    await syncCaptures(true);
    expect(send).toHaveBeenNthCalledWith(3, 'com.second_brain.export_host', expect.objectContaining({
      action: 'syncCaptures', captures: { [date]: [entries[100]] },
    }));
    expect(state[key]).toBeUndefined();
  });

  it('does not acknowledge a partial batch', async () => {
    send.mockResolvedValue({ success: true, received: 0 });
    expect(await syncCaptures()).toBe(false);
    expect(state.lastExportTimestamp).toBeUndefined();
    expect(state[key]).toEqual([entry]);
  });

  it('keeps a manual upgrade pending when the live version was in flight', async () => {
    send.mockImplementationOnce(async () => {
      state[key][0].source = 'manual';
      return { success: true, received: 1 };
    });
    await syncCaptures();
    expect(state[key]).toEqual([{ ...entry, source: 'manual' }]);
    send.mockResolvedValue({ success: true, received: 1 });
    await syncCaptures(true);
    expect(send).toHaveBeenLastCalledWith('com.second_brain.export_host', expect.objectContaining({
      captures: { [date]: [{ ...entry, source: 'manual' }] },
    }));
  });

  it('keeps a conflicting passage after pruning and confirms captures from both dates', async () => {
    const otherDate = '2026-01-02';
    state.captures = { [date]: [entry, excerpt], [otherDate]: [entry] };
    send.mockResolvedValueOnce({ success: true, received: 2, passagesSupported: true, passageConflicts: [1] })
      .mockResolvedValueOnce({ success: true, received: 1 });
    expect(await syncCaptures()).toBe(false);
    expect(state.syncError).toBe(PASSAGE_SYNC_CONFLICT);
    expect(state.syncRetryAt).toBe(0);
    expect(state[key]).toEqual([excerpt]);
    expect(state[`captures:${otherDate}`]).toBeUndefined();

    send.mockResolvedValueOnce({ success: true, received: 1, passagesSupported: true, passageConflicts: [] });
    expect(await syncCaptures(true)).toBe(true);
    expect(state.syncError).toBe('');
    expect(state[key]).toBeUndefined();
  });

  it('keeps passages queued when an older companion cannot confirm the exact text', async () => {
    state.captures[date] = [entry, excerpt];
    send.mockResolvedValueOnce({ success: true, received: 2, passagesSupported: true });
    expect(await syncCaptures()).toBe(false);
    expect(state.syncError).toBe(PASSAGE_SYNC_UNSUPPORTED);
    expect(state[key]).toEqual([excerpt]);
  });

  it('includes unsent legacy data in a snapshot without acknowledging it', async () => {
    const result = await handleGetCaptures();
    expect(result.captures).toEqual({ [date]: [entry] });
    expect(state.lastExportTimestamp).toBeUndefined();
    expect(state[key]).toEqual([entry]);
  });

  it('preserves legacy captures if the migration write fails', async () => {
    vi.mocked(chrome.storage.local.set).mockRejectedValueOnce(new Error('Disk full'));
    await expect(getStoredDays()).rejects.toThrow('Disk full');
    expect(state.captures).toEqual({ [date]: [entry] });
    expect(state.captureLayout).toBeUndefined();
    await expect(getStoredDays()).resolves.toEqual({ [date]: [entry] });
  });

  it('ignores receipt-only storage changes and detects manual upgrades', () => {
    expect(hasNewPendingCaptures({ [key]: { oldValue: [entry], newValue: [{ ...entry, acknowledged: true }] } })).toBe(false);
    expect(hasNewPendingCaptures({ [key]: { oldValue: [entry], newValue: [{ ...entry, source: 'manual' }] } })).toBe(true);
  });

  it('clears the browser copy offline and retries desktop removal before sending captures', async () => {
    await recordDayRemoval(date);
    expect(state[key]).toEqual([]);
    send.mockRejectedValueOnce(new Error('Host unavailable'));
    expect(await syncCaptures(true)).toBe(false);
    expect(await getDayRemoval(date)).toBe('pending');
    send.mockResolvedValueOnce({ removed: true });
    expect(await syncCaptures(true)).toBe(true);
    expect(await getDayRemoval(date)).toBe('removed');
    expect(send).toHaveBeenNthCalledWith(2, 'com.second_brain.export_host', { action: 'removeDay', date });
    expect((await handleGetCaptures()).captures).toEqual({});
  });

  it('skips a new manual capture for a removed date', async () => {
    const timestamp = new Date(`${date}T12:00:00`).getTime();
    await recordDayRemoval(date);
    expect(await storeCapture({ ...entry, source: 'manual', timestamp })).toBe(false);
    expect(state[key]).toEqual([]);
  });
});
