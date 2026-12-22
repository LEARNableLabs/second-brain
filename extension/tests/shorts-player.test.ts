import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildPageShort } from '../components/shorts';
import { playShort } from '../components/shorts-player';

const short = buildPageShort({ url: 'https://a.example/', title: 'A title', domain: 'a.example', source: 'manual' },
  { description: 'What the page says.' }, '2026-12-20');
const spoken: any[] = [];
const voices = [{ localService: false, lang: 'en-US', default: true, name: 'cloud' }, { localService: true, lang: 'en-GB', name: 'local' }];
let now = 0;
let frames: FrameRequestCallback[] = [];
const advance = (seconds: number) => {
  for (let step = 0; step < seconds * 10; step++) { now += 100; const due = frames; frames = []; due.forEach(run => run(now)); }
};

beforeEach(() => {
  spoken.length = 0; frames = []; now = 0;
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} });
  vi.stubGlobal('speechSynthesis', { getVoices: () => voices, speak: (item: any) => spoken.push(item), cancel: vi.fn() });
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
});
afterEach(() => { document.querySelector<HTMLDialogElement>('dialog')?.close(); vi.unstubAllGlobals(); });

it('narrates only with a voice on this computer and waits for it to finish', () => {
  const dialog = playShort(short);
  expect(spoken[0].voice.name).toBe('local');
  advance(short.scenes[0].seconds + 1);
  expect(dialog.querySelector('h2')!.getAttribute('aria-label')).toBe('A title');
  spoken[0].onend();
  advance(0.2);
  expect(dialog.querySelector('h2')!.getAttribute('aria-label')).toContain('What do you remember');
});

it('moves on when a voice stops responding', () => {
  const dialog = playShort(short);
  advance(short.scenes[0].seconds * 2 + 5);
  expect(dialog.querySelector('h2')!.getAttribute('aria-label')).toContain('What do you remember');
});

it('plays silently when only network voices exist', () => {
  voices[1].localService = false;
  const dialog = playShort(short);
  voices[1].localService = true;
  expect(spoken).toHaveLength(0);
  expect(dialog.querySelector<HTMLButtonElement>('.short-sound')!.hidden).toBe(true);
});

it('saves a takeaway on the last scene and stops there', async () => {
  const save = vi.fn(async () => {});
  const dialog = playShort(short, [], { save });
  for (let step = 0; step < short.scenes.length; step++) dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  dialog.querySelector('textarea')!.value = 'Mine';
  dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(dialog.querySelector('form button')!.textContent).toBe('✓ Saved to your dashboard'));
  expect(save).toHaveBeenCalledWith('Mine');
});

it('saves a note once, even when the scene is rebuilt while saving, and keeps it open on failure', async () => {
  let finish!: () => void;
  const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const dialog = playShort(short, [], { save });
  const key = (name: string) => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: name }));
  for (let step = 0; step < short.scenes.length; step++) key('ArrowRight');
  dialog.querySelector('textarea')!.value = 'Once';
  dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(dialog.querySelector('textarea')!.readOnly).toBe(true);
  key('ArrowLeft'); key('ArrowRight');
  Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Done')!.click();
  finish();
  await vi.waitFor(() => expect(dialog.open).toBe(false));
  expect(save).toHaveBeenCalledTimes(1);

  const failing = playShort(short, [], { save: async () => { throw new Error('no'); } });
  for (let step = 0; step < short.scenes.length; step++) failing.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  const field = failing.querySelector('textarea')!;
  field.value = 'Keep me';
  field.dispatchEvent(new Event('input'));
  Array.from(failing.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Done')!.click();
  await vi.waitFor(() => expect(failing.textContent).toContain('Could not save'));
  expect(failing.open).toBe(true);
  expect(failing.querySelector('textarea')!.value).toBe('Keep me');
});

it('reveals the answer on request and keeps focus after saving', async () => {
  const dialog = playShort(short, [], { save: async () => {} });
  const key = () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  while (!dialog.querySelector('.short-reveal')) key();
  dialog.querySelector<HTMLButtonElement>('.short-reveal')!.click();
  expect(dialog.textContent).toContain('What the page says');
  while (!dialog.querySelector('form')) key();
  dialog.querySelector('textarea')!.value = 'Mine';
  const button = dialog.querySelector<HTMLButtonElement>('form button')!;
  button.focus();
  button.click();
  await vi.waitFor(() => expect(button.textContent).toBe('✓ Saved to your dashboard'));
  expect(document.activeElement).toBe(button);
});

it('does not restart from the last scene on a stray click and keeps an unsaved draft', () => {
  const dialog = playShort(short, [], { save: async () => {} });
  const key = (name: string) => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: name }));
  while (!dialog.querySelector('.short-end')) key('ArrowRight');
  expect(document.activeElement).toBe(dialog.querySelector('textarea'));
  const field = dialog.querySelector('textarea')!;
  field.value = 'Half a thought';
  field.dispatchEvent(new Event('input'));
  advance(60);
  dialog.querySelector<HTMLElement>('.short-title')!.click();
  expect(dialog.querySelector('textarea')!.value).toBe('Half a thought');
  key('ArrowLeft');
  key('ArrowRight');
  expect(dialog.querySelector('textarea')!.value).toBe('Half a thought');
});

it('shows the reader’s guess next to the answer and waits while they type', () => {
  const dialog = playShort(short);
  const key = () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  while (!dialog.querySelector('.short-guess')) key();
  const field = dialog.querySelector<HTMLTextAreaElement>('.short-guess textarea')!;
  expect(document.activeElement).toBe(field);
  advance(60);
  expect(dialog.querySelector('.short-guess')).not.toBeNull();
  field.value = 'Something about pages';
  field.dispatchEvent(new Event('input'));
  dialog.querySelector('.short-guess')!.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(dialog.querySelector('.short-your-guess')!.textContent).toContain('Your guess: Something about pages');
  expect(dialog.textContent).toContain('What the page says');
});

it('waits at the guess with the cursor in the box', () => {
  const dialog = playShort(short);
  advance(short.scenes[0].seconds * 2 + 5);
  expect(document.activeElement).toBe(dialog.querySelector('.short-guess textarea'));
  advance(60);
  expect(dialog.querySelector('.short-guess')).not.toBeNull();
  // Landing in the box does not silence the question, and the answer is read out too.
  expect(dialog.querySelector('.short-pause')!.getAttribute('aria-label')).toBe('Pause');
  const before = spoken.length;
  dialog.querySelector('.short-guess')!.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(spoken.length).toBeGreaterThan(before);
});
