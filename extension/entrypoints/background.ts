import browser from 'webextension-polyfill';
import type { WebNavigation, Tabs, Runtime, Menus } from 'webextension-polyfill';
import { startTracking, cancelTracking } from '../components/dwell-tracker';
import { loadBlocklist, isBlocked, loadDefaultBlocklist, flattenBlocklist } from '../components/blocklist';
import {
  releaseInactiveCapturePermissions, saveStorage, saveManualCapture, stopCaptureIfPermissionsAreMissing,
} from '../components/storage';
import { exportBrowserCaptures, hasNewPendingCaptures, hasDayRemovalChange } from '../components/capture-store';
import { readPageDescription } from '../components/page-description';
import { isComebackChange, showComebackBadge } from '../components/comeback';
import { createModuleLogger } from '../components/logger';
import { AUTOMATIC_CAPTURE_PERMISSIONS } from '../components/types';
import { SAVED_PASSAGE_LIMIT } from '@second-brain/shared/schemas';
import { syncCaptures } from '../components/native-sync';
import {
  clearRemovedReplayReminder, disableReplayReminders, registerReplayReminderClicks,
  remindWhenReplayIsReady, REPLAY_REMINDERS_KEY,
} from '../components/replay-reminders';

const logger = createModuleLogger('background');

/**
 * Background Service Worker - Event-Driven Capture Engine
 *
 * CRITICAL MV3 REQUIREMENTS:
 * - All event listeners registered synchronously at top level
 * - No DOM access (document, window, chrome.runtime.getBackgroundPage())
 * - All state persisted to chrome.storage.local (service worker terminates after 30s idle)
 *
 * Implements:
 * - D-04: 5-second dwell threshold via dwell-tracker
 * - D-13: Background tab handling (track only focused tabs)
 * - T-01-05 mitigation: Filter chrome://, about://, extension:// URLs
 */

/**
 * Handle page load event (webNavigation.onCompleted)
 * Start dwell tracking for qualifying pages
 */
export async function handlePageLoad(
  details: WebNavigation.OnCompletedDetailsType
): Promise<void> {
  // Only process main frame (not iframes)
  if (details.frameId !== 0) return;

  // Filter out non-http URLs (T-01-05: Information Disclosure mitigation)
  if (!details.url.startsWith('http://') && !details.url.startsWith('https://')) {
    return;
  }

  try {
    const { automaticCapture } = await browser.storage.local.get('automaticCapture');
    if (automaticCapture !== true) return;

    // Parse URL
    const url = new URL(details.url);

    // Load blocklist and check if domain is blocked
    const blocklistDomains = await loadBlocklist();
    if (isBlocked(url.hostname, blocklistDomains)) {
      return; // Blocked domain
    }

    // D-13: Check if tab is active tab in its window (background tabs not captured until focused)
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs.find((tab) => tab.id === details.tabId);
    if (!activeTab) {
      return; // Tab is not active - handleTabActivated will catch it on focus
    }

    // Get tab details for title
    const tab = await browser.tabs.get(details.tabId);
    const title = tab.title || '';

    // Start dwell tracking
    await startTracking(details.tabId, details.url, title);
  } catch (error) {
    console.error('Error in handlePageLoad:', error);
  }
}

/**
 * Handle tab activation event (tabs.onActivated)
 * D-13: Track dwell when user focuses a tab
 */
export async function handleTabActivated(
  activeInfo: Tabs.OnActivatedActiveInfoType
): Promise<void> {
  try {
    await saveStorage({ dwellTimestamps: {} });
    const { automaticCapture } = await browser.storage.local.get('automaticCapture');
    if (automaticCapture !== true) return;

    // Get tab details
    const tab = await browser.tabs.get(activeInfo.tabId);
    if (!tab.url) return;

    // Filter out non-http URLs
    if (!tab.url.startsWith('http://') && !tab.url.startsWith('https://')) {
      return;
    }

    // Parse URL
    const url = new URL(tab.url);

    // Load blocklist and check if domain is blocked
    const blocklistDomains = await loadBlocklist();
    if (isBlocked(url.hostname, blocklistDomains)) {
      return;
    }

    // Start dwell tracking for newly focused tab
    await startTracking(tab.id!, tab.url, tab.title || '');
  } catch (error) {
    console.error('Error in handleTabActivated:', error);
  }
}

