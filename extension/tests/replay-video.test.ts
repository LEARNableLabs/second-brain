import { expect, it, vi } from 'vitest';
import { loadReplayVideo, loadStandaloneReplay, ReplayChanged, VideoToolsUnavailable } from '../components/replay-video';

const day = '2026-11-18';

function mockPort() {
  let listener: (payload: unknown) => void = () => {};
  const port = {
    onMessage: { addListener: vi.fn(callback => { listener = callback; }), removeListener: vi.fn() },
    onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  };
  chrome.runtime.connectNative = vi.fn().mockReturnValue(port);
  return { port, send: (payload: unknown) => listener(payload) };
}

it('assembles a complete movie and captions on the local port', async () => {
  const { port, send } = mockPort();
  const loading = loadReplayVideo(day, new AbortController().signal);
  expect(port.postMessage).toHaveBeenCalledWith({ action: 'getReplayVideo', date: day });
  send({ kind: 'start', bytes: 3, captions: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nCompare the two routes.\n' });
  send({ kind: 'chunk', data: 'AQID' });
  send({ kind: 'end' });
  const { video, captions, transcript } = await loading;
  expect(video.type).toBe('video/webm');
  expect(video.size).toBe(3);
  expect(captions.type).toBe('text/vtt');
  expect(transcript).toEqual([{ paragraphs: ['Compare the two routes.'] }]);
  expect(port.disconnect).toHaveBeenCalledOnce();
});

it('discards an incomplete or canceled video', async () => {
  const { send, port } = mockPort();
  const signal = new AbortController();
  const incomplete = loadReplayVideo(day, signal.signal);
  const rejected = expect(incomplete).rejects.toThrow();
  send({ kind: 'start', bytes: 3, captions: 'WEBVTT\n\n' });
  send({ kind: 'end' });
  await rejected;

  const canceled = expect(loadReplayVideo(day, signal.signal)).rejects.toMatchObject({ name: 'AbortError' });
  signal.abort();
  await canceled;
  expect(port.disconnect).toHaveBeenCalledTimes(2);
});

it('gives a requested source render more time before the first frame', async () => {
  vi.useFakeTimers();
  try {
    const { port, send } = mockPort();
    const sourceUrl = 'https://example.org/another-source';
    const loading = loadReplayVideo(day, new AbortController().signal, { sourceUrl, render: true });
    expect(port.postMessage).toHaveBeenCalledWith({ action: 'getReplayVideo', date: day, sourceUrl, render: true });
    await vi.advanceTimersByTimeAsync(90_000);
    send({ kind: 'start', bytes: 1, captions: 'WEBVTT\n\n' });
    send({ kind: 'chunk', data: 'AQ==' });
    send({ kind: 'end' });
    expect((await loading).video.size).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('downloads the native phone replay as an MP4 for the selected source', async () => {
  const { port, send } = mockPort();
  const sourceUrl = 'https://example.org/phone';
  const expectedView = { sourceUrl, lesson: null };
  const loading = loadReplayVideo(day, new AbortController().signal, { sourceUrl, render: true, format: 'mp4', expectedView });
  expect(port.postMessage).toHaveBeenCalledWith({ action: 'getPhoneReplayVideo', date: day, sourceUrl, render: true, expectedView });
  send({ kind: 'start', bytes: 3, captions: 'WEBVTT\n\n' });
  send({ kind: 'chunk', data: 'AQID' });
  send({ kind: 'end' });
  const result = await loading;
  expect(result.video.type).toBe('video/mp4');
  expect(new Uint8Array(await result.video.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
});

it('receives an offline HTML replay without requiring video captions in the stream header', async () => {
  const { port, send } = mockPort();
  const sourceUrl = 'https://example.org/selected';
  const expectedView = { sourceUrl, lesson: null };
  const loading = loadStandaloneReplay(day, new AbortController().signal, { sourceUrl, render: true, expectedView });
  expect(port.postMessage).toHaveBeenCalledWith({ action: 'getStandaloneReplay', date: day, sourceUrl, render: true, expectedView });
  const html = '<!doctype html><title>Local replay</title>';
  send({ kind: 'start', bytes: html.length });
  send({ kind: 'chunk', data: btoa(html) });
  send({ kind: 'end' });
  const result = await loading;
  expect(result.type).toBe('text/html;charset=utf-8');
  expect(await result.text()).toBe(html);
});

it('reads an ordered list of chapters without depending on it for video transfer', async () => {
  for (const starts of [[0, 111.25], [0, 0]]) {
    const { send } = mockPort();
    const loading = loadReplayVideo(day, new AbortController().signal);
    const chapters = starts.map((start, index) => ({ start, title: `Chapter ${index + 1}` }));
    send({ kind: 'start', bytes: 1, captions: `WEBVTT\n\nNOTE Second Brain chapters\n${JSON.stringify(chapters)}\n` });
    send({ kind: 'chunk', data: 'AQ==' });
    send({ kind: 'end' });
    const replay = await loading;
    expect(replay.chapters).toEqual(starts[1] === 0 ? [] : chapters);
    expect(replay.video.size).toBe(1);
  }
});

it('turns narration into plain text under the correct chapters', async () => {
  const { send } = mockPort();
  const loading = loadReplayVideo(day, new AbortController().signal);
  const captions = [
    'WEBVTT',
    '00:00:00.000 --> 00:00:06.000\r\nCompare streets &amp; parks.',
    '00:00:06.100 --> 00:00:10.000\r\n[Try it]',
    '00:00:10.000 --> 00:00:16.000\r\nNotice &lt; and &gt; in the example.',
    'NOTE Second Brain chapters\r\n[{"start":0,"title":"Compare"},{"start":10,"title":"Recall"}]',
  ].join('\r\n\r\n');
  send({ kind: 'start', bytes: 1, captions });
  send({ kind: 'chunk', data: 'AQ==' });
  send({ kind: 'end' });
  expect((await loading).transcript).toEqual([
    { title: 'Compare', paragraphs: ['Compare streets & parks.', '[Try it]'] },
    { title: 'Recall', paragraphs: ['Notice < and > in the example.'] },
  ]);
});

it('reports missing video tools before receiving media', async () => {
  const { port, send } = mockPort();
  const loading = loadReplayVideo(day, new AbortController().signal);
  const rejected = expect(loading).rejects.toBeInstanceOf(VideoToolsUnavailable);
  send({ code: 'video-tools', error: 'Install FFmpeg to export a phone replay.' });
  await rejected;
  expect(port.disconnect).toHaveBeenCalledOnce();
});

it('discards a transfer that is invalidated before its final frame', async () => {
  const { port, send } = mockPort();
  const loading = loadReplayVideo(day, new AbortController().signal);
  const rejected = expect(loading).rejects.toBeInstanceOf(ReplayChanged);
  send({ kind: 'start', bytes: 3, captions: 'WEBVTT\n\n' });
  send({ kind: 'chunk', data: 'AQID' });
  send({ code: 'replay-changed', error: 'This replay changed or was removed.' });
  await rejected;
  expect(port.disconnect).toHaveBeenCalledOnce();
});
