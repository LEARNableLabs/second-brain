import browser from 'webextension-polyfill';
import { getTodayCount, saveStorage, loadStorage, saveManualCapture, setAutomaticCapture } from '../../components/storage';
import { addToBlocklist, loadBlocklist, isBlocked } from '../../components/blocklist';
import { PASSAGE_SYNC_CONFLICT, PASSAGE_SYNC_UNSUPPORTED } from '../../components/native-sync';
import { AUTOMATIC_CAPTURE_PERMISSIONS } from '../../components/types';
import { captureDate } from '../../components/capture-store';
import { readPageDescription } from '../../components/page-description';
import { dueComeback } from '../../components/comeback';
import { pageTitle } from '../../components/shorts';

function syncIssue(error?: string, connected = true): string {
  if (error === PASSAGE_SYNC_CONFLICT || error === PASSAGE_SYNC_UNSUPPORTED) return error;
  // Most people never install the companion, so a missing one is not a problem to report.
  if (!connected) return 'Your pages are saved in this browser.';
  return 'Saved in browser. Local sync unavailable. Open Desktop companion setup to check the connection.';
}

/**
 * Format elapsed time into human-readable string
 * "just now" (<60s), "N min ago", "Nh ago", "yesterday" (24h+)
 */
export function formatTimeAgo(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);

  if (seconds < 60) {
    return 'just now';
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }

  return 'yesterday';
}

/**
 * Show toast notification for 3 seconds
 */
export function showToast(message: string): void {
  const toast = document.getElementById('toast');
  if (!toast) return;

  toast.textContent = message;
  toast.classList.add('visible');

  setTimeout(() => {
    toast.classList.remove('visible');
  }, 3000);
}

/**
 * Update pause UI state (toggle label, banner, stats dimming)
 */
export function updateCaptureUI(enabled: boolean): void {
  document.getElementById('pauseBanner')?.classList.toggle('visible', !enabled);
}

/**
 * Initialize popup UI
 */
