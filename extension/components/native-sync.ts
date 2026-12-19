import browser from 'webextension-polyfill';
import { loadStorage, saveStorage } from './storage';
import {
  acknowledgeCaptures, captureDate, getCaptureDates, getDayRemoval, getStoredDay,
  pendingDayRemovals, pruneAcknowledgedDates, recordDayRemoval,
} from './capture-store';
import { CaptureEntrySchema } from './types';

let pending: Promise<boolean> | undefined;
let requested = false;
let forced = false;
export const NATIVE_HOST = 'com.second_brain.export_host';
export const PASSAGE_SYNC_CONFLICT = 'The desktop has a different version of a saved passage. Your browser copy is still saved.';
export const PASSAGE_SYNC_UNSUPPORTED = 'Update the desktop companion to sync saved passages. Your browser copy is still saved.';

export function syncCaptures(force = false): Promise<boolean> {
  requested = true;
  forced ||= force;
  if (pending) return pending;
  pending = runSync().finally(() => { pending = undefined; });
  return pending;
}

async function runSync(): Promise<boolean> {
  let complete = false;
  while (requested) {
    const manual = forced;
    requested = false;
    forced = false;
    let failures = 0;
    try {
      const settings = await loadStorage();
      failures = settings.syncFailures ?? 0;
      if (!manual && (settings.syncRetryAt ?? 0) > Date.now()) continue;
      let contactedHost = false;
      let passageIssue: string | undefined;
      for (const date of await pendingDayRemovals()) {
        const response = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'removeDay', date }) as
          { removed?: boolean } | undefined;
        if (response?.removed !== true) throw new Error('The local app did not confirm removal');
        await recordDayRemoval(date, 'removed');
        contactedHost = true;
      }
      const dates = await getCaptureDates();
      for (const date of dates) {
        const day = await getStoredDay(date);
        const unsent = day.filter(capture => !capture.acknowledged);
        for (let i = 0; i < unsent.length; i += 100) {
          if (await getDayRemoval(date)) break;
          const batch = unsent.slice(i, i + 100).map(capture => CaptureEntrySchema.parse(capture));
          const response = await browser.runtime.sendNativeMessage(NATIVE_HOST, {
            action: 'syncCaptures', captures: { [date]: batch }, exportedAt: Date.now(),
          }) as { success?: boolean; received?: number; removedDates?: string[]; passagesSupported?: boolean;
            passageConflicts?: number[]; error?: string } | undefined;
          if (response?.success !== true || response.received !== batch.length) {
            throw new Error(response?.error || 'The local app did not confirm the save');
          }
          if (response.removedDates?.includes(date)) {
            await recordDayRemoval(date);
            requested = true;
            break;
          }
          const hasPassageReceipt = response.passagesSupported === true && Array.isArray(response.passageConflicts);
          const conflicts = new Set(hasPassageReceipt ? response.passageConflicts : []);
          if ([...conflicts].some(index => !Number.isInteger(index) || !batch[index]?.passage)) {
            throw new Error('The local app sent an invalid passage receipt');
          }
          if (conflicts.size) passageIssue = PASSAGE_SYNC_CONFLICT;
          if (batch.some(capture => capture.passage) && !hasPassageReceipt) {
            passageIssue ??= PASSAGE_SYNC_UNSUPPORTED;
          }
          const confirmed = batch.filter((capture, index) =>
            !capture.passage || (hasPassageReceipt && !conflicts.has(index)));
          if (confirmed.length) await acknowledgeCaptures(date, confirmed);
          contactedHost = true;
        }
      }
      if (manual && !contactedHost) {
        const pong = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'ping' }) as { pong?: boolean };
        if (pong?.pong !== true) throw new Error('The local app is unavailable');
        contactedHost = true;
      }

      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 7);
      await pruneAcknowledgedDates(dates, captureDate(cutoff));
      if (contactedHost) {
        await saveStorage({ lastExportTimestamp: Date.now(), syncError: passageIssue ?? '', syncFailures: 0, syncRetryAt: 0 });
      }
      complete = !passageIssue;
    } catch (error) {
      complete = false;
      const count = Math.min(failures + 1, 7);
      try {
        await saveStorage({
          syncError: error instanceof Error ? error.message : String(error),
          syncFailures: count,
          syncRetryAt: Date.now() + Math.min(60_000 * 2 ** (count - 1), 3_600_000),
        });
      } catch {
        // Storage can also be unavailable. The unconfirmed batch stays pending.
      }
    }
  }
  return complete;
}
