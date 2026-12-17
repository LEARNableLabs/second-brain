import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  createBrowserBackup, exportBrowserCaptures, getDayRemoval, getReflection, getStoredDay, listReflectionDates,
  pendingDayRemovals, pruneAcknowledgedDates, readPlaybackPosition, readRecallDraft, recordDayRemoval, restoreBrowserBackup,
  writePlaybackPosition, writeRecallDraft, writeReflection,
} from '../components/capture-store';
import { prepareReflectionEditor } from '../entrypoints/replay/reflection-editor';

const day = '2026-11-18';
const earlier = '2026-11-17';
const draft = { text: 'I will measure the air at the same height next time.', prompt: 'How would you compare the air?' };
let state: Record<string, unknown>;

beforeEach(() => {
  state = { captureLayout: 1 };
  chrome.storage.local.get = vi.fn(async (keys?: string | string[]) => {
    const requested = typeof keys === 'string' ? [keys] : keys ?? Object.keys(state);
    return Object.fromEntries(requested.map(key => [key, state[key]]));
  }) as any;
  chrome.storage.local.set = vi.fn(async data => { Object.assign(state, data); }) as any;
  chrome.storage.local.remove = vi.fn(async (key: string) => { delete state[key]; }) as any;
});

it('keeps reflections available after the capture retention window and out of capture exports', async () => {
  state['captures:' + day] = [{ url: 'https://example.org/temperature', title: 'Temperatures', domain: 'example.org',
    timestamp: 1, source: 'manual', acknowledged: true }];
  const saved = await writeReflection(day, draft);
  expect(saved).toMatchObject(draft);
  await writeReflection(earlier, { ...draft, text: 'Earlier thought' });
  await pruneAcknowledgedDates([day], '2026-12-01');
  expect(await listReflectionDates()).toEqual([day, earlier]);
  expect(await getReflection(day)).toEqual(saved);
  expect(await exportBrowserCaptures()).toMatchObject({ captures: {} });
  expect(JSON.stringify(await exportBrowserCaptures())).not.toContain(draft.text);
});

it('blocks a stale editor and rejects blank entries', async () => {
  const original = await writeReflection(day, draft);
  expect(original?.revision).toBeDefined();
  await expect(writeReflection(day, { ...draft, text: '  ' }, original?.revision)).rejects.toThrow();
  const changed = await writeReflection(day, { ...draft, text: 'New reasoning' }, original?.revision);
  await expect(writeReflection(day, draft, original?.revision)).rejects.toThrow('changed elsewhere');
  expect(await getReflection(day)).toEqual(changed);
});

it('exports older reflection questions with valid Unicode and retains whole emoji', async () => {
  const prefix = 'a'.repeat(3999);
  state['reflection:' + day] = { ...draft, prompt: `${prefix}\ud83c` };
  state['reflection:' + earlier] = { ...draft, prompt: `${prefix.slice(1)}🌳` };
  const archive = await createBrowserBackup();
  expect(archive.reflections[day]).toEqual({ ...draft, prompt: `${prefix}�` });
  expect(archive.reflections[earlier]).toEqual(state['reflection:' + earlier]);
  expect(JSON.stringify(archive)).not.toContain('\\ud83c');
});

it('isolates recall drafts by source and question and discards them when the date is removed', async () => {
  const context = { date: day, url: 'https://example.org/temperature', prompt: draft.prompt };
  const anotherQuestion = { ...context, prompt: 'What would you measure first?' };
  const anotherSource = { ...context, url: 'https://example.org/other' };
  await Promise.all([
    writeRecallDraft(context, draft.text), writeRecallDraft(anotherQuestion, 'Compare in shade.'),
    writeRecallDraft(anotherSource, 'Take a second reading.'),
  ]);
  expect(await readRecallDraft(context)).toBe(draft.text);
  expect(await readRecallDraft(anotherQuestion)).toBe('Compare in shade.');
  expect(await readRecallDraft({ ...context, date: earlier })).toBe('');
  expect(JSON.stringify(await createBrowserBackup())).not.toContain(draft.text);

  await writeRecallDraft(context, '');
  expect(await readRecallDraft(context)).toBe('');
  expect(await readRecallDraft(anotherSource)).toBe('Take a second reading.');
  await Promise.all([recordDayRemoval(day), writeRecallDraft(context, 'A stale edit')]);
  expect(await readRecallDraft(anotherSource)).toBe('');
  expect(state['recallDraft:' + day]).toBeNull();
});

