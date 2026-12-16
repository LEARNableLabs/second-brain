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
