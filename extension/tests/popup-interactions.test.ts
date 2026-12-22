import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { initPopup, parseSkippedDomains } from '../entrypoints/popup/main';
import { getToday } from '../components/storage';
import { PASSAGE_SYNC_CONFLICT } from '../components/native-sync';

const markup = fs.readFileSync('entrypoints/popup/index.html', 'utf8');
let state: Record<string, any>;
beforeEach(() => {
  document.body.innerHTML = markup.split('<body>')[1].split('</body>')[0];
  state = { captures: {}, blocklist: ['blocked.com'], syncError: 'Host unavailable' };
  chrome.storage.local.get = vi.fn(async () => structuredClone(state)) as any;
  chrome.storage.local.set = vi.fn(async (value) => { Object.assign(state, structuredClone(value)); }) as any;
  chrome.tabs.query = vi.fn(async () => [{ url: 'https://example.com/page', title: 'Example' }]) as any;
  chrome.runtime.sendMessage = vi.fn(async () => ({ success: true })) as any;
  chrome.permissions = { contains: vi.fn(async () => true) } as any;
});

describe('popup interactions', () => {
  it('edits the real skipped-site storage and supports an empty list', async () => {
    await initPopup();
    document.getElementById('editLink')!.click();
    const input = document.getElementById('skippedDomains') as HTMLTextAreaElement;
    await vi.waitFor(() => expect(input.value).toBe('blocked.com'));
    input.value = '';
    document.getElementById('skipEditor')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(state.blocklist).toEqual([]));
    await vi.waitFor(() => expect(document.getElementById('skipEditor')!.hidden).toBe(true));
  });
  it('offers to review the saved day and keeps the sample available after the first save', async () => {
    await initPopup();
    document.getElementById('saveButton')!.click();
    await vi.waitFor(() => expect(document.getElementById('todayCount')!.textContent).toBe('1'));
    expect(state[`captures:${getToday()}`][0].source).toBe('manual');
    expect(document.getElementById('emptyState')!.classList.contains('visible')).toBe(false);
    const replayButton = document.getElementById('replayButton')!;
    expect(replayButton.textContent).toBe('Backup and settings');
    expect(document.getElementById('sampleReplayButton')!.closest('#emptyState')).toBeNull();
    replayButton.click();
    await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: `chrome-extension://mock-id/replay.html?date=${getToday()}`,
    }));
  });
  it('does not report a missing companion to people who never connected one', async () => {
    await initPopup();
    expect(document.getElementById('syncStatus')!.textContent).toBe('Your pages are saved in this browser.');
    expect(document.getElementById('syncButton')!.hidden).toBe(true);
  });
  it('retries sync from the popup and shows the result', async () => {
    state.lastExportTimestamp = 1;
    await initPopup();
    expect(document.getElementById('syncStatus')!.textContent).toContain('unavailable');
    document.getElementById('syncButton')!.click();
    await vi.waitFor(() => expect(document.getElementById('syncStatus')!.textContent).toBe('Synced just now'));
  });
  it('reports when the browser keeps a passage after the companion responds', async () => {
    state.syncError = PASSAGE_SYNC_CONFLICT;
    chrome.runtime.sendMessage = vi.fn(async () => ({ success: false })) as any;
    await initPopup();
    expect(document.getElementById('syncStatus')!.textContent).toBe(PASSAGE_SYNC_CONFLICT);
    document.getElementById('syncButton')!.click();
    await vi.waitFor(() => expect(document.getElementById('syncStatus')!.textContent).toBe(PASSAGE_SYNC_CONFLICT));
  });
  it('defaults to manual capture for existing profiles and persists explicit changes', async () => {
    state.isPaused = false;
    await initPopup();
    const toggle = document.getElementById('pauseToggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    toggle.click();
    await vi.waitFor(() => expect(state.automaticCapture).toBe(true));
    await vi.waitFor(() => expect(toggle.disabled).toBe(false));
    toggle.click();
    await vi.waitFor(() => expect(state.automaticCapture).toBe(false));
  });
  it('opens a regular tab for the first automatic-capture permission request', async () => {
    chrome.permissions = { contains: vi.fn(async () => false) } as any;
    await initPopup();
    const toggle = document.querySelector<HTMLInputElement>('#pauseToggle')!;
    toggle.click();
    await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/capture-setup.html',
    }));
    expect(toggle.checked).toBe(false);
    expect(state.automaticCapture).toBeUndefined();
  });
  it('normalizes domains and rejects full URLs', () => {
    expect(parseSkippedDomains('Example.COM\nexample.com')).toEqual(['example.com']);
    expect(() => parseSkippedDomains('https://example.com/path')).toThrow();
  });
});
