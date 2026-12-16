import { beforeEach, expect, it, vi } from 'vitest';
import { recordDayRemoval } from '../components/capture-store';
import {
  clearRemovedReplayReminder, enableReplayReminders, handleReminderClick, remindWhenReplayIsReady, removeReplayReminderPermission,
} from '../components/replay-reminders';

const day = '2026-12-13';
const morning = new Date(2026, 11, 14, 9);
const id = 'second-brain-replay:' + day;
const capture = { url: 'https://example.org/private', title: 'Private title', domain: 'example.org', timestamp: 1, source: 'manual' };
let state: Record<string, unknown>;
let granted: boolean;

beforeEach(() => {
  granted = false;
  state = { captureLayout: 1, ['captures:' + day]: [capture] };
  chrome.storage.local.get = vi.fn(async (keys: string | string[]) => {
    const requested = typeof keys === 'string' ? [keys] : keys;
    return Object.fromEntries(requested.map(key => [key, state[key]]));
  }) as any;
  chrome.storage.local.set = vi.fn(async entries => { Object.assign(state, entries); }) as any;
  chrome.permissions = {
    request: vi.fn(async () => granted),
    contains: vi.fn(async () => granted),
    remove: vi.fn(async () => { granted = false; return true; }),
  } as any;
  chrome.notifications = {
    create: vi.fn(async () => id),
    clear: vi.fn(async () => true),
    getPermissionLevel: vi.fn(async () => 'granted'),
  } as any;
  chrome.tabs.create = vi.fn() as any;
  chrome.runtime.sendNativeMessage = vi.fn(async () => { throw new Error('Desktop is unavailable'); }) as any;
});

it('only asks when the user enables reminders and skips until after 9 a.m.', async () => {
  await remindWhenReplayIsReady(morning);
  expect(chrome.permissions.request).not.toHaveBeenCalled();
  expect(chrome.notifications.create).not.toHaveBeenCalled();
  expect(await enableReplayReminders()).toBe(false);
  granted = true;
  expect(await enableReplayReminders()).toBe(true);
  await remindWhenReplayIsReady(new Date(2026, 11, 14, 8, 59));
  expect(chrome.notifications.create).not.toHaveBeenCalled();
});

it('uses the local fallback, sends only one generic reminder, and opens its original date', async () => {
  granted = true;
  await enableReplayReminders();
  await Promise.all([remindWhenReplayIsReady(morning), remindWhenReplayIsReady(morning)]);
  await remindWhenReplayIsReady(morning);
  expect(chrome.notifications.create).toHaveBeenCalledExactlyOnceWith(id, {
    type: 'basic', iconUrl: 'icon-128.png', title: 'Your Daily Replay is ready',
    message: 'Revisit one idea from yesterday.',
  });
  await handleReminderClick(id);
  expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome-extension://mock-id/replay.html?date=' + day });
});

it('clears the reminder when the day is removed or the user opts out', async () => {
  granted = true;
  await enableReplayReminders();
  await remindWhenReplayIsReady(morning);
  state['removedDay:' + day] = 'pending';
  await clearRemovedReplayReminder({ ['removedDay:' + day]: { newValue: 'pending' } });
  expect(chrome.notifications.clear).toHaveBeenCalledWith(id);
  await handleReminderClick(id);
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  await removeReplayReminderPermission();
  expect(chrome.permissions.remove).toHaveBeenCalledWith({ permissions: ['notifications'] });
  expect(state.replayReminders).toBe(false);
});

it('does not open a reminder while its replay removal is committing', async () => {
  granted = true;
  await enableReplayReminders();
  await remindWhenReplayIsReady(morning);
  let signalWrite!: () => void;
  let finishWrite!: () => void;
  const writeStarted = new Promise<void>(resolve => { signalWrite = resolve; });
  const canFinish = new Promise<void>(resolve => { finishWrite = resolve; });
  vi.mocked(chrome.storage.local.set).mockImplementationOnce(async entries => {
    signalWrite();
    await canFinish;
    Object.assign(state, entries);
  });

  const removal = recordDayRemoval(day);
  await writeStarted;
  const click = handleReminderClick(id);
  // Give the click a turn while the removal still holds the storage lock.
  await Promise.race([click, new Promise(resolve => setTimeout(resolve, 0))]);
  finishWrite();
  await Promise.all([removal, click]);

  expect(state['removedDay:' + day]).toBe('pending');
  expect(chrome.tabs.create).not.toHaveBeenCalled();
});

it('waits for a replay and retries a failed notification creation', async () => {
  granted = true;
  await enableReplayReminders();
  delete state['captures:' + day];
  await remindWhenReplayIsReady(morning);
  expect(chrome.notifications.create).not.toHaveBeenCalled();
  state['captures:' + day] = [capture];
  vi.mocked(chrome.notifications.create)
    .mockRejectedValueOnce(new Error('Notification failed'));
  await expect(remindWhenReplayIsReady(morning)).rejects.toThrow('Notification failed');
  await remindWhenReplayIsReady(morning);
  expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
});