it('keeps video progress for that movie and date and clears it on completion or removal', async () => {
  const original = '1'.repeat(64);
  const another = '2'.repeat(64);
  await Promise.all([
    writePlaybackPosition(day, original, 184), writePlaybackPosition(day, another, 48),
    writePlaybackPosition(earlier, original, 24),
  ]);
  expect(await readPlaybackPosition(day, original)).toBe(184);
  expect(await readPlaybackPosition(day, another)).toBe(48);
  expect(await readPlaybackPosition(earlier, original)).toBe(24);
  expect(await readPlaybackPosition(earlier, another)).toBeUndefined();
  expect(JSON.stringify(await createBrowserBackup())).not.toContain(original);

  await writePlaybackPosition(day, original, undefined);
  expect(await readPlaybackPosition(day, original)).toBeUndefined();
  expect(await readPlaybackPosition(day, another)).toBe(48);
  await Promise.all([recordDayRemoval(day), writePlaybackPosition(day, another, 49)]);
  expect(await readPlaybackPosition(day, another)).toBeUndefined();
  expect(state['playback:' + day]).toBeNull();

  await restoreBrowserBackup({ format: 'second-brain-browser-backup', version: 1,
    captures: {}, exportedAt: 0, reflections: {}, removedDates: [earlier] });
  expect(await readPlaybackPosition(earlier, original)).toBeUndefined();
  expect(state['playback:' + earlier]).toBeNull();
});

it('merges a recall answer into an unsaved reflection draft and writes only when the reader saves', async () => {
  const saved = await writeReflection(day, draft);
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8').split('<body>')[1].split('</body>')[0];
  try {
    const editor = prepareReflectionEditor(() => {});
    const question = 'Which surface reading would you take next?';
    editor.show(day, draft.prompt, saved);
    const context = document.querySelector<HTMLElement>('#reflection-context')!;
    expect(context.hidden).toBe(false);
    expect(context.textContent).toBe(`Original question: ${draft.prompt}`);
    editor.show(day, question, saved);
    const field = document.querySelector<HTMLTextAreaElement>('#reflection-text')!;
    field.value = 'An unsaved edit';
    expect(editor.addRecallResponse('A reading in shade.')).toBe('');
    expect(editor.addRecallResponse('A reading in shade.')).toBe('');
    expect(field.value).toBe(`An unsaved edit\n\n${question}\n\nA reading in shade.`);
    expect(editor.addRecallResponse('x'.repeat(4000))).toContain('4,000 characters');
    expect(field.value).toBe(`An unsaved edit\n\n${question}\n\nA reading in shade.`);
    expect(await getReflection(day)).toEqual(saved);
    document.querySelector('#reflection-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(async () => expect(await getReflection(day)).toMatchObject({ prompt: draft.prompt, text: field.value }));
  } finally {
    document.body.replaceChildren();
  }
});

it('saves a reflection without cutting an emoji in half at the question limit', async () => {
  const prefix = 'a'.repeat(3999);
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8').split('<body>')[1].split('</body>')[0];
  try {
    const editor = prepareReflectionEditor(() => {});
    editor.show(day, `${prefix}🌳`);
    document.querySelector<HTMLTextAreaElement>('#reflection-text')!.value = draft.text;
    document.querySelector('#reflection-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(async () => expect(await getReflection(day)).toMatchObject({ text: draft.text, prompt: prefix }));
  } finally {
    document.body.replaceChildren();
  }
});

it('preserves each new takeaway question and skips an earlier question-and-answer pair', async () => {
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8').split('<body>')[1].split('</body>')[0];
  try {
    const editor = prepareReflectionEditor(() => {});
    const first = 'What did you learn from the shade map?';
    const next = 'What did you learn from the route guide?';
    const another = 'What did you learn from the sensor guide?';
    editor.show(day, first);
    expect(editor.addRecallResponse('Compare shaded and open routes.')).toBe('');
    editor.updateContext(next);
    expect(editor.addRecallResponse('Use one scale for both routes.')).toBe('');
    editor.updateContext(another);
    expect(editor.addRecallResponse('Use one scale for both routes.')).toBe('');
    editor.updateContext(next);
    expect(editor.addRecallResponse('Use one scale for both routes.')).toBe('');
    expect(document.querySelector('#reflection-context')?.textContent).toBe(`Reflection question: ${first}`);
    expect(await getReflection(day)).toBeUndefined();
    document.querySelector('#reflection-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(async () => expect(await getReflection(day)).toMatchObject({
      prompt: first,
      text: `Compare shaded and open routes.\n\n${next}\n\nUse one scale for both routes.\n\n${another}\n\nUse one scale for both routes.`,
    }));
  } finally {
    document.body.replaceChildren();
  }
});

