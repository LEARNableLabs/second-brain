import { beforeEach, expect, it, vi } from 'vitest';
import { describePage, readPageDescription } from '../components/page-description';
import { exportBrowserCaptures, getStoredDay } from '../components/capture-store';
import { getToday, saveManualCapture } from '../components/storage';

const values: Record<string, unknown> = {};
const executeScript = vi.fn();

beforeEach(() => {
  for (const key of Object.keys(values)) delete values[key];
  executeScript.mockReset();
  (globalThis as any).chrome.scripting = { executeScript };
  (globalThis as any).chrome.storage.local = {
    get: async (keys?: string | string[]) => keys === undefined ? { ...values }
      : Object.fromEntries([keys].flat().filter(key => key in values).map(key => [key, values[key]])),
    set: async (items: object) => { Object.assign(values, items); },
    remove: async (key: string) => { delete values[key]; },
  };
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

it('reads the page’s own summary, then falls back to its first real paragraph', () => {
  document.body.innerHTML = `<p>Menu</p><article><p>${'Cold dough keeps its shape when scored. '.repeat(3)}</p></article>`;
  expect(describePage(400).text).toContain('Cold dough');
  document.head.innerHTML = '<meta name="description" content="How to score a loaf so that it opens evenly in the oven.">';
  expect(describePage(400).text).toBe('How to score a loaf so that it opens evenly in the oven.');
  expect(describePage(20).text.length).toBeLessThanOrEqual(20);
});

it('ignores a description when the tab moved on or Chrome refuses', async () => {
  executeScript.mockResolvedValueOnce([{ result: { url: 'https://example.org/other', text: 'Wrong page' } }]);
  expect(await readPageDescription(4, 'https://example.org/')).toBeUndefined();
  executeScript.mockRejectedValueOnce(new Error('Cannot access this page'));
  expect(await readPageDescription(4, 'https://example.org/')).toBeUndefined();
  expect(await readPageDescription(undefined, 'https://example.org/')).toBeUndefined();
});

it('keeps the description in this browser and out of sync and exports', async () => {
  await saveManualCapture('https://example.org/', 'Scoring', 'example.org', undefined, Date.now(), 'A private description');
  expect((await getStoredDay(getToday()))[0].description).toBe('A private description');
  expect(JSON.stringify(await exportBrowserCaptures())).not.toContain('private description');
});

it('adds takeaways to a day without losing the earlier answer or its question', async () => {
  const { addTakeaway, getReflection } = await import('../components/capture-store');
  await addTakeaway('2026-12-20', 'First question?', ' One ');
  await addTakeaway('2026-12-20', 'First question?', 'Two');
  await addTakeaway('2026-12-20', 'Second question?', 'Three');
  expect(await getReflection('2026-12-20')).toMatchObject({ prompt: 'First question?', text: 'One\n\nTwo\n\nSecond question?\nThree' });
  await expect(addTakeaway('2026-12-20', 'Q', 'x'.repeat(4000))).rejects.toThrow('full');
});

it('removes one page and puts it back on undo', async () => {
  const { removeCapture } = await import('../components/capture-store');
  await saveManualCapture('https://example.org/a', 'A', 'example.org');
  await saveManualCapture('https://example.org/b', 'B', 'example.org');
  const undo = await removeCapture(getToday(), 'https://example.org/a');
  expect((await getStoredDay(getToday())).map(({ title }) => title)).toEqual(['B']);
  expect(await undo!()).toBe(true);
  expect((await getStoredDay(getToday())).map(({ title }) => title).sort()).toEqual(['A', 'B']);
  expect(await removeCapture(getToday(), 'https://example.org/missing')).toBeUndefined();
  // An older Undo must not undo a newer removal of the same page.
  const stale = await removeCapture(getToday(), 'https://example.org/a');
  await saveManualCapture('https://example.org/a', 'A', 'example.org');
  const fresh = await removeCapture(getToday(), 'https://example.org/a');
  expect(await stale!()).toBe(false);
  expect((await getStoredDay(getToday())).map(({ title }) => title)).toEqual(['B']);
  expect(await fresh!()).toBe(true);
});

it('shows a badge for a page due for a second look until it is played', async () => {
  const { showComebackBadge, markComebackSeen, dueComeback } = await import('../components/comeback');
  const { captureDate } = await import('../components/capture-store');
  const day = new Date(); day.setDate(day.getDate() - 3);
  const date = captureDate(day);
  await (globalThis as any).chrome.storage.local.set({ captureLayout: 1, [`captures:${date}`]: [{ url: 'https://a.example/', title: 'A', domain: 'a.example', timestamp: day.getTime(), source: 'manual' }] });
  const setBadgeText = vi.fn(async () => {});
  Object.assign((globalThis as any).chrome, { action: { setBadgeText, setBadgeBackgroundColor: vi.fn(async () => {}), setTitle: vi.fn(async () => {}) } });
  await showComebackBadge();
  expect(setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  expect((await dueComeback())?.date).toBe(date);
  await markComebackSeen('https://a.example/');
  await showComebackBadge();
  expect(setBadgeText).toHaveBeenLastCalledWith({ text: '' });
});