export async function initPopup(): Promise<void> {
  // Load pause state
  const storage = await loadStorage();
  const captureError = document.getElementById('captureError');
  const session = await chrome.storage.session?.get('captureWriteFailed').catch(() => undefined);
  if (captureError && session?.captureWriteFailed) captureError.hidden = false;
  const syncStatus = document.getElementById('syncStatus');
  if (syncStatus) syncStatus.textContent = storage.syncError
    ? syncIssue(storage.syncError, Boolean(storage.lastExportTimestamp))
    : storage.lastExportTimestamp ? `Synced ${formatTimeAgo(Date.now() - storage.lastExportTimestamp)}`
    : 'Your pages are saved in this browser.';
  const syncNow = document.getElementById('syncButton');
  if (syncNow) syncNow.hidden = !storage.lastExportTimestamp;

  // Set toggle state
  const pauseToggle = document.getElementById('pauseToggle') as HTMLInputElement;
  if (pauseToggle) {
    pauseToggle.checked = storage.automaticCapture
      && await browser.permissions.contains(AUTOMATIC_CAPTURE_PERMISSIONS).catch(() => false);
    updateCaptureUI(pauseToggle.checked);
  }

  // Load today's count and last capture timestamp
  let todayCount = 0;
  try {
    todayCount = await getTodayCount();
  } catch {
    if (captureError) {
      captureError.textContent = 'Could not open browser captures.';
      captureError.hidden = false;
    }
  }
  showShortButton(todayCount, await latestDay());
  const lastTimestamp = storage.lastCaptureTimestamp;

  // Update stats or show empty state
  const statsSection = document.getElementById('statsSection');
  const emptyState = document.getElementById('emptyState');
  const todayCountEl = document.getElementById('todayCount');
  const lastCaptureEl = document.getElementById('lastCapture');

  if (todayCount === 0) {
    // Show empty state
    if (statsSection) statsSection.style.display = 'none';
    if (emptyState) emptyState.classList.add('visible');
  } else {
    // Show stats
    if (statsSection) statsSection.style.display = 'grid';
    if (emptyState) emptyState.classList.remove('visible');

    if (todayCountEl) todayCountEl.textContent = String(todayCount);

    if (lastCaptureEl && lastTimestamp > 0) {
      const elapsed = Date.now() - lastTimestamp;
      lastCaptureEl.textContent = formatTimeAgo(elapsed);
    }
  }

  // Get current tab for block button
  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const currentTab = tabs[0];

    if (currentTab && currentTab.url && (currentTab.url.startsWith('http://') || currentTab.url.startsWith('https://'))) {
      const url = new URL(currentTab.url);
      const domain = url.hostname;
      const skiplist = await loadBlocklist();
      const alreadySkipped = isBlocked(domain, skiplist);

      // Save button — works on any http(s) page, including blocked domains
      const saveButton = document.getElementById('saveButton') as HTMLButtonElement;
      if (saveButton) {
        saveButton.dataset.url = currentTab.url;
        saveButton.dataset.title = currentTab.title || '';
        saveButton.dataset.domain = domain;
        if (currentTab.id !== undefined) saveButton.dataset.tabId = String(currentTab.id);
      }
      const pageName = document.getElementById('pageName');
      if (pageName) pageName.textContent = currentTab.title || domain;
      const today = await browser.storage.local.get(`captures:${captureDate()}`).catch(() => ({}));
      const already = (today as Record<string, { url: string; source: string }[]>)[`captures:${captureDate()}`]
        ?.some(entry => entry.url === currentTab.url && entry.source === 'manual');
      if (saveButton && already) {
        saveButton.textContent = '✓ Saved today';
        saveButton.classList.add('saved');
        saveButton.disabled = true;
      }

      const blockButton = document.getElementById('blockButton') as HTMLButtonElement;
      if (blockButton) {
        if (alreadySkipped) {
          blockButton.textContent = `Never saved automatically: ${domain}`;
          blockButton.disabled = true;
          blockButton.classList.add('already-skipped');
        } else {
          blockButton.textContent = `Never save automatically: ${domain}`;
          blockButton.disabled = false;
          blockButton.dataset.domain = domain;
        }
      }
    } else {
      // Non-http page (chrome://, about://, etc.) — hide both buttons
      const saveButton = document.getElementById('saveButton') as HTMLButtonElement;
      if (saveButton) {
        saveButton.style.display = 'none';
      }
      const pageName = document.getElementById('pageName');
      if (pageName) pageName.textContent = 'Open a web page to save it.';
      const blockButton = document.getElementById('blockButton') as HTMLButtonElement;
      if (blockButton) {
        blockButton.style.display = 'none';
      }
    }
  } catch (error) {
    // T-01-11: Disable block button if URL parsing fails
    console.error('Failed to get current tab URL:', error);
    const blockButton = document.getElementById('blockButton') as HTMLButtonElement;
    if (blockButton) {
      blockButton.textContent = 'Never save this site automatically';
      blockButton.disabled = true;
    }
  }

  await showComeback();
  // Attach event listeners
  attachEventListeners();
}

/** An older page due for a second look, which the toolbar badge points to. */
async function showComeback(): Promise<void> {
  const found = await dueComeback().catch(() => undefined);
  const section = document.getElementById('comeback');
  if (!section || !found) return;
  document.getElementById('comebackAge')!.textContent = `Quiz on an older save · ${found.days === 1 ? 'yesterday' : `${found.days} days ago`}`;
  document.getElementById('comebackTitle')!.textContent = pageTitle(found.capture);
  document.getElementById('comebackButton')!.addEventListener('click', async () => {
    const search = new URLSearchParams({ date: found.date, page: found.capture.url });
    try { await browser.tabs.create({ url: `${browser.runtime.getURL('home.html')}?${search}` }); }
    catch { showToast('Could not open Second Brain.'); }
  });
  section.hidden = false;
}

/** The most recent earlier day with pages, so returning readers see their own short rather than the sample. */
async function latestDay(): Promise<string | undefined> {
  const state = await browser.storage.local.get().catch(() => ({})) as Record<string, unknown>;
  return Object.entries(state).filter(([key, value]) => key.startsWith('captures:') && Array.isArray(value) && value.length)
    .map(([key]) => key.slice('captures:'.length)).filter(date => date < captureDate()).sort().at(-1);
}