/**
 * Handle tab removed event (tabs.onRemoved)
 * Cancel pending dwell tracking for closed tab (T-01-06 mitigation: prevent storage leak)
 */
export async function handleTabRemoved(
  tabId: number,
  _removeInfo: Tabs.OnRemovedRemoveInfoType
): Promise<void> {
  try {
    // Cancel any pending dwell tracking for this tab
    await cancelTracking(tabId);
  } catch (error) {
    console.error('Error in handleTabRemoved:', error);
  }
}

/**
 * Handle extension install event (runtime.onInstalled)
 * Initialize default blocklist on first install
 */
export async function handleInstall(
  details: Runtime.OnInstalledDetailsType
): Promise<void> {
  try {
    // Register context menus once on install/update (not on every SW restart)
    browser.contextMenus.create({
      id: 'save-to-second-brain',
      title: 'Save to Second Brain',
      contexts: ['page', 'link'],
    });
    browser.contextMenus.create({
      id: 'save-passage-to-second-brain',
      title: 'Save selected text to Second Brain',
      contexts: ['selection'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    });

    if (details.reason === 'install') {
      // Load default blocklist from blocklist.json
      const blocklistConfig = await loadDefaultBlocklist();
      const flattened = flattenBlocklist(blocklistConfig);

      // Save to storage
      await browser.storage.local.set({ blocklist: flattened });

      console.log('Second Brain Capture: Default blocklist initialized');
    }
    if (details.reason === 'update') {
      await releaseInactiveCapturePermissions();
    }
  } catch (error) {
    console.error('Error in handleInstall:', error);
  }
}

/**
 * Capture the active tab as a manual save, bypassing the blocklist.
 * Shared by context menu and keyboard shortcut handlers.
 */
async function captureActiveTab(): Promise<boolean> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.url || (!tab.url.startsWith('http://') && !tab.url.startsWith('https://'))) {
    return false;
  }
  const url = new URL(tab.url);
  const timestamp = Date.now();
  return saveManualCapture(tab.url, tab.title || '', url.hostname, undefined, timestamp, await readPageDescription(tab.id, tab.url));
}

/**
 * Handle context menu click — save the target page or link URL.
 */
export async function handleContextMenuClick(
  info: Menus.OnClickData,
  tab?: Tabs.Tab
): Promise<void> {
  try {
    const selection = info.menuItemId === 'save-passage-to-second-brain';
    const targetUrl = selection ? (info.frameUrl || info.pageUrl) : (info.linkUrl || info.pageUrl);
    if (!targetUrl || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
      return;
    }
    const url = new URL(targetUrl);
    const text = selection ? info.selectionText?.trim().slice(0, SAVED_PASSAGE_LIMIT).trimEnd() : undefined;
    if (selection && (!text || url.username || url.password)) return;
    const pageTitle = selection ? targetUrl === info.pageUrl : !info.linkUrl;
    const title = (pageTitle ? tab?.title : '') || '';
    const timestamp = Date.now();
    const description = pageTitle ? await readPageDescription(tab?.id, targetUrl) : undefined;
    if (await saveManualCapture(targetUrl, title, url.hostname, text, timestamp, description)) {
      logger.info({ source: 'context-menu' }, 'manual capture saved');
    }
  } catch (error) {
    logger.error({ error: String(error) }, 'error in handleContextMenuClick');
  }
}

/**
 * Handle keyboard shortcut command.
 */
export async function handleCommand(command: string): Promise<void> {
  if (command !== 'save-current-page') return;
  try {
    const saved = await captureActiveTab();
    if (saved) {
      logger.info({ source: 'keyboard-shortcut' }, 'manual capture saved');
    }
  } catch (error) {
    logger.error({ error: String(error) }, 'error in handleCommand');
  }
}

