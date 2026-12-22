import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

vi.mock('../components/replay-video', async importOriginal => ({
  ...await importOriginal<typeof import('../components/replay-video')>(),
  loadReplayVideo: vi.fn(),
}));

it.each([true, false])('cancels stale video when the companion replaces the displayed passage (quoted lesson: %s)', async quoted => {
  vi.resetModules();
  const { loadReplayVideo } = await import('../components/replay-video');
  const date = '2026-12-13';
  const sourceUrl = 'https://example.org/field-notes';
  const passage = { url: sourceUrl, text: 'Use two thermometers of the same model.', savedAt: 1 };
  const replacement = { url: sourceUrl, text: 'Check the temperature of the walkway surface.', savedAt: 2 };
  const quote = `“${passage.text}”`;
  const lesson = { sourceUrl, topic: 'Compare two sensors', why: 'Make the readings comparable.', idea: quote,
    exercise: 'Choose a pair of instruments.', question: 'Which instruments would you pick?', answer: quote };
  const replay = { format: 'second-brain-replay', version: 1, date, ...(quoted ? { lesson } : { focusUrl: sourceUrl }),
    captures: [{ url: sourceUrl, title: 'Field notes', domain: 'example.org', source: 'manual' }] };
  let finishSourceRead!: (result: unknown) => void;
  const sourceRead = new Promise(resolve => { finishSourceRead = resolve; });
  chrome.runtime.sendNativeMessage = vi.fn(async (_host: string, message: { action: string }) => {
    if (message.action === 'getReplay') return { replay, passage, video: true, videoOnDemand: true, sourceLessons: true };
    if (message.action === 'getSourceReview') return sourceRead;
    return { enabled: false, automationActive: false, platform: 'linux' };
  }) as any;
  chrome.storage.local.get = vi.fn(async () => ({ captureLayout: 1 })) as any;
  Object.defineProperty(chrome.storage, 'onChanged', { value: { addListener: vi.fn() }, configurable: true });
  vi.mocked(loadReplayVideo).mockClear().mockImplementation((_date, signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8').split('<body>')[1].split('</body>')[0];
  window.history.replaceState(null, '', `?date=${date}`);

  await import('../entrypoints/replay/main');
  const topic = document.getElementById('topic')!;
  const watch = document.querySelector<HTMLButtonElement>('#watch-video')!;
  await vi.waitFor(() => expect(topic.textContent).toBe(quoted ? lesson.topic : 'One page worth a second look'));
  watch.click();
  const [, signal] = vi.mocked(loadReplayVideo).mock.calls[0];
  expect(signal?.aborted).toBe(false);

  finishSourceRead({ canPrepare: false, passage: replacement });
  await vi.waitFor(() => expect(document.getElementById('passage-text')?.textContent).toBe(replacement.text));
  expect(topic.textContent).toBe('One page worth a second look');
  expect(document.getElementById('answer')?.textContent).toBe(replacement.text);
  expect(signal?.aborted).toBe(true);
  expect(watch.textContent).toBe('Make video for this source');
});
