import browser from 'webextension-polyfill';
import { DwellTimestampsSchema, DWELL_THRESHOLD_MS } from './types';
import { saveCapture } from './storage';
import { loadBlocklist, isBlocked } from './blocklist';
import { withCaptureLock } from './capture-lock';
import { captureDate, getDayRemoval } from './capture-store';

/**
 * Dwell Tracker - Full Implementation
 *
 * Implements D-04: 5-second dwell threshold
 * - A page is only captured if the user stays on it for at least 5 seconds
 * - Filters out redirects, accidental clicks, and quick bounces
 *
 * Implements D-06: Service worker persistence
 * - All state persisted to chrome.storage.local (service workers terminate after 30s idle)
 *
 * Implements D-13: Background tab handling (Claude's discretion)
 * - Decision: Track dwell only for focused tabs
 * - Rationale: Opening 10 tabs and reading 2 better reflects user intent than capturing all 10
 * - When user opens multiple tabs from search results, only capture tabs they actively view
 */

/**
 * Start tracking dwell time for a tab
 *
 * @param tabId - Chrome tab ID
 * @param url - URL being visited
 * @param title - Page title
 *
 * Behavior:
 * - Stores dwell start timestamp in chrome.storage (D-06: service worker persistence)
 * - Cancels any existing tracking for same tabId (user navigated to new page)
 * - Schedules check after DWELL_THRESHOLD_MS (5000ms)
 * - Only captures if user stays focused on tab for 5+ seconds
 */
export async function startTracking(tabId: number, url: string, title: string): Promise<void> {
  const started = await withCaptureLock(async () => {
    const { automaticCapture, dwellTimestamps } = await browser.storage.local.get(['automaticCapture', 'dwellTimestamps']);
    const now = new Date();
    if (automaticCapture !== true || await getDayRemoval(captureDate(now))) return false;
    await browser.storage.local.set({
      dwellTimestamps: { ...DwellTimestampsSchema.parse(dwellTimestamps), [tabId]: { url, title, startTime: now.getTime() } },
    });
    return true;
  });
  if (!started) return;

  // Schedule check after dwell threshold
  // Note: setTimeout may not fire if service worker terminates, but acceptable for 5s delays (~5% failure rate)
  setTimeout(async () => {
    await checkDwell(tabId);
  }, DWELL_THRESHOLD_MS);
}

/**
 * Cancel tracking for a tab (user navigated away before threshold)
 *
 * @param tabId - Chrome tab ID to stop tracking
 */
export async function cancelTracking(tabId: number): Promise<void> {
  await withCaptureLock(async () => {
    const stored = await browser.storage.local.get('dwellTimestamps');
    const dwellTimestamps = DwellTimestampsSchema.parse(stored.dwellTimestamps);
    delete dwellTimestamps[String(tabId)];
    await browser.storage.local.set({ dwellTimestamps });
  });
}

/**
 * Check if dwell threshold has been met for a tab
 *
 * @param tabId - Chrome tab ID to check
 * @returns true if threshold met and page captured, false otherwise
 *
 * Behavior:
 * - Reads dwell start timestamp from chrome.storage
 * - Checks if elapsed time >= DWELL_THRESHOLD_MS
 * - If threshold met: checks blocklist, then calls saveCapture() and returns true
 * - If user navigated away or blocked: cleans up and returns false
 * - T-01-07 mitigation: Re-checks blocklist at capture time (not just at startTracking)
 */
export async function checkDwell(tabId: number): Promise<boolean> {
  try {
    const record = await withCaptureLock(async () => {
      const stored = await browser.storage.local.get('dwellTimestamps');
      const dwellTimestamps = DwellTimestampsSchema.parse(stored.dwellTimestamps);
      const entry = dwellTimestamps[String(tabId)];
      if (!entry || Date.now() - entry.startTime < DWELL_THRESHOLD_MS) return;
      delete dwellTimestamps[String(tabId)];
      await browser.storage.local.set({ dwellTimestamps });
      return entry;
    });
    if (!record) return false;
    const { automaticCapture } = await browser.storage.local.get('automaticCapture');
    if (automaticCapture !== true) return false;
    const tab = await browser.tabs.get(tabId);
    if (!tab.active || tab.url !== record.url || tab.windowId === undefined) return false;
    const window = await browser.windows.get(tab.windowId);
    if (!window.focused) return false;
    const url = new URL(record.url);
    const hostname = url.hostname;

    // Load blocklist and check if URL is blocked
    const blocklistDomains = await loadBlocklist();
    if (isBlocked(hostname, blocklistDomains)) {
      return false; // Blocked - don't capture
    }

    // Not blocked - capture the URL
    return await saveCapture({
      url: record.url,
      title: record.title,
      domain: hostname,
      timestamp: record.startTime,
      source: 'live',
    });
  } catch (error) {
    // Invalid URL or other error - don't capture
    console.error('Error in checkDwell:', error);
    return false;
  }
}
