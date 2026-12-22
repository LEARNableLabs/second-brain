import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const markup = readFileSync('entrypoints/home/index.html', 'utf8').split('<body>')[1].split('</body>')[0];

type StorageListener = (changes: Record<string, unknown>, area: string) => void;

let state: Record<string, any>;
let storageListeners: StorageListener[];

function storageGet(keys?: string | string[] | Record<string, unknown> | null) {
  if (!keys) return structuredClone(state);
  if (typeof keys === 'string') return { [keys]: structuredClone(state[keys]) };
  if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, structuredClone(state[key])]));
  return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, key in state ? structuredClone(state[key]) : fallback]));
}

beforeEach(() => {
  vi.resetModules();
  state = { captureLayout: 1 };
  storageListeners = [];
  document.body.innerHTML = markup;
  window.history.replaceState(null, '', '/home.html');
  chrome.storage.local.get = vi.fn(async (keys?: any) => storageGet(keys)) as any;
  chrome.storage.local.set = vi.fn(async (values: Record<string, unknown>) => {
    Object.assign(state, structuredClone(values));
  }) as any;
  Object.defineProperty(chrome.storage, 'onChanged', {
    value: {
      addListener: vi.fn((listener: StorageListener) => { storageListeners.push(listener); }),
      removeListener: vi.fn((listener: StorageListener) => {
        storageListeners = storageListeners.filter(item => item !== listener);
      }),
    },
    configurable: true,
  });
  chrome.runtime.sendNativeMessage = vi.fn(async () => { throw new Error('no companion'); }) as any;
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('speechSynthesis', { getVoices: () => [], speak: vi.fn(), cancel: vi.fn() });
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
});

afterEach(() => {
  document.querySelector<HTMLDialogElement>('.short-dialog')?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('home dashboard', () => {
  it('hides automatically saved pages when switching to a note-only day', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    state['captures:2026-12-20'] = [
      { url: 'https://auto.example/read', title: 'Auto page', domain: 'auto.example', timestamp: 1, dwellSeconds: 30, source: 'live' },
    ];
    state['reflection:2026-12-19'] = {
      prompt: 'Anything worth keeping?',
      text: 'Remember the note-only day.',
      revision: '11111111-1111-4111-8111-111111111111',
    };

    await import('../entrypoints/home/main');
    await vi.waitFor(() => expect(document.getElementById('visited-section')!.hidden).toBe(false));
    expect(document.querySelectorAll('#visited .card')).toHaveLength(1);

    const picker = document.querySelector<HTMLInputElement>('#days input[type="date"]')!;
    picker.value = '2026-12-19';
    picker.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(document.getElementById('takeaway')!.hidden).toBe(false));
    expect(document.getElementById('takeaway-text')!.textContent).toBe('Remember the note-only day.');
    expect(document.getElementById('visited-section')!.hidden).toBe(true);
    expect(document.getElementById('saved-section')!.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('#day .hero')!.hidden).toBe(true);
  });

  it('reconciles a page saved during ?sample=1 startup once the sample closes and refreshes active search', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    window.history.replaceState(null, '', '/home.html?sample=1');

    let releaseFirstRead!: () => void;
    let firstReadBlocked = true;
    const baseGet = chrome.storage.local.get as unknown as (keys?: any) => Promise<Record<string, any>>;
    chrome.storage.local.get = vi.fn(async (keys?: any) => {
      if (firstReadBlocked && keys === undefined) {
        firstReadBlocked = false;
        await new Promise<void>(resolve => { releaseFirstRead = resolve; });
      }
      return baseGet(keys);
    }) as any;

    const loaded = import('../entrypoints/home/main');
    await vi.waitFor(() => expect(releaseFirstRead).toBeTypeOf('function'));

    // A page is saved while the dashboard is still loading.
    state['captures:2026-12-20'] = [
      { url: 'https://saved.example/guide', title: 'Fresh guide', domain: 'saved.example', timestamp: 10, dwellSeconds: 0, source: 'manual' },
    ];
    for (const listener of storageListeners) listener({ 'captures:2026-12-20': { newValue: state['captures:2026-12-20'] } }, 'local');
    releaseFirstRead();
    await loaded;

    await vi.waitFor(() => expect(document.querySelector<HTMLDialogElement>('.short-dialog')?.open).toBe(true));

    // Closing the sample reconciles the queued save and shows the card.
    document.querySelector<HTMLDialogElement>('.short-dialog')!.close();
    await vi.waitFor(() => expect(document.querySelectorAll('#saved .card')).toHaveLength(1));
    expect(document.querySelector('#saved .card h3')!.textContent).toBe('Fresh guide');

    // If a search is active while a short plays, closing the short refreshes the visible search results too.
    const search = document.getElementById('search') as HTMLInputElement;
    search.value = 'guide';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.querySelectorAll('#result-list .card')).toHaveLength(1));

    document.querySelector<HTMLButtonElement>('#result-list .card button')!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLDialogElement>('.short-dialog')?.open).toBe(true));

    state['captures:2026-12-20'] = [
      ...state['captures:2026-12-20'],
      { url: 'https://saved.example/guide-2', title: 'Second guide', domain: 'saved.example', timestamp: 20, dwellSeconds: 0, source: 'manual' },
    ];
    for (const listener of storageListeners) listener({ 'captures:2026-12-20': { newValue: state['captures:2026-12-20'] } }, 'local');

    document.querySelector<HTMLDialogElement>('.short-dialog')!.close();
    await vi.waitFor(() => expect(document.querySelectorAll('#result-list .card')).toHaveLength(2));
  });

  it('rerenders the day view when search is cleared after a date change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    state['captures:2026-12-20'] = [
      { url: 'https://saved.example/day1', title: 'Day one note', domain: 'saved.example', timestamp: 1, dwellSeconds: 0, source: 'manual' },
    ];

    await import('../entrypoints/home/main');
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('#days input[type="date"]')?.max).toBe('2026-12-20'));
    expect(document.getElementById('day-heading')!.textContent).toBe('Today');

    // Activate search before the date rolls over.
    const search = document.getElementById('search') as HTMLInputElement;
    search.value = 'note';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.getElementById('results')!.hidden).toBe(false));

    // Roll over to the next day and return to the tab while search is still active.
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(document.querySelector('#result-list .site')?.textContent).toContain('Yesterday'));

    // Clearing search must rerender the day view so the date picker and heading are no longer stale.
    search.value = '';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('#days input[type="date"]')?.max).toBe('2026-12-21'));
    await vi.waitFor(() => expect(document.getElementById('day-heading')!.textContent).toBe('Yesterday'));
  });
});
