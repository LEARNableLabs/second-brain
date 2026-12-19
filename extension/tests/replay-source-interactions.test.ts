import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

it('lets a reader open a separate lesson from a saved passage on the suggested source and return to the daily lesson', async () => {
  const date = '2026-11-18';
  const sourceUrl = 'https://example.org/shade';
  const cachedUrl = 'https://example.org/routes';
  const summary = {
    topic: 'Why shade matters', sourceUrl, why: 'You explored places to walk.',
    idea: 'Compare two routes.', exercise: 'Pick a route.', question: 'What changes your route?', answer: 'Look for shade.',
  };
  const lesson = {
    ...summary, topic: 'Compare readings at the same height', question: 'How should the sensors be placed?',
  };
  const passage = { url: sourceUrl, text: 'Place both sensors at the same height.', savedAt: 1 };
  const evidence = { start: 19, end: passage.text.length };
  const cachedLesson = { ...summary, sourceUrl: cachedUrl, topic: 'Compare route lengths using one scale' };
  const bundle = {
    format: 'second-brain-replay', version: 1, date, lesson: summary,
    captures: [{ url: sourceUrl, title: 'Shade notes', domain: 'example.org', source: 'manual' },
      { url: cachedUrl, title: 'Route guide', domain: 'example.org', source: 'live' }],
  };
  let generated = false;
  let preparation: Promise<void> | undefined;
  const native = vi.fn(async (_host: string, message: { action: string; sourceUrl?: string; prepare?: boolean }) => {
    if (message.action === 'getDailyVideoSettings') {
      return { enabled: false, automationActive: false, platform: 'linux' };
    }
    if (message.action === 'getReplay') {
      return { replay: bundle, passage, video: true, videoOnDemand: true, sourceLessons: true };
    }
    if (message.sourceUrl === cachedUrl) return { canPrepare: true, lesson: cachedLesson };
    expect(message).toMatchObject({ action: 'getSourceReview', sourceUrl });
    if (message.prepare) {
      await preparation;
      generated = true;
    }
    return { canPrepare: true, passage, ...(generated ? { lesson, evidence } : {}) };
  });
  chrome.runtime.sendNativeMessage = native as any;
  chrome.storage.local.get = vi.fn(async () => ({ captureLayout: 1 })) as any;
  Object.defineProperty(chrome.storage, 'onChanged', { value: { addListener: vi.fn() } });
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8')
    .split('<body>')[1].split('</body>')[0];
  window.history.replaceState(null, '', `?date=${date}`);

  await import('../entrypoints/replay/main');
  const prepare = document.querySelector<HTMLButtonElement>('#prepare-source-lesson')!;
  const back = document.querySelector<HTMLButtonElement>('#back-to-suggested-lesson')!;
  const topic = document.getElementById('topic')!;
  await vi.waitFor(() => expect(prepare.hidden).toBe(false));
  expect(topic.textContent).toBe(summary.topic);
  expect(prepare.textContent).toBe('Prepare a deep dive');
  expect(back.hidden).toBe(true);
  expect(generated).toBe(false);

  let finishPreparation!: () => void;
  preparation = new Promise(resolve => { finishPreparation = resolve; });
  prepare.focus();
  prepare.click();
  expect(prepare.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(prepare);
  prepare.click();
  finishPreparation();
  await vi.waitFor(() => expect(topic.textContent).toBe(lesson.topic));
  expect(document.querySelector('#passage-text mark')?.textContent).toBe(passage.text.slice(evidence.start));
  expect(document.getElementById('watch-video')?.textContent).toBe('Make video for this source');
  expect(document.activeElement).toBe(topic);
  expect(back.hidden).toBe(false);

  back.click();
  await vi.waitFor(() => {
    expect(prepare.hidden).toBe(false);
    expect(prepare.textContent).toBe('Open saved-passage lesson');
  });
  expect(topic.textContent).toBe(summary.topic);
  expect(document.querySelector('#passage-text mark')).toBeNull();
  expect(document.getElementById('watch-video')?.textContent).toBe('Watch replay video');
  expect(native.mock.calls.filter(([, message]) => message.prepare)).toHaveLength(1);

  preparation = new Promise(resolve => { finishPreparation = resolve; });
  prepare.focus();
  prepare.click();
  const reflection = document.querySelector<HTMLTextAreaElement>('#reflection-text')!;
  reflection.focus();
  finishPreparation();
  await vi.waitFor(() => expect(topic.textContent).toBe(lesson.topic));
  expect(document.activeElement).toBe(reflection);

  const picker = document.querySelector<HTMLSelectElement>('#focus-source')!;
  picker.value = cachedUrl;
  picker.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(topic.textContent).toBe(cachedLesson.topic));
  expect(document.getElementById('mode')?.textContent).toBe('Deep dive');
  expect(document.getElementById('saved-passage')?.hidden).toBe(true);
  expect(document.getElementById('watch-video')?.textContent).toBe('Make video for this source');
});