/** Before the first save of the day, play the latest day, or the sample for someone new. */
function showShortButton(pagesToday: number, earlier?: string): void {
  const button = document.getElementById('shortButton');
  if (!button) return;
  const date = pagesToday ? captureDate() : earlier;
  button.dataset.sample = String(!date);
  button.dataset.date = date ?? '';
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  const name = !date ? '' : date === captureDate() ? 'today’s' : date === captureDate(yesterday) ? 'yesterday’s' : 'your last';
  button.textContent = date ? `▶ Play ${name} recap` : '▶ See an example recap';
  button.title = 'A slideshow of under a minute about the pages you saved';
}

/**
 * Attach event listeners to interactive elements
 */
function attachEventListeners(): void {
  const openHome = async (search = '') => {
    try {
      await browser.tabs.create({ url: browser.runtime.getURL('home.html') + search });
    } catch {
      showToast('Could not open Second Brain.');
    }
  };
  document.getElementById('dashboardButton')?.addEventListener('click', () => { void openHome(); });
  document.getElementById('shortButton')?.addEventListener('click', event => {
    const sample = (event.currentTarget as HTMLElement).dataset.sample === 'true';
    void openHome(sample ? '?sample=1' : `?date=${(event.currentTarget as HTMLElement).dataset.date || captureDate()}&play=1`);
  });

  const replayButton = document.getElementById('replayButton');
  let savedDate: string | undefined;
  replayButton?.addEventListener('click', async () => {
    try {
      const url = new URL(browser.runtime.getURL('replay.html'));
      if (savedDate) url.searchParams.set('date', savedDate);
      await browser.tabs.create({ url: url.href });
    } catch {
      showToast('Could not open Daily Replay.');
    }
  });

  document.getElementById('sampleReplayButton')?.addEventListener('click', async () => {
    try {
      await browser.tabs.create({ url: browser.runtime.getURL('replay.html') + '?sample=1' });
    } catch {
      showToast('Could not open the sample replay.');
    }
  });

  document.getElementById('desktopSetupButton')?.addEventListener('click', async () => {
    try {
      await browser.tabs.create({ url: browser.runtime.getURL('companion-setup.html') });
    } catch {
      showToast('Could not open desktop companion setup.');
    }
  });

  document.getElementById('privacyLink')?.addEventListener('click', async event => {
    event.preventDefault();
    try {
      await browser.tabs.create({ url: browser.runtime.getURL('privacy.html') });
    } catch {
      showToast('Could not open the privacy policy.');
    }
  });

  // Pause toggle
  const pauseToggle = document.getElementById('pauseToggle') as HTMLInputElement;
  if (pauseToggle) {
    pauseToggle.addEventListener('change', async (e) => {
      const target = e.target as HTMLInputElement;
      const enabled = target.checked;
      target.disabled = true;
      try {
        if (enabled && !await browser.permissions.contains(AUTOMATIC_CAPTURE_PERMISSIONS)) {
          target.checked = false;
          await browser.tabs.create({ url: browser.runtime.getURL('capture-setup.html') });
          return;
        }
        target.checked = await setAutomaticCapture(enabled);
        updateCaptureUI(target.checked);
      } catch {
        target.checked = !enabled;
        showToast('Could not change automatic capture.');
      } finally {
        target.disabled = false;
      }
    });
  }

  // Manual save button
  const saveButton = document.getElementById('saveButton') as HTMLButtonElement;
  if (saveButton) {
    saveButton.addEventListener('click', async () => {
      const url = saveButton.dataset.url;
      const title = saveButton.dataset.title || '';
      const domain = saveButton.dataset.domain || '';
      if (!url) return;

      try {
        const timestamp = Date.now();
        saveButton.disabled = true;
        const { tabId } = saveButton.dataset;
        const description = await readPageDescription(tabId ? Number(tabId) : undefined, url);
        if (!await saveManualCapture(url, title, domain, undefined, timestamp, description)) {
          saveButton.disabled = false;
          showToast('Today was removed. This page was not saved.');
          return;
        }
        const captureError = document.getElementById('captureError');
        if (captureError) captureError.hidden = true;
        saveButton.textContent = '✓ Saved';
        saveButton.classList.add('saved');
        saveButton.disabled = true;
        savedDate = captureDate(new Date(timestamp));
        showToast('Saved. Find it on your dashboard.');
        showShortButton(1);
        document.getElementById('shortButton')?.focus();
        const count = document.getElementById('todayCount');
        if (count) count.textContent = String(await getTodayCount());
        document.getElementById('emptyState')?.classList.remove('visible');
        const stats = document.getElementById('statsSection');
        if (stats) stats.style.display = 'grid';
        const last = document.getElementById('lastCapture');
        if (last) last.textContent = 'just now';
      } catch (error) {
        console.error('Failed to save manually:', error);
        saveButton.disabled = false;
        showToast('Failed to save page');
      }
    });
  }

  // Quick-block button
  const blockButton = document.getElementById('blockButton') as HTMLButtonElement;
  if (blockButton) {
    blockButton.addEventListener('click', async () => {
      const domain = blockButton.dataset.domain;
      if (!domain) return;

      try {
        await addToBlocklist(domain);
        blockButton.disabled = true;
        blockButton.textContent = `Never saved automatically: ${domain}`;
        blockButton.classList.add('already-skipped');
        showToast(`Skipped: ${domain}`);
      } catch (error) {
        console.error('Failed to add to blocklist:', error);
        showToast('Failed to skip site');
      }
    });
  }

  // Edit blocked sites link
  const editLink = document.getElementById('editLink');
  if (editLink) {
    editLink.addEventListener('click', async (e) => {
      e.preventDefault();
      const editor = document.getElementById('skipEditor');
      const input = document.getElementById('skippedDomains') as HTMLTextAreaElement | null;
      if (!editor || !input) return;
      editor.hidden = !editor.hidden;
      if (!editor.hidden) {
        input.value = (await loadBlocklist()).join('\n');
        input.focus();
      }
    });
  }

  document.getElementById('skipEditor')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById('skippedDomains') as HTMLTextAreaElement;
    const error = document.getElementById('skipError')!;
    try {
      const domains = parseSkippedDomains(input.value);
      await saveStorage({ blocklist: domains });
      error.textContent = '';
      document.getElementById('skipEditor')!.hidden = true;
      showToast('Skipped sites updated');
      const button = document.getElementById('blockButton') as HTMLButtonElement | null;
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (button && tab?.url?.startsWith('http')) {
        const domain = new URL(tab.url).hostname;
        const skipped = isBlocked(domain, domains);
        button.dataset.domain = domain;
        button.disabled = skipped;
        button.textContent = `${skipped ? 'Never saved automatically' : 'Never save automatically'}: ${domain}`;
        button.classList.toggle('already-skipped', skipped);
      }
    } catch (err) { error.textContent = (err as Error).message; }
  });

  const syncButton = document.getElementById('syncButton') as HTMLButtonElement | null;
  syncButton?.addEventListener('click', async () => {
    syncButton.disabled = true;
    const status = document.getElementById('syncStatus')!;
    status.textContent = 'Syncing…';
    try {
      const result = await browser.runtime.sendMessage({ action: 'syncCaptures' }) as { success?: boolean };
      status.textContent = result?.success ? 'Synced just now' : syncIssue((await loadStorage()).syncError);
    } catch { status.textContent = syncIssue(); }
    finally { syncButton.disabled = false; }
  });
}

export function parseSkippedDomains(value: string): string[] {
  const domains = value.split(/\r?\n/).map(line => line.trim().toLowerCase()).filter(Boolean);
  for (const domain of domains) {
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(domain)) {
      throw new Error(`Enter a domain without a URL or path: ${domain}`);
    }
  }
  return [...new Set(domains)];
}

// Initialize on load
document.addEventListener('DOMContentLoaded', initPopup);
