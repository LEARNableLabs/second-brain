import type { ReplayCapture } from '@second-brain/shared/schemas';
import { escapeHtml } from './video-chapters.js';

function sourceName(capture: ReplayCapture): string {
  return capture.title.trim() || capture.domain || capture.url;
}

export function sourceLink(capture: ReplayCapture): string {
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

export function renderVisitReview(captures: ReplayCapture[], sourceUrl: string | undefined, hasLesson: boolean,
  open = false): string {
  return `<details id="visit-list"${open ? ' open' : ''}>
    <summary>Browse ${captures.length} captured items</summary>
    <label for="visit-search">Search titles and sites</label>
    <input id="visit-search" type="search" autocomplete="off">
    <p id="visit-search-status" role="status"></p>
    <ol>${captures.map(capture => `<li class="visit-row" data-domain="${escapeHtml(capture.domain)}"><div><small>${escapeHtml(capture.domain)}${capture.source === 'manual' ? ' · Saved' : ''}${capture.url === sourceUrl ? ` · ${hasLesson ? 'Deep-dive source' : 'Review source'}` : ''}</small><span class="visit-source">${sourceLink(capture)}</span></div>
      <button type="button" data-review-visit aria-label="Review ${escapeHtml(sourceName(capture))}">Review</button></li>`).join('')}</ol>
  </details>
  <div id="visit-review" hidden>
    <h3 id="visit-title" tabindex="-1"></h3>
    <p id="visit-question" class="takeaway">Without reopening the source, write one thing you remember and where you could use it.</p>
    <label class="recall-response">Your answer (optional)
      <textarea id="visit-response" rows="3" maxlength="4000" aria-describedby="visit-question" autocomplete="off"></textarea>
    </label>
    <details id="visit-source"><summary>Check against the source</summary><p></p></details>
    <button id="back-to-visit-list" type="button">Back to visits</button>
  </div>`;
}

export const visitReviewStyles = `
  .visit-row { display: flex; justify-content: space-between; align-items: start; gap: .75rem; overflow-wrap: anywhere }
  .visit-row[hidden], #visit-search-status:empty { display: none }
  #visit-search { display: block; width: 100%; box-sizing: border-box; padding: .55rem;
    color: inherit; font: inherit; background: #0003; border: 1px solid #a8abbb; border-radius: .45rem }
  #back-to-visit-list { margin-top: 1rem }
  #visit-review h3 { margin-top: 0 }
`;

export const visitReviewScript = `
function setupVisitReview() {
  const visits = document.querySelector('#visit-list');
  const visitReview = document.querySelector('#visit-review');
  const visitTitle = document.querySelector('#visit-title');
  const visitResponse = document.querySelector('#visit-response');
  const visitSource = document.querySelector('#visit-source');
  const search = visits.querySelector('#visit-search');
  const searchStatus = visits.querySelector('#visit-search-status');
  const normalize = value => value.normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase();
  const rows = Array.from(visits.querySelectorAll('.visit-row'), row => ({
    row,
    text: normalize(row.querySelector('.visit-source').textContent + '\\n' + row.dataset.domain),
  }));
  search.addEventListener('input', () => {
    const query = normalize(search.value.trim());
    let matches = 0;
    for (const { row, text } of rows) {
      row.hidden = !text.includes(query);
      if (!row.hidden) matches++;
    }
    searchStatus.textContent = !query ? '' : matches === 0 ? 'No matching captures.'
      : matches + (matches === 1 ? ' match' : ' matches');
  });
  const visitDrafts = new Map();
  let activeVisit;
  function closeVisit(focus = false) {
    if (!activeVisit) return;
    visitDrafts.set(activeVisit, visitResponse.value);
    visitReview.hidden = true;
    visits.hidden = false;
    if (focus) activeVisit.focus();
    activeVisit = undefined;
  }
  visits.addEventListener('click', event => {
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
  document.querySelector('#back-to-visit-list').addEventListener('click', () => closeVisit(true));
  return closeVisit;
}`;
