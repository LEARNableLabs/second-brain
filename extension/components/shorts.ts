import { chooseReviewSource, rankReviewSources, type FocusedLesson, type ReplayBundle, type ReplayCapture } from '@second-brain/shared/schemas';

export interface PageDetail { passage?: string; description?: string }

export interface ShortScene {
  kind: 'intro' | 'page' | 'idea' | 'question' | 'answer' | 'end';
  eyebrow: string;
  title: string;
  body?: string;
  quote?: boolean;
  domain?: string;
  /** A small aside shown under the buttons, kept apart from what the scene asks. */
  tip?: string;
  speech: string;
  seconds: number;
}
export interface Short { title: string; date: string; scenes: ShortScene[]; pages: number; focus?: ReplayCapture }

const THINKING_SECONDS = 5;
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

export function pageTitle(capture: Pick<ReplayCapture, 'title' | 'domain' | 'url'>): string {
  return capture.title.replace(/\s+/gu, ' ').trim() || capture.domain || capture.url;
}

export function siteName(domain: string): string {
  return domain.replace(/^www\./u, '');
}

/** Keep whole sentences where they fit, so a caption never ends mid-thought without saying so. */
export function excerpt(text: string, limit: number): string {
  const clean = text.replace(/\s+/gu, ' ').trim();
  if (clean.length <= limit) return clean;
  let kept = '';
  for (const { segment } of sentences.segment(clean)) {
    if ((kept + segment).trimEnd().length > limit) break;
    kept += segment;
  }
  if (kept.trim().length >= 40) return kept.trim();
  return clean.slice(0, limit - 1).replace(/\s+\S*$/u, '') + '…';
}

function scene(fields: Omit<ShortScene, 'seconds'>, extra = 0): ShortScene {
  const words = fields.speech.split(/\s+/u).length;
  return { ...fields, seconds: Math.max(3, Math.round(words / 2.5 * 10) / 10 + 0.8) + extra };
}