/**
 * Return a read-only capture snapshot for extension callers.
 */
export const handleGetCaptures = exportBrowserCaptures;

/**
 * Service worker entrypoint
 * CRITICAL: All event listeners MUST be registered synchronously at top level
 */
export default defineBackground(() => {
  console.log('Second Brain Capture: service worker initialized');

  // Register all event listeners synchronously
  function handleBeforeNavigate(details: WebNavigation.OnBeforeNavigateDetailsType) {
    if (details.frameId === 0) void cancelTracking(details.tabId);
  }
  function registerNavigationListeners() {
    const navigation = browser.webNavigation;
    if (!navigation || navigation.onCompleted.hasListener(handlePageLoad)) return;
    navigation.onCompleted.addListener(handlePageLoad);
    navigation.onBeforeNavigate.addListener(handleBeforeNavigate);
  }
  registerNavigationListeners();
  registerReplayReminderClicks();
  browser.permissions.onAdded.addListener(() => {
    registerNavigationListeners();
    registerReplayReminderClicks();
  });
  const reportReminderError = (error: unknown) =>
    logger.error({ error: String(error) }, 'replay reminder failed');
  const reportCaptureSettingError = (error: unknown) =>
    logger.error({ error: String(error) }, 'capture setting update failed');
  const checkReminder = () => { void remindWhenReplayIsReady().catch(reportReminderError); };
  browser.permissions.onRemoved.addListener(({ permissions }) => {
    if (permissions?.includes('notifications')) {
      void disableReplayReminders().catch(reportReminderError);
    }
    if (AUTOMATIC_CAPTURE_PERMISSIONS.permissions.some(permission => permissions?.includes(permission))) {
      void stopCaptureIfPermissionsAreMissing().catch(reportCaptureSettingError);
    }
  });
  browser.tabs.onActivated.addListener(handleTabActivated);
  browser.tabs.onRemoved.addListener(handleTabRemoved);
  browser.runtime.onInstalled.addListener(handleInstall);
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.automaticCapture?.newValue === false) {
      void releaseInactiveCapturePermissions().catch(reportCaptureSettingError);
    }
    const removalPending = hasDayRemovalChange(changes, 'pending');
    if (hasNewPendingCaptures(changes) || removalPending) void syncCaptures();
    if (hasDayRemovalChange(changes)) void clearRemovedReplayReminder(changes).catch(reportReminderError);
    if (changes[REPLAY_REMINDERS_KEY]?.newValue === true) checkReminder();
    if (isComebackChange(changes)) void showComebackBadge().catch(() => {});
  });
  browser.windows.onFocusChanged.addListener(async (windowId) => {
    await saveStorage({ dwellTimestamps: {} });
    if (windowId === browser.windows.WINDOW_ID_NONE) return;
    const [tab] = await browser.tabs.query({ active: true, windowId });
    if (tab?.id !== undefined) await handleTabActivated({ tabId: tab.id, windowId });
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'sync-captures') {
      void syncCaptures();
      checkReminder();
      // Also catches the date changing while the browser stays open.
      void showComebackBadge().catch(() => {});
    }
  });
  void browser.alarms.create('sync-captures', { periodInMinutes: 5 });
  void syncCaptures();
  checkReminder();
  void showComebackBadge().catch(() => {});

  // Context menu click handler (menu items registered in handleInstall)
  browser.contextMenus.onClicked.addListener(handleContextMenuClick);

  // Keyboard shortcut handler
  browser.commands.onCommand.addListener(handleCommand);

  // Handle requests from the popup. Only the extension can initiate native messaging.
  browser.runtime.onMessage.addListener(async (message: unknown) => {
    if ((message as { action?: string })?.action === 'syncCaptures') {
      return { success: await syncCaptures(true) };
    }
    if ((message as { action?: string })?.action === 'getCaptures') {
      try {
        return await handleGetCaptures();
      } catch (err) {
        console.error('Error handling getCaptures:', err);
        return { error: String(err) };
      }
    }
  });

});