it('keeps an unlabeled restored note when adding a sourced answer', async () => {
  const saved = await writeReflection(day, { text: 'An observation from my phone.', prompt: '' });
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8').split('<body>')[1].split('</body>')[0];
  try {
    const editor = prepareReflectionEditor(() => {});
    editor.show(day, draft.prompt, saved);
    expect(editor.addRecallResponse(draft.text)).toBe('');
    document.querySelector('#reflection-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(async () => expect(await getReflection(day)).toMatchObject({
      prompt: '', text: `An observation from my phone.\n\n${draft.prompt}\n\n${draft.text}`,
    }));
  } finally {
    document.body.replaceChildren();
  }
});

it('finds a saved reflection by its original question and note even after the captures are pruned', async () => {
  const capture = { url: 'https://example.org/cafe', title: 'Field notes', domain: 'example.org',
    timestamp: 1, source: 'manual', acknowledged: true };
  state['captures:' + earlier] = [capture];
  await writeReflection(earlier, { prompt: 'Where was the café terrace?', text: 'Compare the evening shade.' });
  await writeReflection(day, { prompt: 'When does the gallery close?', text: 'Check its weekend hours.' });
  await pruneAcknowledgedDates([earlier], '2026-12-01');
  expect(await getStoredDay(earlier)).toEqual([]);
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8').split('<body>')[1].split('</body>')[0];
  try {
    const open = vi.fn();
    const editor = prepareReflectionEditor(open);
    await editor.refreshDates();
    const search = document.querySelector<HTMLInputElement>('#reflection-search')!;
    search.value = 'CAFE shade';
    search.dispatchEvent(new Event('input'));
    const links = document.querySelectorAll<HTMLAnchorElement>('#reflection-dates a');
    expect(Array.from(links, link => link.textContent)).toEqual([earlier]);
    expect(document.querySelector('#reflection-dates small')?.textContent).toBe('Where was the café terrace?');
    links[0].click();
    expect(open).toHaveBeenCalledWith(earlier, links[0]);
    await recordDayRemoval(earlier);
    await editor.refreshDates();
    expect(document.querySelectorAll('#reflection-dates a')).toHaveLength(0);
    expect(document.querySelector('#reflection-search-status')?.textContent).toBe('No matching reflections.');
  } finally {
    document.body.replaceChildren();
  }
});

it('supports reflection-only removal and clears reflections when their day is removed', async () => {
  const earlierNote = await writeReflection(earlier, draft);
  await writeReflection(earlier, null, earlierNote?.revision);
  const saved = await writeReflection(day, draft);
  await recordDayRemoval(day);
  expect(state['reflection:' + day]).toBeNull();
  expect(await listReflectionDates()).toEqual([]);
  await expect(writeReflection(day, draft, saved?.revision)).rejects.toThrow('day was removed');
});

it('restores a browser library with original questions and excludes dates removed after an older backup', async () => {
  const capture = { url: 'https://example.org/temperature', title: 'Temperatures', domain: 'example.org',
    timestamp: 1, source: 'manual', acknowledged: true };
  state['captures:' + earlier] = [capture];
  await writeReflection(earlier, { ...draft, text: 'Discarded notes' });
  const older = await createBrowserBackup();
  await recordDayRemoval(earlier, 'removed');
  state['captures:' + day] = [capture];
  const original = await writeReflection(day, draft);
  const archive = await createBrowserBackup();
  expect(archive.reflections[day]).toEqual(draft);
  expect(JSON.stringify(archive)).not.toContain(original!.revision);

  state = { captureLayout: 1 };
  expect(await restoreBrowserBackup(archive)).toEqual({ captures: 1, reflections: 1, excludedDates: 0, archivedDates: 1 });
  expect(await getStoredDay(day)).toEqual([{ ...capture, acknowledged: undefined }]);
  const restored = await getReflection(day);
  expect(restored).toMatchObject(draft);
  expect(restored?.revision).not.toBe(original?.revision);
  expect(await getDayRemoval(earlier)).toBe('archived');
  expect(await pendingDayRemovals()).toEqual([]);
  expect(await restoreBrowserBackup(older)).toMatchObject({ captures: 0, reflections: 0, excludedDates: 1 });
  expect(await getStoredDay(earlier)).toEqual([]);
  expect(await getReflection(earlier)).toBeUndefined();
  await writeReflection(day, { ...draft, text: 'My latest reflection' }, restored?.revision);
  expect(await restoreBrowserBackup(archive)).toMatchObject({ captures: 0, reflections: 0 });
  expect((await getReflection(day))?.text).toBe('My latest reflection');
});

