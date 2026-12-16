import { samplePhoneChapters, sampleReplay, sampleTranscript } from '@second-brain/shared/sample-replay';
import { chooseReviewSource, type ReplayCapture as RecapCapture, type ReplayChapter } from '@second-brain/shared/schemas';
import { escapeHtml, renderVideoChapters, videoChapterScript } from './video-chapters.js';
export type { ReplayCapture as RecapCapture } from '@second-brain/shared/schemas';

export interface ReplayLesson {
  topic: string;
  source: RecapCapture;
  why: string;
  idea: string;
  example?: string;
  exercise: string;
  question: string;
  answer: string;
}

export function readReplayLesson(markdown: string, captures: RecapCapture[]): ReplayLesson | undefined {
  const lines = markdown.split(/\r?\n/);
  const highlights = lines.findIndex(line => /^## Highlights\s*$/.test(line));
  if (highlights === -1) return;

  const fields = new Map<string, string>();
  let inLesson = false;
  for (const line of lines.slice(highlights + 1)) {
    if (/^#{1,2}\s/.test(line) || (inLesson && /^#{3,6}\s/.test(line))) break;
    if (/^### Deep Dive\s*$/i.test(line)) inLesson = true;
    if (!inLesson) continue;
    const field = line.match(/^[-*]\s+(Topic|Source|Why|Idea|Example|Exercise|Question|Answer):\s*(.+)$/i);
    if (!field) continue;
    const name = field[1].toLowerCase();
    if (fields.has(name)) return;
    fields.set(name, field[2].trim());
  }
  const source = captures.find(capture => capture.url === fields.get('source'));
  const topic = fields.get('topic');
  const why = fields.get('why');
  const idea = fields.get('idea');
  const example = fields.get('example') || undefined;
  const exercise = fields.get('exercise');
  const question = fields.get('question');
  const answer = fields.get('answer');
  if (source && topic && why && idea && exercise && question && answer) {
    return { topic, source, why, idea, example, exercise, question, answer };
  }
}

function sourceName(capture: RecapCapture): string {
  return capture.title.trim() || capture.domain || capture.url;
}

function sourceLink(capture: RecapCapture): string {
  const title = escapeHtml(sourceName(capture));
  try {
    const url = new URL(capture.url);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
      return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${title}</a>`;
    }
  } catch {
    // Older captures can contain malformed URLs. Keep the title readable.
  }
  return title;
}

const styles = `
  :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #12121a; color: #f7f1e8 }
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; padding: clamp(12px, 4vw, 48px) }
  main { width: min(100%, 65rem) }
  .slide {
    overflow-wrap: anywhere; min-height: min(36rem, 75svh); padding: clamp(24px, 7vw, 88px);
    border-radius: 1.6rem; margin-block: 1rem; display: flex; flex-direction: column;
    justify-content: center; border: 1px solid #7f6b87;
    background: radial-gradient(ellipse at 92% 10%, #4a3156, transparent 65%), #24202e;
  }
  .slide[hidden], nav[hidden] { display: none }
  @media (prefers-reduced-motion: no-preference) {
    .slide { animation: slide-in 180ms ease-out }
    @keyframes slide-in { from { opacity: .55; transform: translateY(6px) } }
  }
  .cover { background: radial-gradient(ellipse at 95% 0%, #603e50, transparent 65%), #382347 }
  .cover.with-video { padding: clamp(16px, 5vw, 42px) }
  .cover.with-video h1 { font-size: clamp(2rem, 6vw, 4.25rem) }
  .video-chapters select { color: inherit; font: inherit; max-width: 100%; }
  .sample-video { display: block; width: 100%; max-height: min(54svh, 32rem); margin-top: 1rem; border-radius: .75rem; background: #14111b }
  .cover-actions { display: flex; flex-wrap: wrap; gap: .6rem; margin-block: .75rem }
  #return-to-lesson { align-self: start; margin-top: 1rem }
  .transcript { max-width: 68ch }
  .transcript-chapter { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; margin-top: 1.25rem }
  .transcript-chapter h3 { margin: 0 }
  .transcript-chapter button { font-variant-numeric: tabular-nums }
  .sources { background: radial-gradient(ellipse at 98% 0%, #2d5044, transparent 65%), #1c3430 }
  .visit-row { display: flex; justify-content: space-between; align-items: start; gap: .75rem }
  #back-to-visit-list { margin-top: 1rem }
  #visit-review h3 { margin-top: 0 }
  .recall { background: radial-gradient(ellipse at 98% 0%, #623d32, transparent 65%), #3b2628 }
  .recall-response { display: grid; gap: .4rem; width: min(100%, 36rem); margin-top: 1rem }
  .recall-response textarea { width: 100%; min-height: 6rem; resize: vertical; color: inherit;
    background: #271e23; border: 1px solid #ab8386; border-radius: .65rem; padding: .65rem; font: inherit }
  .eyebrow, small { color: #e0c6dc }
  .eyebrow { font-weight: 600; letter-spacing: .13em; text-transform: uppercase }
  h1, h2 { font-family: Georgia, serif; line-height: 1.02; font-weight: 400; margin: 0 0 .4em }
  h1 { font-size: clamp(3rem, 9vw, 6rem); letter-spacing: -.05em }
  h2 { font-size: clamp(2rem, 6vw, 4.6rem); letter-spacing: -.04em }
  .takeaway { font-size: clamp(1.3rem, 3vw, 2rem); line-height: 1.43; max-width: 33ch; margin: .25em 0 }
  ol { list-style: none; padding: 0; margin: 0 }
  li { padding-block: .75rem; border-top: 1px solid #ffffff38; font-size: 1.15rem }
  li small { display: block; margin-bottom: .2rem }
  a { color: inherit; text-decoration-color: #c1a3c0; text-underline-offset: .2em }
  details { margin-top: 1.2rem }
  summary { cursor: pointer; width: fit-content }
  nav { display: flex; align-items: center; gap: .6rem; justify-content: space-between }
  button { color: inherit; font: inherit; background: #272436; border: 1px solid #7f6b87;
    border-radius: 999px; padding: .55em .9em; min-height: 44px; cursor: pointer }
  button:disabled { opacity: .55; cursor: default }
  :focus-visible { outline: 2px solid #f5ce82; outline-offset: 4px }
`;

const controls = `
  const slides = Array.from(document.querySelectorAll('.slide'));
  const nav = document.querySelector('nav');
  const previous = nav.querySelector('#previous');
  const next = nav.querySelector('#next');
  const position = nav.querySelector('output');
  const video = document.querySelector('.sample-video');
  const answer = document.querySelector('#recall-answer');
  const visits = document.querySelector('#visit-list');
  const visitReview = document.querySelector('#visit-review');
  const visitTitle = document.querySelector('#visit-title');
  const visitResponse = document.querySelector('#visit-response');
  const visitSource = document.querySelector('#visit-source');
  const visitDrafts = new Map();
  let activeVisit;
  let index = 0;
  function closeVisit(focus = false) {
    if (!activeVisit) return;
    visitDrafts.set(activeVisit, visitResponse.value);
    visitReview.hidden = true;
    visits.hidden = false;
    if (focus) activeVisit.focus();
    activeVisit = undefined;
  }
  function show(page, focus = false) {
    if (page < 0 || page >= slides.length) return;
    if (index === 0 && page !== 0) video?.pause();
    if (page !== index) {
      answer?.removeAttribute('open');
      closeVisit();
    }
    const focusedControl = document.activeElement;
    index = page;
    slides.forEach((slide, i) => { slide.hidden = i !== index; });
    previous.disabled = index === 0;
    next.disabled = index === slides.length - 1;
    position.textContent = (index + 1) + ' / ' + slides.length;
    const heading = slides[index].querySelector('h1, h2');
    if (focus || slides[index].matches('.recall') || (focusedControl instanceof HTMLButtonElement && focusedControl.disabled)) {
      heading.focus();
    }
    window.scrollTo(0, 0);
  }
  previous.addEventListener('click', () => show(index - 1));
  next.addEventListener('click', () => show(index + 1));
  document.querySelector('#slides-from-cover')?.addEventListener('click', () => show(1, true));
  document.querySelector('#recall-from-video')?.addEventListener('click', () => {
    show(slides.findIndex(slide => slide.matches('.recall')), true);
  });
  document.querySelector('#browse-captures')?.addEventListener('click', () => {
    const sources = slides.findIndex(slide => slide.matches('.sources'));
    slides[sources].querySelector('details').open = true;
    show(sources, true);
  });
  document.querySelector('#return-to-lesson')?.addEventListener('click', () => show(0, true));
  visits?.addEventListener('click', event => {
    const button = event.target.closest('button[data-review-visit]');
    if (!button) return;
    activeVisit = button;
    const source = button.closest('li').querySelector('.visit-source');
    visitTitle.textContent = source.textContent;
    visitResponse.value = visitDrafts.get(button) ?? '';
    const link = source.querySelector('a');
    visitSource.hidden = !link;
    visitSource.removeAttribute('open');
    visitSource.querySelector('p').replaceChildren(...(link ? [link.cloneNode(true)] : []));
    visits.hidden = true;
    visitReview.hidden = false;
    visitTitle.focus();
  });
  document.querySelector('#back-to-visit-list')?.addEventListener('click', () => closeVisit(true));
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, video, [contenteditable]')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      show(index + (event.key === 'ArrowLeft' ? -1 : 1), true);
    }
  });
  show(0);
  nav.hidden = false;
`;

interface RecapViewOptions {
  demo?: boolean;
  sourceUrl?: string;
  sampleVideo?: { bytes: Buffer; chapters: ReplayChapter[] };
  transcript?: { title: string; paragraphs: string[] }[];
}

export function renderRecap(date: string, captures: RecapCapture[], lesson?: ReplayLesson, options: RecapViewOptions = {}): string {
  const { demo, sourceUrl, sampleVideo, transcript } = options;
  const chapterStarts = new Map(sampleVideo?.chapters.map(({ title, start }) => [title, start]));
  const source = lesson?.source ?? captures.find(capture => capture.url === sourceUrl) ?? chooseReviewSource(captures);
  const displayDate = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(date + 'T12:00:00Z'));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';${sampleVideo ? ' media-src data:;' : ''} base-uri 'none'; form-action 'none'">
<title>Daily Replay · ${escapeHtml(date)}</title>
<style>${styles}</style>
</head>
<body>
<main>
  <section class="slide cover${sampleVideo ? ' with-video' : ''}">
    <p class="eyebrow">${demo ? 'Fictional browsing day · ' : ''}<time datetime="${escapeHtml(date)}">${displayDate}</time></p>
    <p class="eyebrow">${lesson ? 'Today’s deep dive' : 'Source review'}</p>
    <h1 tabindex="-1">${escapeHtml(lesson?.topic ?? 'Revisit one thing')}</h1>
    ${lesson ? `<p class="takeaway">${escapeHtml(lesson.why)}</p>` : ''}
    ${source ? `<p>${lesson ? 'Deep-dive source' : 'Start here'} · ${sourceLink(source)}</p>` : ''}
    ${sampleVideo ? `<video class="sample-video" controls playsinline preload="metadata" aria-label="Five-minute narrated sample with captions" src="data:video/mp4;base64,${sampleVideo.bytes.toString('base64')}"></video>
    ${renderVideoChapters(sampleVideo.chapters)}` : ''}
    ${sampleVideo || captures.length ? `<div class="cover-actions">
      ${sampleVideo ? `<button id="slides-from-cover" type="button">Review in slides</button>
      <button id="recall-from-video" type="button">Start recall</button>` : ''}
      ${captures.length ? `<button id="browse-captures" type="button">Browse ${captures.length} captured ${captures.length === 1 ? 'item' : 'items'}</button>` : ''}
    </div>` : ''}
    ${transcript?.length ? `<details class="transcript">
      <summary>Read the video transcript</summary>
      ${transcript.map(({ title, paragraphs }) => {
        const start = chapterStarts.get(title);
        const heading = `<h3>${escapeHtml(title)}</h3>`;
        const seconds = Math.floor(start ?? 0);
        const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
        return `${start === undefined ? heading : `<header class="transcript-chapter">${heading}
          <button type="button" data-chapter-start="${start}" aria-label="Jump to ${escapeHtml(title)} at ${time}" disabled>${time}</button>
          </header>`}
          ${paragraphs.map(paragraph => `<p>${escapeHtml(paragraph)}</p>`).join('')}`;
      }).join('')}
    </details>` : ''}
  </section>
  ${lesson ? `<section class="slide">
    <h2 tabindex="-1">Understand it</h2>
    <p class="takeaway">${escapeHtml(lesson.idea)}</p>
  </section>` : ''}
  ${lesson?.example ? `<section class="slide">
    <h2 tabindex="-1">Worked example</h2>
    <p class="takeaway">${escapeHtml(lesson.example)}</p>
  </section>` : ''}
  <section class="slide">
    <h2 tabindex="-1">Try it</h2>
    <p class="takeaway">${escapeHtml(lesson?.exercise ?? 'Revisit that item. Write its main idea in one sentence, then give an example from your own day.')}</p>
  </section>
  <section class="slide recall">
    <h2 tabindex="-1">Check your understanding</h2>
    <p class="takeaway" id="recall-question">${escapeHtml(lesson?.question ?? 'Without looking back, explain your example. What makes it a good fit for the idea?')}</p>
    <label class="recall-response">Your answer (optional)
      <textarea id="recall-response" maxlength="4000" aria-describedby="recall-question" autocomplete="off"></textarea>
    </label>
    ${lesson ? `<details id="recall-answer"><summary>Reveal the answer</summary><p>${escapeHtml(lesson.answer)}</p></details>`
      : source ? `<details><summary>Check against the source</summary><p>${sourceLink(source)}</p></details>` : ''}
  </section>
  <section class="slide sources">
    <h2 tabindex="-1">Captured items</h2>
    <details id="visit-list"${demo ? ' open' : ''}>
      <summary>Browse ${captures.length} captured items</summary>
      <ol>${captures.map(capture => `<li class="visit-row"><div><small>${escapeHtml(capture.domain)}${capture.source === 'manual' ? ' · Saved' : ''}${capture.url === source?.url ? ` · ${lesson ? 'Deep-dive source' : 'Review source'}` : ''}</small><span class="visit-source">${sourceLink(capture)}</span></div>
        <button type="button" data-review-visit aria-label="Review ${escapeHtml(sourceName(capture))}">Review</button></li>`).join('')}</ol>
    </details>
    <div id="visit-review" hidden>
      <h3 id="visit-title" tabindex="-1"></h3>
      <p id="visit-question" class="takeaway">Without reopening the source, write one thing you remember and where you could use it.</p>
      <label class="recall-response">Your answer (optional)
        <textarea id="visit-response" maxlength="4000" aria-describedby="visit-question" autocomplete="off"></textarea>
      </label>
      <details id="visit-source"><summary>Check against the source</summary><p></p></details>
      <button id="back-to-visit-list" type="button">Back to visits</button>
    </div>
    <button id="return-to-lesson" type="button">${sampleVideo ? 'Back to the video' : 'Back to the review'}</button>
  </section>
  <nav aria-label="Slideshow controls" hidden>
    <button type="button" id="previous">Back</button>
    <output aria-live="polite"></output>
    <button type="button" id="next">Next</button>
  </nav>
</main>
<script>${controls}
${sampleVideo ? videoChapterScript : ''}</script>
</body>
</html>
`;
}

export function renderDemoRecap(video?: Buffer, chapters = samplePhoneChapters, transcript = sampleTranscript): string {
  const { date, captures, lesson } = sampleReplay;
  const source = captures.find(capture => capture.url === lesson?.sourceUrl);
  return renderRecap(date, captures, lesson && source ? { ...lesson, source } : undefined, {
    demo: true, sampleVideo: video && { bytes: video, chapters }, transcript,
  });
}
