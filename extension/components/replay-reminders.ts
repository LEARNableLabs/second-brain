import browser from 'webextension-polyfill';
import type { Permissions } from 'webextension-polyfill';
import { z } from 'zod';
import { withCaptureLock } from './capture-lock';
import { captureDate, changedDayRemoval, getDayRemoval } from './capture-store';
import { loadDailyReplay } from './replay';

export const REPLAY_REMINDERS_KEY = 'replayReminders';
const lastReminderKey = 'lastReplayReminder';
const notificationPrefix = 'second-brain-replay:';
const permission = { permissions: ['notifications'] } satisfies Permissions.Permissions;

export function previousReplayDate(now = new Date()): string {
  const date = new Date(now.getTime());
  date.setDate(date.getDate() - 1);
  return captureDate(date);
}

export async function replayRemindersEnabled(): Promise<boolean> {
  const settings = await browser.storage.local.get(REPLAY_REMINDERS_KEY);
  return settings[REPLAY_REMINDERS_KEY] === true && await browser.permissions.contains(permission);
}

export async function enableReplayReminders(): Promise<boolean> {
  // Chrome requires the request to start directly in the user's input handler.
  if (!await browser.permissions.request(permission)) return false;
  try {
    await withCaptureLock(() => browser.storage.local.set({ [REPLAY_REMINDERS_KEY]: true }));
    return true;
  } catch (error) {
    await browser.permissions.remove(permission).catch(() => {});
    throw error;
  }
}

async function clearNotification(date: string) {
  await browser.notifications?.clear(notificationPrefix + date).catch(() => {});
}

export async function disableReplayReminders() {
  await withCaptureLock(async () => {
    await browser.storage.local.set({ [REPLAY_REMINDERS_KEY]: false });
    const settings = await browser.storage.local.get(lastReminderKey);
    const date = settings[lastReminderKey];
    if (typeof date === 'string') await clearNotification(date);
  });
}

export async function removeReplayReminderPermission() {
  await disableReplayReminders();
  await browser.permissions.remove(permission);
}

let pending: Promise<void> | undefined;

export function remindWhenReplayIsReady(now = new Date()): Promise<void> {
  if (now.getHours() < 9) return Promise.resolve();
  if (!pending) {
    pending = checkReplay(previousReplayDate(now)).finally(() => { pending = undefined; });
  }
  return pending;
}

async function checkReplay(date: string) {
  if (!browser.notifications || !await replayRemindersEnabled()) return;
  const settings = await browser.storage.local.get(lastReminderKey);
  if (typeof settings[lastReminderKey] === 'string' && settings[lastReminderKey] >= date) return;
  if (await chrome.notifications.getPermissionLevel() !== 'granted') return;
  const replay = await loadDailyReplay(date);
  if (!replay.bundle || replay.removal) return;

  await withCaptureLock(async () => {
    if (!await replayRemindersEnabled() || await getDayRemoval(date)) return;
    const { [lastReminderKey]: last } = await browser.storage.local.get(lastReminderKey);
    if (typeof last === 'string' && last >= date) return;
    // Bookkeeping first prevents an interrupted worker from showing a duplicate.
    await browser.storage.local.set({ [lastReminderKey]: date });
    try {
      await browser.notifications.create(notificationPrefix + date, {
        type: 'basic',
        iconUrl: 'icon-128.png',
        title: 'Your Daily Replay is ready',
        message: 'Revisit one idea from yesterday.',
      });
    } catch (error) {
      await browser.storage.local.set({ [lastReminderKey]: last ?? null });
      throw error;
    }
    if (typeof last === 'string') await clearNotification(last);
  });
}

export function registerReplayReminderClicks() {
  const event = browser.notifications?.onClicked;
  if (event && !event.hasListener(onReminderClick)) event.addListener(onReminderClick);
}

function onReminderClick(id: string) {
  void handleReminderClick(id).catch(() => console.warn('Could not open the replay reminder'));
}

export async function handleReminderClick(id: string) {
  if (!id.startsWith(notificationPrefix)) return;
  const date = z.iso.date().safeParse(id.slice(notificationPrefix.length));
  if (!date.success) return;
  await clearNotification(date.data);
  await withCaptureLock(async () => {
    if (!await replayRemindersEnabled() || await getDayRemoval(date.data)) return;
    const url = new URL(browser.runtime.getURL('replay.html'));
    url.searchParams.set('date', date.data);
    await browser.tabs.create({ url: url.href });
  });
}

export async function clearRemovedReplayReminder(changes: Record<string, unknown>) {
  const settings = await browser.storage.local.get(lastReminderKey);
  const date = settings[lastReminderKey];
  if (typeof date === 'string' && changedDayRemoval(changes, date)) {
    if (await getDayRemoval(date)) await clearNotification(date);
  }
}