it('exports an inclusive range containing captures, reflections, and removal records', async () => {
  const outside = '2026-11-19';
  const removed = '2026-11-16';
  const removedBeforeRange = '2026-11-15';
  const capture = { url: 'https://example.org/shade', title: 'Shade', domain: 'example.org', timestamp: 1, source: 'manual' };
  for (const date of [earlier, day, outside]) {
    state['captures:' + date] = [capture];
    await writeReflection(date, draft);
  }
  await recordDayRemoval(removed, 'removed');
  await recordDayRemoval(removedBeforeRange, 'removed');
  const range = await createBrowserBackup({ start: removed, end: day });
  expect(range.captures).toEqual({ [earlier]: [capture], [day]: [capture] });
  expect(range.reflections).toEqual({ [earlier]: draft, [day]: draft });
  expect(range.removedDates).toEqual([removed]);
  expect((await createBrowserBackup()).removedDates).toEqual([removedBeforeRange, removed]);
  await expect(createBrowserBackup({ start: day, end: earlier })).rejects.toThrow('start date');
  await expect(createBrowserBackup({ start: '2026-02-30', end: earlier })).rejects.toThrow('start date');
  state = { captureLayout: 1 };
  expect(await restoreBrowserBackup(range)).toMatchObject({ captures: 2, reflections: 2, archivedDates: 1 });
  expect(await getReflection(outside)).toBeUndefined();
  expect(await getDayRemoval(removed)).toBe('archived');
});

it('accepts capture-only backups, preserves existing data, and rejects an invalid backup atomically', async () => {
  const capture = { url: 'https://example.org/path', title: 'A page', domain: 'example.org', timestamp: 1, source: 'manual' };
  const legacy = { captures: { [day]: [capture] }, exportedAt: 1 };
  expect(await restoreBrowserBackup(legacy)).toMatchObject({ captures: 1 });
  await expect(restoreBrowserBackup({ ...legacy, captures: { ...legacy.captures, [earlier]: [{}] } })).rejects.toThrow();
  expect(await getStoredDay(earlier)).toEqual([]);
  const archive = await createBrowserBackup();
  expect(await restoreBrowserBackup({ ...archive, captures: {}, removedDates: [day] }))
    .toMatchObject({ archivedDates: 0, excludedDates: 1 });
  expect(await getDayRemoval(day)).toBeUndefined();
  expect(await getStoredDay(day)).toEqual([capture]);
});

it('restores a phone library and preserves transferred removals and edited reflections', async () => {
  await recordDayRemoval(earlier, 'removed');
  const archivedOnPhone = '2026-11-16';
  const capture = { url: 'https://example.org/weather', title: 'Weather', domain: 'example.org',
    timestamp: 1, source: 'manual', passage: { text: 'Compare readings at the same height.', savedAt: 2 } };
  const conversation = { url: 'claude-code://conversation/compare%20measurements', title: 'Compare measurements',
    domain: 'conversation', timestamp: 2, source: 'manual' };
  const phone = { format: 'second-brain-library-backup', version: 1, exportedAt: 1, removedDates: [archivedOnPhone],
    captures: { [day]: [capture, conversation], [earlier]: [capture] }, reflections: { [day]: draft, [earlier]: draft } };

  expect(await restoreBrowserBackup(phone)).toEqual({ captures: 2, reflections: 1, excludedDates: 1, archivedDates: 1 });
  expect(await getStoredDay(day)).toEqual([capture, conversation]);
  expect(await getStoredDay(earlier)).toEqual([]);
  expect(await getReflection(earlier)).toBeUndefined();
  expect(await getDayRemoval(archivedOnPhone)).toBe('archived');
  const older = { ...phone, removedDates: [], captures: { [archivedOnPhone]: [capture] }, reflections: { [archivedOnPhone]: draft } };
  expect(await restoreBrowserBackup(older)).toMatchObject({ captures: 0, reflections: 0, excludedDates: 1 });
  const restored = await getReflection(day);
  expect(restored).toMatchObject(draft);
  await writeReflection(day, { ...draft, text: 'My browser edit' }, restored?.revision);
  expect(await restoreBrowserBackup(phone)).toMatchObject({ captures: 0, reflections: 0 });
  const reexported = await createBrowserBackup();
  expect(reexported.captures[day]).toEqual([capture, conversation]);
  expect(reexported.reflections[day]).toEqual({ ...draft, text: 'My browser edit' });
  expect(reexported.removedDates).toEqual([archivedOnPhone, earlier]);
});