const spoken = (text: string) => /[.!?…]["”]?$/u.test(text) ? text : `${text}.`;

function question(title: string): string {
  return `What do you remember about “${title}”?`;
}

function lessonScenes(lesson: FocusedLesson): ShortScene[] {
  const idea = excerpt(lesson.idea, 230);
  const answer = excerpt(lesson.answer, 230);
  return [
    scene({ kind: 'idea', eyebrow: 'One idea to keep', title: lesson.topic, body: idea, speech: `${spoken(lesson.topic)} ${idea}` }),
    ...(lesson.example ? [scene({
      kind: 'idea' as const, eyebrow: 'For example', title: 'See it in action', body: excerpt(lesson.example, 230), speech: excerpt(lesson.example, 230),
    })] : []),
    scene({ kind: 'question', eyebrow: 'Your turn', title: lesson.question, speech: lesson.question }, THINKING_SECONDS),
    scene({ kind: 'answer', eyebrow: 'The answer', title: answer, speech: answer }),
  ];
}

function pageScene(capture: ReplayCapture, detail: PageDetail | undefined, eyebrow: string): ShortScene {
  const title = excerpt(pageTitle(capture), 90);
  const text = detail?.passage ?? detail?.description;
  const body = text && excerpt(text, 220);
  return scene({
    kind: 'page', eyebrow, title, domain: siteName(capture.domain), body, quote: Boolean(detail?.passage),
    speech: body ? `${spoken(title)} ${body}` : `${title}, from ${siteName(capture.domain)}.`,
  });
}

/** A day becomes one short: what you saw, one thing to recall, and where to go next. */
export function buildDayShort(bundle: ReplayBundle, details: ReadonlyMap<string, PageDetail>, dayName: string, most = 3): Short {
  const { captures, lesson } = bundle;
  const sites = new Set(captures.map(capture => siteName(capture.domain))).size;
  const pages = captures.length === 1 ? 'One page' : `${captures.length} pages`;
  const ranked = rankReviewSources(captures);
  const informative = (capture: ReplayCapture) => Number(Boolean(details.get(capture.url)?.passage)) * 2
    + Number(Boolean(details.get(capture.url)?.description));
  // Sorting is stable, so pages with nothing to show keep the saved-first order.
  // Pages the reader chose come first; automatic ones fill in only on a day with nothing saved by hand.
  const chosen = ranked.some(capture => capture.source === 'manual') ? ranked.filter(capture => capture.source === 'manual') : ranked;
  const featured = chosen.slice().sort((a, b) =>
    Number(b.source === 'manual') - Number(a.source === 'manual') || informative(b) - informative(a)).slice(0, most);
  const focus = lesson ? captures.find(capture => capture.url === lesson.sourceUrl) : featured[0] ?? chooseReviewSource(captures);
  const summary = captures.length === 1 ? 'One page.' : `${pages} from ${sites === 1 ? 'one site' : `${sites} sites`}.`;
  const scenes = [
    scene({ kind: 'intro', eyebrow: 'Your recap', title: dayName, body: summary, speech: `${dayName}. ${summary}` }),
    ...(lesson ? lessonScenes(lesson) : featured.map(capture => pageScene(capture, details.get(capture.url),
      capture.source === 'manual' ? 'You saved' : 'You visited'))),
  ];
  // A quiz on a page shown seconds earlier tests nothing, so the guessing waits until the page comes back.
  scenes.push(endScene(lesson ? undefined : 'In a few days, a number on the Second Brain icon in your toolbar means a quick quiz is ready.'));
  return { title: dayName, date: bundle.date, scenes, pages: captures.length, focus };
}

function recallScenes(capture: ReplayCapture, detail: PageDetail | undefined): ShortScene[] {
  const title = excerpt(pageTitle(capture), 70);
  const text = detail?.passage ?? detail?.description;
  const ask = scene({
    kind: 'question', eyebrow: 'Quick quiz', title: question(title), speech: question(title),
    ...(text ? {} : { body: 'Guess one detail, then open the page to see if you were right.' }),
  }, THINKING_SECONDS);
  if (!text) return [ask];
  const answer = excerpt(text, 220);
  return [ask, scene({ kind: 'answer', eyebrow: detail?.passage ? 'The passage you saved' : 'What the page says', title: answer, speech: answer })];
}

function endScene(next?: string): ShortScene {
  const body = 'Type one thing you want to remember. Save or Done keeps your note.';
  return scene({ kind: 'end', eyebrow: 'That’s it', title: 'Anything worth keeping?', body, ...(next ? { tip: next } : {}),
    speech: next ? `That’s it. ${next}` : 'That’s it. Anything worth keeping?' });
}

/** With `quiz`, the page is held back until the reader has guessed, which is what makes a second look stick. */
export function buildPageShort(capture: ReplayCapture, detail: PageDetail | undefined, date: string, quiz = false): Short {
  // A quiz opens on the question itself: the question already names the page.
  const opening = quiz ? [] : [pageScene(capture, detail, capture.source === 'manual' ? 'You saved' : 'You visited')];
  return { title: pageTitle(capture), date, pages: 1, focus: capture, scenes: [...opening, ...recallScenes(capture, detail), endScene()] };
}

export function shortLength(short: Short): string {
  const seconds = Math.max(5, Math.round(short.scenes.reduce((total, { seconds }) => total + seconds, 0) / 5) * 5);
  return seconds < 60 ? `${seconds} sec` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} min`;
}

const RESURFACE_DAYS = [1, 3, 7, 14, 30, 60, 90];

/** Bring back a page you chose to save, spaced further apart each time. */
export function resurface<T extends ReplayCapture>(days: Record<string, T[]>, today: string): { date: string; days: number; capture: T } | undefined {
  for (const age of RESURFACE_DAYS.slice().reverse()) {
    const day = new Date(`${today}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() - age);
    const date = day.toISOString().slice(0, 10);
    const savedToday = new Set((days[today] ?? []).map(entry => entry.url));
    const capture = days[date]?.filter(entry => entry.source === 'manual' && !savedToday.has(entry.url)).at(-1);
    if (capture) return { date, days: age, capture };
  }
}

