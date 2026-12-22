import browser from 'webextension-polyfill';
import { sampleReplay } from '@second-brain/shared/sample-replay';
import type { ReplayBundle, ReplayCapture } from '@second-brain/shared/schemas';
import {
  addTakeaway, captureDate, getReflection, getStoredDays, hasReflectionChange, listReflections, removeCapture, type StoredCapture,
} from '../../components/capture-store';
import { markComebackSeen } from '../../components/comeback';
import { loadDailyReplay } from '../../components/replay';
import { playShort, type ShortAction } from '../../components/shorts-player';
import {
  buildDayShort, buildPageShort, weekPages, excerpt, pageTitle, resurface, searchCaptures, shortLength, siteName, type PageDetail,
} from '../../components/shorts';

const query = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
// Recomputed on every refresh, so a dashboard left open overnight moves on to the new day.
let today = captureDate();
let days: Record<string, StoredCapture[]> = {};
let reflections: Awaited<ReturnType<typeof listReflections>> = [];
let opened = '';
let landed = '';
let request = 0;

export function dayLabel(date: string, now = captureDate()): string {
  const age = Math.round((Date.parse(`${now}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000);
  if (age === 0) return 'Today';
  if (age === 1) return 'Yesterday';
  return new Intl.DateTimeFormat('en', {
    timeZone: 'UTC', weekday: age > 0 && age < 7 ? 'long' : undefined,
    ...(age > 0 && age < 7 ? {} : { day: 'numeric', month: 'short' }),
  }).format(new Date(`${date}T12:00:00Z`));
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text) result.textContent = text;
  return result;
}

const isWeb = (url: string) => /^https?:/iu.test(url);

function reviewLink(date: string, url?: string): string {
  const target = new URLSearchParams({ date });
  if (url) target.set('source', url);
  return `replay.html?${target}`;
}

function playPage(capture: ReplayCapture, detail: PageDetail | undefined, date: string, quiz = false) {
  playShort(buildPageShort(capture, detail, date, quiz), [
    ...(isWeb(capture.url) ? [{ label: 'Open page', href: capture.url, newTab: true }] : []),
  ], { save: text => addTakeaway(date, `What did you learn from “${pageTitle(capture)}”?`, text), onClose: afterShort });
}

/** A stable colour per site makes cards easy to tell apart without loading anything from the web. */
function hue(domain: string): number {
  let value = 0;
  for (const letter of domain) value = (value * 31 + letter.codePointAt(0)!) % 360;
  return value;
}

async function removePage(capture: ReplayCapture, date: string) {
  const undo = await removeCapture(date, capture.url).catch(() => undefined);
  const notice = $('notice');
  if (!undo) { notice.textContent = 'Could not remove this page.'; notice.hidden = false; return; }
  const button = node('button', '', 'Undo');
  button.type = 'button';
  button.addEventListener('click', async () => {
    const restored = await undo().catch(() => false);
    await refresh();
    if (search.value.trim()) { dayStale = true; showResults(); } else await openDay(opened);
    notice.replaceChildren(node('span', '', restored ? 'Put back.' : 'Could not put this page back. It may have been removed again, or its day was removed.'));
    // Return to the restored card so keyboard readers keep their place.
    Array.from(document.querySelectorAll<HTMLElement>('.card .remove')).find(item => item.dataset.url === capture.url)?.focus();
    setTimeout(() => { if (!notice.querySelector('button')) notice.hidden = true; }, 3000);
  });
  notice.replaceChildren(node('span', '', `Removed “${excerpt(pageTitle(capture), 60)}”.`), button);
  notice.hidden = false;
  button.focus();
}

/** Pages already copied to the desktop companion are removed with their day, which clears both copies. */
const removable = (date: string, url: string) => days[date]?.some(entry => entry.url === url && !entry.acknowledged);

function card(capture: ReplayCapture, detail: PageDetail | undefined, date: string, showDate = false): HTMLLIElement {
  const item = node('li', 'card');
  const name = siteName(capture.domain);
  const top = node('div', 'card-top');
  const tile = node('span', 'tile', name.charAt(0).toUpperCase() || '•');
  tile.style.setProperty('--hue', String(hue(name)));
  tile.setAttribute('aria-hidden', 'true');
  top.append(tile, node('span', 'site', showDate ? `${name} · ${dayLabel(date)}` : name));
  const title = node('h3');
  if (isWeb(capture.url)) {
    const link = node('a', '', pageTitle(capture));
    link.href = capture.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    title.append(link);
  } else title.textContent = pageTitle(capture);
  item.append(top, title);
  if (detail?.passage) item.append(node('blockquote', '', excerpt(detail.passage, 260)));
  else if (detail?.description) item.append(node('p', 'description', excerpt(detail.description, 200)));
  const actions = node('div', 'card-actions');
  const play = node('button', '', '▶ Play recap');
  play.type = 'button';
  play.setAttribute('aria-label', `Play a recap of ${pageTitle(capture)}`);
  play.addEventListener('click', () => playPage(capture, detail, date));
  // Saving, watching and keeping one line is the whole loop. The older study page stays out of the way.
  actions.append(play);
  if (removable(date, capture.url)) {
    const remove = node('button', 'remove', 'Remove');
    remove.type = 'button';
    remove.dataset.url = capture.url;
    remove.setAttribute('aria-label', `Remove ${pageTitle(capture)}`);
    remove.addEventListener('click', () => { void removePage(capture, date); });
    actions.append(remove);
  }
  item.append(actions);
  return item;
}

const detailOf = (capture: StoredCapture): PageDetail => ({ passage: capture.passage?.text, description: capture.description });

function playSample() {
  const short = buildDayShort(sampleReplay, new Map(), 'A sample day');
  short.scenes[0] = { ...short.scenes[0], eyebrow: 'Example recap · not your pages' };
  playShort(short, [
    { label: 'See a longer lesson (5 min)', href: 'replay.html?sample=1&play=1' },
    { label: 'Close', run: () => document.querySelector<HTMLDialogElement>('.short-dialog')?.close() },
  ], { onClose: afterShort });
}

const WEEK_PAGES = 6;

function playWeek() {
  const pages = weekPages(days, today);
  if (pages.length < 2) return;
  const captures = pages.map(({ capture }) => capture);
  const bundle = { format: 'second-brain-replay', version: 1, date: today, captures } as ReplayBundle;
  const short = buildDayShort(bundle, new Map(captures.map(capture => [capture.url, detailOf(capture)])), 'Your past week', WEEK_PAGES);
  playShort(short, [], { save: text => addTakeaway(today, 'What will you keep from this week?', text), onClose: afterShort });
}

function renderWeek() {
  const count = weekPages(days, today).length;
  const button = $('play-week');
  // Only worth offering when the week holds more than the day on screen.
  button.hidden = count < 2 || count <= (days[opened]?.filter(capture => capture.source === 'manual').length ?? 0);
  button.textContent = `▶ Your past week · ${count} saved ${count === 1 ? 'page' : 'pages'}`;
}

function renderDays() {
  const list = $('days');
  const recent = [...new Set([...Object.keys(days).filter(date => days[date].length), ...(opened ? [opened] : []), today])]
    .sort().reverse().slice(0, 7);
  const picker = node('input');
  picker.type = 'date';
  picker.max = today;
  picker.value = opened;
  picker.setAttribute('aria-label', 'Choose another date');
  picker.addEventListener('change', () => { if (picker.value) void openDay(picker.value); });
  list.replaceChildren(...recent.map(date => {
    const button = node('button', '', dayLabel(date));
    button.type = 'button';
    // Count what the reader chose, matching the week and the day's short. Automatic saves count only on days without any.
    const chosen = days[date]?.filter(capture => capture.source === 'manual').length || days[date]?.length;
    if (chosen) button.append(node('small', '', String(chosen)));
    button.setAttribute('aria-pressed', String(date === opened));
    button.addEventListener('click', () => { void openDay(date); });
    return button;
  }), picker);
  list.hidden = false;
}

function renderResurfaced() {
  const section = $('resurfaced');
  const found = resurface(days, today);
  section.hidden = !found || found.date === opened || (opened !== today && opened !== landed);
  if (!found || section.hidden) return;
  const { capture, date, days: age } = found;
  const play = node('button', '', '▶ Quick quiz');
  play.type = 'button';
  play.addEventListener('click', () => { void markComebackSeen(capture.url); playPage(capture, detailOf(capture), date, true); });
  const words = node('p');
  words.append(node('b', '', `Do you remember this? Saved ${age === 1 ? 'yesterday' : `${age} days ago`}`), node('span', '', pageTitle(capture)));
  section.replaceChildren(words, play);
}

async function renderTakeaway(date: string) {
  const reflection = await getReflection(date).catch(() => undefined);
  if (opened !== date) return;
  $('takeaway').hidden = !reflection;
  if (!reflection) return;
  // The note matters more than the form question it answered.
  $('takeaway-prompt').hidden = true;
  $('takeaway-text').textContent = reflection.text;
  $<HTMLAnchorElement>('takeaway-edit').href = `${reviewLink(date)}#reflection-heading`;
}

/** Pages saved while a short was playing appear when it closes. Otherwise the cards stay put, so focus returns to the button that opened it. */
let stale = false;
/** The day view needs a fresh render once an active search is cleared. */
let dayStale = false;
async function afterShort() {
  await refresh();
  if (stale) {
    stale = false;
    if (search.value.trim()) { dayStale = true; showResults(); }
    else await openDay(opened);
  } else {
    if (search.value.trim()) showResults();
    await renderTakeaway(opened);
  }
}

async function openDay(date: string, play = false) {
  const id = ++request;
  opened = date;
  dayStale = false;
  if (!$('notice').querySelector('button:focus')) $('notice').hidden = true;
  renderDays();
  $('welcome').hidden = true;
  $('status').textContent = 'Opening your day…';
  let bundle: ReplayBundle | undefined;
  let passages: { url: string; text: string }[] = [];
  let hasVideo = false;
  let problem = '';
  try {
    const result = await loadDailyReplay(date);
    bundle = result.bundle;
    passages = result.passages ?? [];
    hasVideo = Boolean(result.video);
    if (result.removal) problem = 'You removed this day.';
  } catch {
    problem = 'Could not open this day. Try again.';
  }
  if (id !== request) return;
  $('day').hidden = !bundle;
  // A day whose pages were all removed can still hold a note; show it on its own.
  if (!bundle) for (const part of Array.from(document.querySelectorAll<HTMLElement>('#resurfaced, #saved-section, #visited-section'))) part.hidden = true;
  document.querySelector<HTMLElement>('#day .hero')!.hidden = !bundle;
  if (!bundle) {
    // Someone with a saved note has used the extension, even if every page is gone.
    const firstUse = !Object.values(days).some(entries => entries.length) && !reflections.length;
    $('welcome').hidden = !firstUse;
    $('status').textContent = problem || (firstUse ? '' : date === today
      ? 'Nothing saved yet today. Save a page from the toolbar, or pick an earlier day.' : 'Nothing saved on this day.');
    if (!problem && !firstUse) {
      $('day').hidden = false;
      await renderTakeaway(date);
      if (id === request && $('takeaway').hidden) $('day').hidden = true;
    }
    return;
  }
  $('status').textContent = '';
  const details = new Map<string, PageDetail>((days[date] ?? []).map(capture => [capture.url, detailOf(capture)]));
  for (const { url, text } of passages) details.set(url, { ...details.get(url), passage: text });
  const label = dayLabel(date);
  const short = buildDayShort(bundle, details, label);
  const start = () => playShort(short, [
    ...(short.focus && isWeb(short.focus.url) ? [{ label: 'Open page', href: short.focus.url, newTab: true } satisfies ShortAction] : []),
  ], {
    save: text => addTakeaway(date, 'Anything worth keeping from this day?', text), onClose: afterShort,
  });
  const saved = bundle.captures.filter(capture => capture.source === 'manual').reverse();
  const visited = bundle.captures.filter(capture => capture.source !== 'manual').reverse();
  $('day-heading').textContent = bundle.lesson ? bundle.lesson.topic : label;
  $('day-summary').textContent = bundle.lesson ? excerpt(bundle.lesson.why, 180)
    : `${saved.length} ${saved.length === 1 ? 'page' : 'pages'} you saved${visited.length ? `, ${visited.length} saved automatically` : ''}.`;
  const playButton = $('play-day');
  playButton.textContent = `▶ Play ${date === today ? 'today’s' : 'this'} recap · ${shortLength(short)}`;
  playButton.onclick = start;
  const poster = $('poster');
  poster.querySelector('.poster-label')!.textContent = excerpt(bundle.lesson?.topic ?? pageTitle(short.focus ?? bundle.captures[0]), 60);
  poster.onclick = start;
  const video = $<HTMLAnchorElement>('long-video');
  video.hidden = !hasVideo;
  video.href = `${reviewLink(date)}&play=1`;
  $<HTMLAnchorElement>('replay-link').href = reviewLink(date);
  for (const [captures, name] of [[saved, 'saved'], [visited, 'visited']] as const) {
    $(`${name}-section`).hidden = !captures.length;
    $(name).replaceChildren(...captures.map(capture => card(capture, details.get(capture.url), date)));
  }
  $('visited-heading').textContent = `Saved automatically (${visited.length})`;
  $<HTMLDetailsElement>('visited-section').open = !saved.length;
  await renderTakeaway(date);
  if (id !== request) return;
  renderResurfaced();
  renderWeek();
  if (play) start();
}

const search = $<HTMLInputElement>('search');
function showResults() {
  const text = search.value.trim();
  $('results').hidden = !text;
  $('day-view').hidden = Boolean(text);
  if (!text) {
    if (dayStale) { dayStale = false; void openDay(opened); }
    return;
  }
  const hits = searchCaptures(days, text);
  const fold = (value: string) => value.toLowerCase();
  const notes = reflections.filter(note => fold(`${note.prompt} ${note.text}`).includes(fold(text)));
  const total = hits.length + notes.length;
  $('results-heading').textContent = total
    ? `${total} ${total === 1 ? 'result' : 'results'} for “${text}”` : `Nothing saved matches “${text}”`;
  const noteCards = notes.slice(0, 20).map(note => {
    const item = node('li', 'card note');
    const open = node('button', '', `Open ${dayLabel(note.date)}`);
    open.type = 'button';
    open.addEventListener('click', () => { dayStale = false; search.value = ''; showResults(); void openDay(note.date); });
    const actions = node('div', 'card-actions');
    actions.append(open);
    item.append(node('span', 'site', `Your takeaway · ${dayLabel(note.date)}`), node('blockquote', '', excerpt(note.text, 260)), actions);
    return item;
  });
  $('result-list').replaceChildren(...noteCards, ...hits.slice(0, 60).map(({ capture, date }) => card(capture, detailOf(capture), date, true)));
}
search.addEventListener('input', showResults);
// A new search usually replaces the last one.
let justFocused = false;
search.addEventListener('focus', () => { search.select(); justFocused = true; });
// The click that focused the box would otherwise undo the selection.
search.addEventListener('mouseup', event => { if (justFocused) event.preventDefault(); justFocused = false; });
search.addEventListener('keydown', event => {
  if (event.key === 'Escape' && search.value) { search.value = ''; showResults(); }
});
document.addEventListener('keydown', event => {
  if (event.key === '/' && !(event.target as Element).closest('input, textarea, dialog')) { event.preventDefault(); search.focus(); }
});
$('play-sample').addEventListener('click', playSample);
$('play-week').addEventListener('click', playWeek);

async function refresh() {
  today = captureDate();
  [days, reflections] = await Promise.all([getStoredDays().catch(() => ({})), listReflections().catch(() => [])]);
}

async function start() {
  // Listen before the first read, so a page saved while the dashboard loads is not missed.
  browser.storage.onChanged.addListener(onStorageChange);
  await refresh();
  const requested = query.get('date');
  const latest = Object.keys(days).filter(date => days[date].length).sort().at(-1);
  landed = latest ?? today;
  await openDay(requested && /^\d{4}-\d{2}-\d{2}$/u.test(requested) ? requested : latest ?? today, query.get('play') === '1');
  if (query.get('sample') === '1') playSample();
  if (query.get('week') === '1') playWeek();
  const page = query.get('page');
  const asked = page && days[opened]?.find(capture => capture.url === page);
  if (asked) { void markComebackSeen(asked.url); playPage(asked, detailOf(asked), opened, true); }
  started = true;
  // Catch up on anything saved while the first day was loading.
  if (changedWhileLoading) {
    changedWhileLoading = false;
    onStorageChange({ 'captures:': {} }, 'local');
  }
}

let started = false;
let changedWhileLoading = false;
function onStorageChange(changes: Record<string, unknown>, area: string) {
  if (area !== 'local' || !(hasReflectionChange(changes)
    || Object.keys(changes).some(key => key.startsWith('captures:') || key.startsWith('removedDay:')))) return;
  // Before the first day opens, note the change; start() catches up once it is done.
  if (!started) { changedWhileLoading = true; return; }
  // Leave a playing short alone. The page catches up when it closes or reopens.
  if (document.querySelector('.short-dialog')) {
    stale ||= Object.keys(changes).some(key => key.startsWith('captures:') || key.startsWith('removedDay:'));
    return;
  }
  void refresh().then(() => {
    if (search.value.trim()) { dayStale = true; showResults(); }
    else void openDay(opened);
  });
}

// A dashboard left open overnight moves to the new day when it comes back into view.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !started || captureDate() === today) return;
  void refresh().then(() => {
    if (search.value.trim()) { dayStale = true; showResults(); }
    else void openDay(opened);
  });
});

void start();
