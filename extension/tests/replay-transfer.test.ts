import { expect, it, vi } from 'vitest';
import { loadDailyReplay } from '../components/replay';
import { REPLAY_TRANSFER_CHUNK_BYTES } from '@second-brain/shared/schemas';

const date = '2026-11-16';
const earlier = { url: 'https://example.org/before', title: 'A visit saved only in the browser',
  domain: 'example.org', source: 'live' as const, timestamp: 1 };
const later = { url: 'https://example.org/archive', title: '🌿', domain: 'example.org', source: 'manual' as const };
const oldReplay = { format: 'second-brain-replay', version: 1, date, captures: [later], focusUrl: later.url };

vi.mock('../components/capture-store', () => ({
  getDayRemoval: vi.fn(async () => undefined),
  getStoredDay: vi.fn(async () => [earlier]),
  recordDayRemoval: vi.fn(async () => {}),
}));

function mockTransfer(frames: unknown[]) {
  chrome.runtime.sendNativeMessage = vi.fn(async () => ({ streamReplay: true })) as never;
  let receive: (frame: unknown) => void;
  const port = {
    onMessage: { addListener: vi.fn(listener => { receive = listener; }), removeListener: vi.fn() },
    onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
    postMessage: vi.fn(() => { for (const frame of frames) receive(frame); }),
    disconnect: vi.fn(),
  };
  chrome.runtime.connectNative = vi.fn().mockReturnValue(port);
  return port;
}

it('reassembles UTF-8 split across messages and merges visits by timestamp', async () => {
  const payload = { replay: oldReplay, captureTimestamps: [2], phoneVideo: true };
  const prefix = JSON.stringify(payload).indexOf('🌿');
  const capture = { ...later, title: 'a'.repeat(REPLAY_TRANSFER_CHUNK_BYTES - prefix - 1) + later.title };
  const buffer = Buffer.from(JSON.stringify({ ...payload, replay: { ...oldReplay, captures: [capture] } }));
  const port = mockTransfer([
    { kind: 'start', bytes: buffer.length },
    { kind: 'chunk', data: buffer.subarray(0, REPLAY_TRANSFER_CHUNK_BYTES).toString('base64') },
    { kind: 'chunk', data: buffer.subarray(REPLAY_TRANSFER_CHUNK_BYTES).toString('base64') },
    { kind: 'end' },
  ]);

  const loaded = await loadDailyReplay(date);
  expect(loaded).toMatchObject({ browserOnly: false, phoneVideo: true, companionFocus: later.url });
  expect(loaded.bundle?.captures.map(item => item.title)).toEqual([earlier.title, capture.title]);
  expect(port.disconnect).toHaveBeenCalledOnce();
});

it('discards a partial companion replay and keeps the local visit', async () => {
  mockTransfer([{ kind: 'start', bytes: 50 }, { kind: 'end' }]);
  expect(await loadDailyReplay(date)).toMatchObject({
    browserOnly: true, companionLoadFailed: true, bundle: { captures: [{ url: earlier.url }] },
  });
});

it('honors removal while the companion is streaming the day', async () => {
  mockTransfer([{ kind: 'start', bytes: 50 }, { replay: null, removal: 'removed' }]);
  expect(await loadDailyReplay(date)).toEqual({ browserOnly: false, removal: 'removed' });
});