function stem(word: string): string {
  for (const ending of ['ings', 'ing', 'ies', 'es', 'ed', 's']) {
    if (word.length - ending.length >= 4 && word.endsWith(ending)) return word.slice(0, -ending.length);
  }
  return word;
}

const STOP_WORDS = new Set(('a an and are about as at be but by for from how i in is it me my of on or that the this to was what when '
  + 'where which who why with one thing article page read saved something want remember know find keep get do does '
  + 'did can could would should have has had you your we our they them there here some any just like '
  + 'more most make makes made much many very also than then into out not no get got lot lots while still even').split(' '));

export interface SearchHit<T> { date: string; capture: T }

/** Words of a guess that also appear in the answer, compared loosely, so a quiz can say how close it came without any AI. */
export function sharedWords(guess: string, answer: string): string[] {
  const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  const split = (value: string) => fold(value).split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2 && !STOP_WORDS.has(word));
  const answerStems = new Set(split(answer).map(stem));
  return [...new Set(split(guess).filter(word => answerStems.has(stem(word))))];
}

export function searchCaptures<T extends ReplayCapture & { description?: string; passage?: { text: string } }>(
  days: Record<string, T[]>, query: string,
): SearchHit<T>[] {
  const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  const words = [...new Set(fold(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
  // People search the way they remember: "that one about traffic and lanes". Small words carry nothing.
  // A rough stem lets "meetings" find "meeting" and "gardening" find "garden".
  const terms = [...new Set(words.filter(word => !STOP_WORDS.has(word) && word.length > 1).map(stem))];
  if (!terms.length) return [];
  const scored: (SearchHit<T> & { score: number; order: number })[] = [];
  for (const date of Object.keys(days).sort().reverse()) {
    for (const capture of days[date].slice().reverse()) {
      const text = fold([capture.title, capture.domain, capture.url, capture.description, capture.passage?.text].filter(Boolean).join(' '));
      const score = terms.filter(term => text.includes(term)).length;
      const named = fold(`${capture.title} ${capture.domain}`);
      // In a longer search, one word that happens to sit in a description is a coincidence, not a match.
      const plausible = score >= 2 || terms.length <= 2 || terms.some(term => named.includes(term));
      if (score && plausible) scored.push({ date, capture, score, order: scored.length });
    }
  }
  // Long descriptions share a stray word with almost anything, so a long search keeps the pages matching
  // several of its words; when none does, it falls back to the closest matches rather than nothing.
  const enough = Math.max(1, Math.ceil(terms.length / 4));
  const best = Math.max(0, ...scored.map(hit => hit.score));
  const floor = best >= enough ? enough : best;
  // A page saved on several days is one result, at its latest save (the scan runs newest first).
  const seen = new Set<string>();
  return scored.filter(hit => hit.score >= floor && !seen.has(hit.capture.url) && Boolean(seen.add(hit.capture.url))).sort((a, b) => b.score - a.score || a.order - b.order).map(({ date, capture }) => ({ date, capture }));
}

/** Pages saved over the last week, newest first, so one save a day still adds up to a short worth watching. */
export function weekPages<T extends ReplayCapture>(days: Record<string, T[]>, today: string): { date: string; capture: T }[] {
  const start = new Date(`${today}T12:00:00Z`);
  // Seven days back, so a page labelled "saved 7 days ago" still belongs to the week.
  start.setUTCDate(start.getUTCDate() - 7);
  const first = start.toISOString().slice(0, 10);
  return Object.keys(days).filter(date => date >= first && date <= today).sort().reverse()
    .flatMap(date => days[date].filter(capture => capture.source === 'manual').slice().reverse().map(capture => ({ date, capture })))
    // A page saved on two days appears once, at its latest save.
    .filter((hit, index, all) => all.findIndex(other => other.capture.url === hit.capture.url) === index);
}
