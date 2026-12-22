import browser from 'webextension-polyfill';
import { AUTOMATIC_CAPTURE_PERMISSIONS, StorageStateSchema, type CaptureEntry, type StorageState } from './types';
import { captureDate, getStoredDay, storeCapture } from './capture-store';
import { withCaptureLock } from './capture-lock';

export async function loadStorage(): Promise<StorageState> {
  const raw = await browser.storage.local.get(Object.keys(StorageStateSchema.shape));
  return StorageStateSchema.parse(raw);
}

export async function saveStorage(data: Partial<StorageState>): Promise<void> {
  await browser.storage.local.set(data);
}

export function setAutomaticCapture(enabled: boolean): Promise<boolean> {
  return withCaptureLock(async () => {
    const automaticCapture = enabled && await browser.permissions.contains(AUTOMATIC_CAPTURE_PERMISSIONS);
    await saveStorage({ automaticCapture, dwellTimestamps: {} });
    return automaticCapture;
  });
}

export function releaseInactiveCapturePermissions(): Promise<void> {
  return withCaptureLock(async () => {
    const { automaticCapture } = await browser.storage.local.get('automaticCapture');
    if (automaticCapture !== true) await browser.permissions.remove(AUTOMATIC_CAPTURE_PERMISSIONS);
  });
}

export function stopCaptureIfPermissionsAreMissing(): Promise<void> {
  return withCaptureLock(async () => {
    if (!await browser.permissions.contains(AUTOMATIC_CAPTURE_PERMISSIONS)) {
      await saveStorage({ automaticCapture: false, dwellTimestamps: {} });
    }
  });
}

export function getToday(): string {
  return captureDate();
}

export async function saveCapture(entry: CaptureEntry, description?: string): Promise<boolean> {
  try {
    const saved = await storeCapture(entry, description);
    if (saved) await chrome.storage.session?.remove('captureWriteFailed').catch(() => {});
    return saved;
  } catch (error) {
    await chrome.storage.session?.set({ captureWriteFailed: true }).catch(() => {});
    throw error;
  }
}

/** Explicit saves can preserve a skipped page, and upgrade an automatic capture. */
export function saveManualCapture(url: string, title: string, domain: string, text?: string, timestamp = Date.now(),
  description?: string): Promise<boolean> {
  return saveCapture({ url, title, domain, timestamp, source: 'manual',
    ...(text ? { passage: { text, savedAt: timestamp } } : {}) }, description);
}

export async function getTodayCount(): Promise<number> {
  return (await getStoredDay(getToday())).length;
}
