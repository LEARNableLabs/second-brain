import browser from 'webextension-polyfill';
import { captureDate, getStoredDays } from './capture-store';
import { pageTitle, resurface } from './shorts';

const SEEN_KEY = 'comebackSeen';

/** The page due for a second look today, unless the reader already looked at it. */
export async function dueComeback(today = captureDate()) {
  const [days, stored] = await Promise.all([getStoredDays(), browser.storage.local.get(SEEN_KEY)]);
  const found = resurface(days, today);
  if (!found) return undefined;
  const seen = stored[SEEN_KEY] as { date?: string; url?: string } | undefined;
  return seen?.date === today && seen.url === found.capture.url ? undefined : found;
}

export async function markComebackSeen(url: string, today = captureDate()) {
  await browser.storage.local.set({ [SEEN_KEY]: { date: today, url } });
}

/** A quiet badge on the toolbar icon is the only reminder, and it needs no extra permission. */
export async function showComebackBadge() {
  const found = await dueComeback().catch(() => undefined);
  await browser.action.setBadgeBackgroundColor({ color: '#ffc35c' }).catch(() => {});
  await browser.action.setBadgeText({ text: found ? '1' : '' });
  await browser.action.setTitle({
    title: found ? `Second Brain · Ready for a second look: ${pageTitle(found.capture)}` : 'Second Brain',
  });
}

export const isComebackChange = (changes: Record<string, unknown>) =>
  Object.keys(changes).some(key => key === SEEN_KEY || key.startsWith('captures:') || key.startsWith('removedDay:'));
