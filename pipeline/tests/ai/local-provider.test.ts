import { afterEach, expect, it, vi } from 'vitest';
import { checkLocalCuration, createProvider, LocalCurationUnavailable } from '../../src/ai/provider.js';

const config = { provider: 'ollama' as const, model: 'test-model', ollamaUrl: 'http://127.0.0.1:11434/' };
const prompt = 'Private captured material';

afterEach(() => vi.unstubAllGlobals());

it.each([
  [Response.json({ cloud: { disabled: false } })],
  [Response.json({ cloud: { disabled: 'true' } })],
  [new Response('', { status: 404 })],
  [new Response('unavailable')],
])('withholds the prompt when Ollama cannot confirm cloud is disabled', async status => {
  const fetch = vi.fn().mockResolvedValue(status);
  vi.stubGlobal('fetch', fetch);
  await expect(createProvider(config, true).complete(prompt)).rejects.toBeInstanceOf(LocalCurationUnavailable);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:11434/api/status', expect.objectContaining({ redirect: 'error' }));
  expect(JSON.stringify(fetch.mock.calls)).not.toContain(prompt);
});

it('sends the prompt only after Ollama reports cloud is disabled and the model is installed', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ cloud: { disabled: true } }))
    .mockResolvedValueOnce(Response.json({ models: [{ name: 'test-model:latest', capabilities: ['completion'] }] }))
    .mockResolvedValueOnce(Response.json({ response: 'Local response' }));
  vi.stubGlobal('fetch', fetch);
  await expect(createProvider(config, true).complete(prompt)).resolves.toBe('Local response');
  expect(fetch.mock.calls.map(call => call[0])).toEqual([
    'http://127.0.0.1:11434/api/status',
    'http://127.0.0.1:11434/api/tags',
    'http://127.0.0.1:11434/api/generate',
  ]);
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({ model: 'test-model', prompt });
});

it.each([
  { models: [], issue: 'not installed' },
  { models: [{ name: 'test-model:other' }], issue: 'not installed' },
  { models: [{ name: 'test-model:latest', remote_model: 'upstream' }], issue: 'remote service' },
  { models: [{ name: 'test-model:latest', capabilities: ['embedding'] }], issue: 'does not support text generation' },
])('withholds captured material when the configured model is unsuitable ($issue)', async ({ models, issue }) => {
  const fetch = vi.fn(async (url: string) => url.endsWith('/api/status')
    ? Response.json({ cloud: { disabled: true } }) : Response.json({ models }));
  vi.stubGlobal('fetch', fetch);
  await expect(checkLocalCuration(config)).resolves.toEqual({ ready: false, error: expect.stringContaining(issue) });
  await expect(createProvider(config, true).complete(prompt)).rejects.toThrow(issue);
  expect(fetch.mock.calls.map(call => call[0])).toEqual([
    'http://127.0.0.1:11434/api/status', 'http://127.0.0.1:11434/api/tags',
    'http://127.0.0.1:11434/api/status', 'http://127.0.0.1:11434/api/tags',
  ]);
  expect(JSON.stringify(fetch.mock.calls)).not.toContain(prompt);
});

it('returns a source-review fallback when local structured inference times out', async () => {
  const timeout = new DOMException('Timed out', 'TimeoutError');
  const timeoutSignal = vi.spyOn(AbortSignal, 'timeout')
    .mockReturnValueOnce(new AbortController().signal)
    .mockReturnValueOnce(new AbortController().signal)
    .mockReturnValueOnce(AbortSignal.abort(timeout));
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ cloud: { disabled: true } }))
    .mockResolvedValueOnce(Response.json({ models: [{ model: 'test-model' }] }))
    .mockRejectedValueOnce(timeout);
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(createProvider(config, true).complete(prompt, { type: 'object' }))
      .rejects.toThrow(new LocalCurationUnavailable('Ollama took too long to prepare the lesson. You can still review the saved source.'));
    expect(timeoutSignal).toHaveBeenNthCalledWith(3, 300_000);
  } finally {
    timeoutSignal.mockRestore();
  }
});

it('never checks a nonlocal endpoint in local mode and preserves explicitly configured manual use', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ response: 'Manual response' }));
  vi.stubGlobal('fetch', fetch);
  const remote = { ...config, ollamaUrl: 'https://example.org' };
  expect(() => createProvider(remote, true)).toThrow(LocalCurationUnavailable);
  await expect(checkLocalCuration(remote)).resolves.toMatchObject({ ready: false });
  expect(fetch).not.toHaveBeenCalled();
  await expect(createProvider(remote).complete(prompt)).resolves.toBe('Manual response');
  expect(fetch).toHaveBeenCalledExactlyOnceWith('https://example.org/api/generate', expect.anything());
});
