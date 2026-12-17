import type { ReplayChapter } from '@second-brain/shared/schemas';

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

export function renderVideoChapters(chapters: ReplayChapter[]): string {
  if (chapters.length < 2) return '';
  return `<p class="video-chapters"><label>Chapters
    <select id="video-chapter" disabled>
      <option value="">Jump to a chapter</option>
      ${chapters.map(chapter => `<option value="${chapter.start}">${escapeHtml(chapter.title)}</option>`).join('\n')}
    </select></label></p>`;
}

export type TranscriptSection = { title: string; paragraphs: string[] };

export function renderVideoTranscript(sections: TranscriptSection[], chapters: ReplayChapter[]): string {
  if (!sections.length) return '';
  const chapterStarts = new Map(chapters.map(({ title, start }) => [title, start]));
  return `<details class="transcript">
    <summary>Read the video transcript</summary>
    ${sections.map(({ title, paragraphs }) => {
      const start = chapterStarts.get(title);
      const heading = `<h3>${escapeHtml(title)}</h3>`;
      const seconds = Math.floor(start ?? 0);
      const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      return `${start === undefined ? heading : `<header class="transcript-chapter">${heading}
        <button type="button" data-chapter-start="${start}" aria-label="Jump to ${escapeHtml(title)} at ${time}" disabled>${time}</button>
        </header>`}
        ${paragraphs.map(paragraph => `<p>${escapeHtml(paragraph)}</p>`).join('')}`;
    }).join('')}
  </details>`;
}

export const videoTranscriptStyles = `
  .transcript { max-width: 68ch }
  .transcript-chapter { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; margin-top: 1.25rem }
  .transcript-chapter h3 { margin: 0 }
  .transcript-chapter button { font-variant-numeric: tabular-nums }
`;

export const videoChapterScript = `(() => {
  const video = document.querySelector('video');
  const chapters = document.querySelector('#video-chapter');
  const transcript = document.querySelector('.transcript');
  const chapterButtons = [...(transcript?.querySelectorAll('[data-chapter-start]') ?? [])];
  if (!video) return;
  function canSeek(start) { return Number.isFinite(video.duration) && start >= 0 && start < video.duration; }
  function updateControls() {
    if (chapters) chapters.disabled = !canSeek(0);
    chapterButtons.forEach(button => { button.disabled = !canSeek(Number(button.dataset.chapterStart)); });
  }
  video.addEventListener('loadedmetadata', updateControls);
  updateControls();
  chapters?.addEventListener('change', () => {
    if (!chapters.value) return;
    const start = Number(chapters.value);
    if (canSeek(start)) video.currentTime = start;
    chapters.value = '';
  });
  transcript?.addEventListener('toggle', () => { if (transcript.open) video.pause(); });
  chapterButtons.forEach(button => {
    button.addEventListener('click', () => {
      const start = Number(button.dataset.chapterStart);
      if (!canSeek(start)) return;
      video.pause();
      video.currentTime = start;
      video.focus();
    });
  });
})();`;
