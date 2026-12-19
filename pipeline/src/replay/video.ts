import { readReplayChapters, replaySource, type ReplayBundle } from '@second-brain/shared/schemas';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml, renderVideoChapters, renderVideoTranscript, videoChapterScript, videoTranscriptStyles } from '../generators/video-chapters.js';
import { renderVisitReview, visitReviewScript, visitReviewStyles } from '../generators/visit-review.js';
import { saveDayNote } from '../generators/writer.js';
import { replayStagingPrefix } from '../privacy/day-files.js';
import { publishForDay, type DayPublishCheck } from '../privacy/publish-day.js';
import { embedPhoneReplay, phoneReplayBox } from './phone-video.js';
import { capturedPageChapter, savedPassageChapter, sourceRecallQuestion, type buildReplayStoryboard } from './storyboard.js';
import { renderVideo } from './video-tools.js';
import { openReplayFiles, replayFilesReady, type ReplayVideoFormat } from './media-files.js';
import { renderOnce } from './render-lock.js';

const renderer = fileURLToPath(new URL('../../video/render.py', import.meta.url));
type Storyboard = ReturnType<typeof buildReplayStoryboard>;

export async function replayVideoDigest(
  serialized: string, format: ReplayVideoFormat, phoneBox?: Buffer,
): Promise<string> {
  const base = createHash('sha256').update(await fs.readFile(renderer)).update(format).update(serialized).digest('hex');
  return phoneBox ? createHash('sha256').update(base).update(phoneBox).digest('hex') : base;
}

function isReplayDirectory(directory: string): boolean {
  const info = lstatSync(directory, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || realpathSync(directory) !== directory) {
    throw new Error('Replay media destination is not a regular directory');
  }
  return true;
}

async function renderReplayFiles(directory: string, serialized: string, format: ReplayVideoFormat, phoneBox?: Buffer): Promise<void> {
  const input = path.join(directory, 'story.json');
  await fs.writeFile(input, serialized);
  const video = path.join(directory, 'replay.' + format);
  await renderVideo([renderer, input, video, '--managed-workdir'], format);
  if (phoneBox) await embedPhoneReplay(video, phoneBox);
  if (!replayFilesReady(directory, format)) throw new Error('Video renderer produced incomplete media');
  await fs.unlink(input);
}

export async function renderStandalonePhoneReplay(storyboard: Storyboard, replay: ReplayBundle) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'second-brain-demo-'));
  try {
    await renderReplayFiles(directory, JSON.stringify(storyboard), 'mp4', phoneReplayBox(replay, storyboard.scenes));
    const media = openReplayFiles(directory, 'mp4');
    try {
      return { video: readFileSync(media.video.fd), captions: media.captions };
    } finally {
      closeSync(media.video.fd);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

export async function ensureReplayMedia(
  recapsDir: string, date: string, storyboard: Storyboard, format: ReplayVideoFormat = 'webm',
  phoneReplay?: ReplayBundle, isCurrent?: DayPublishCheck,
): Promise<string | undefined> {
  const serialized = JSON.stringify(storyboard);
  const box = format === 'mp4' && phoneReplay ? phoneReplayBox(phoneReplay, storyboard.scenes) : undefined;
  const digest = await replayVideoDigest(serialized, format, box);
  await fs.mkdir(recapsDir, { recursive: true });
  if (!(await fs.lstat(recapsDir)).isDirectory()) throw new Error('The configured recap directory is not a regular directory');
  const base = await fs.realpath(recapsDir);
  const directory = path.join(base, date + (format === 'mp4' ? '-mobile-video' : '-video'));
  const mediaDirectory = path.join(directory, digest);
  const ready = () => isReplayDirectory(mediaDirectory) && replayFilesReady(mediaDirectory, format);
  const finished = await renderOnce(mediaDirectory, ready, async () => {
    let work = '';
    if (!publishForDay(date, () => { work = mkdtempSync(path.join(base, replayStagingPrefix(date))); }, isCurrent)) {
      return false;
    }
    try {
      await renderReplayFiles(work, serialized, format, box);
      return publishForDay(date, () => {
        mkdirSync(directory, { recursive: true });
        isReplayDirectory(directory);
        if (!isReplayDirectory(mediaDirectory)) {
          renameSync(work, mediaDirectory);
        } else if (!replayFilesReady(mediaDirectory, format)) {
          // Only repair the two generated files. A vault can hold other files in this folder.
          const names = ['replay.vtt', 'replay.' + format];
          for (const name of names) {
            const info = lstatSync(path.join(mediaDirectory, name), { throwIfNoEntry: false });
            if (info && !info.isFile()) throw new Error('Replay media destination is not a regular file');
          }
          for (const name of names) renameSync(path.join(work, name), path.join(mediaDirectory, name));
        }
      }, isCurrent);
    } catch (error) {
      if (!publishForDay(date, () => {}, isCurrent)) return false;
      throw error;
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  });

  return finished ? mediaDirectory : undefined;
}

const videoRecallScript = `(() => {
  const video = document.querySelector('video');
  const recall = document.querySelector('#video-recall');
  const answer = document.querySelector('#recall-answer');
  const response = document.querySelector('#recall-response');
  const download = document.querySelector('#download-replay-reflection');
  function updateDownload() { download.disabled = !response.value.trim(); }
  response.addEventListener('input', updateDownload);
  download.addEventListener('click', () => {
    const text = response.value.trim();
    if (!text) return;
    const { date, topic } = recall.dataset;
    const question = document.querySelector('#recall-question').textContent;
    const reflection = [topic, date, question, text].join('\\n\\n') + '\\n';
    const url = URL.createObjectURL(new Blob([reflection], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = date + '.second-brain-reflection.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  document.querySelector('#start-recall').addEventListener('click', () => {
    video.pause();
    if (answer) answer.open = false;
    updateDownload();
    recall.showModal();
  });
  document.querySelector('#back-to-video').addEventListener('click', () => recall.close());
  const evidence = document.querySelector('#review-passage');
  if (evidence) {
    const start = Number(evidence.dataset.chapterStart);
    function updateEvidence() { evidence.disabled = !(Number.isFinite(video.duration) && start >= 0 && start < video.duration); }
    video.addEventListener('loadedmetadata', updateEvidence);
    updateEvidence();
    evidence.addEventListener('click', () => {
      if (evidence.disabled) return;
      recall.close();
      video.currentTime = start;
      video.focus();
    });
  }
})();`;

const videoVisitsScript = `(() => {
  const video = document.querySelector('video');
  const visits = document.querySelector('#video-visits');
  const closeVisit = setupVisitReview();
  document.querySelector('#view-visits').addEventListener('click', () => {
    video.pause();
    visits.showModal();
  });
  document.querySelector('#close-visits').addEventListener('click', () => visits.close());
  visits.addEventListener('close', () => closeVisit());
})();`;

const embeddedReplayDownload = `document.querySelector('#download-phone-replay').addEventListener('click', event => {
  const link = document.createElement('a');
  link.href = document.querySelector('video source').src;
  link.download = event.currentTarget.dataset.filename;
  link.click();
});`;

export async function saveReplayVideo(
  filepath: string, date: string, storyboard: Storyboard, replay: ReplayBundle,
  output: ReplayVideoFormat | 'standalone' = 'webm', isCurrent?: DayPublishCheck,
): Promise<void> {
  const recapsDir = path.dirname(filepath);
  const standalone = output === 'standalone';
  const format = standalone ? 'mp4' : output;
  const phoneVideo = format === 'mp4';
  const mediaDirectory = await ensureReplayMedia(recapsDir, date, storyboard, format, phoneVideo ? replay : undefined, isCurrent);
  if (!mediaDirectory) return;
  const prefix = path.basename(path.dirname(mediaDirectory)) + '/' + path.basename(mediaDirectory) + '/replay';
  let videoSource = `${prefix}.${format}`;
  let captions: string;
  try {
    const media = openReplayFiles(mediaDirectory, format);
    try {
      if (standalone) videoSource = `data:video/${format};base64,${readFileSync(media.video.fd).toString('base64')}`;
      captions = media.captions;
    } finally {
      closeSync(media.video.fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !publishForDay(date, () => {})) return;
    throw error;
  }
  const player = renderReplayVideoPage(date, replay, storyboard, format, standalone, videoSource, captions, `${prefix}.vtt`);
  try {
    if (await fs.readFile(filepath, 'utf8') === player) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (await saveDayNote(date, filepath, player, isCurrent)) console.error(`Wrote ${filepath}`);
}

export function renderStandaloneReplayPage(replay: ReplayBundle, storyboard: Storyboard, video: Buffer, captions: string): string {
  const source = `data:video/mp4;base64,${video.toString('base64')}`;
  return renderReplayVideoPage(replay.date, replay, storyboard, 'mp4', true, source, captions);
}

function renderReplayVideoPage(date: string, replay: ReplayBundle, storyboard: Storyboard, format: ReplayVideoFormat, standalone: boolean,
  videoSource: string, captions: string, captionsFile?: string): string {
  const phoneVideo = format === 'mp4';
  const chapters = readReplayChapters(captions);
  const chapterPicker = renderVideoChapters(chapters);
  const transcript = renderVideoTranscript(storyboard.scenes.map(({ title, speech }) => ({ title, paragraphs: speech })), chapters);
  const { captures, lesson } = replay;
  const source = replaySource(replay);
  const topic = lesson?.topic ?? (source?.title.trim() || source?.domain || 'Daily Replay');
  const question = lesson?.question ?? (phoneVideo && !standalone ? undefined : sourceRecallQuestion);
  const evidenceChapter = !lesson && !phoneVideo ? chapters.find(({ title }) =>
    title === savedPassageChapter || title === capturedPageChapter) : undefined;
  const checkEvidence = evidenceChapter?.title === capturedPageChapter ? 'Check the captured excerpt' : 'Check the saved passage';
  const scripts = [chapterPicker || transcript ? videoChapterScript : '', question ? videoRecallScript : '',
    captures.length ? `${visitReviewScript}\n${videoVisitsScript}` : '',
    standalone ? embeddedReplayDownload : '',
  ].filter(Boolean).join('\n');
  const scriptPolicy = scripts ? ` script-src 'sha256-${createHash('sha256').update(scripts).digest('base64')}';` : '';
  const embeddedCaptions = (format === 'webm' || standalone)
    ? `data:text/vtt;base64,${Buffer.from(captions).toString('base64')}` : '';
  const track = format === 'webm'
    ? `<track src="${embeddedCaptions}" kind="captions" srclang="en" label="English">`
    : '';
  const filename = `${date}${phoneVideo ? '.second-brain' : ''}.${format}`;
  const saveVideo = standalone
    ? `<button type="button" id="download-phone-replay" data-filename="${filename}">Save phone replay</button>`
    : `<a href="${videoSource}" download="${filename}">${phoneVideo ? 'Save phone replay' : 'Save video'}</a>`;
  const captionsSource = standalone ? embeddedCaptions : captionsFile;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src 'self' file: data:; style-src 'unsafe-inline';${scriptPolicy} base-uri 'none'">
<title>Daily Replay video · ${date}</title>
<style>
  :root { color-scheme: dark; background: #171420; color: #fff4e8; font: 1rem system-ui, sans-serif; }
  main { max-width: 60rem; margin: 2rem auto; padding: 0 1rem; }
  video { display: block; width: 100%; background: #201d30; }
  a { color: #a9edde; }
  .video-chapters select { color: inherit; font: inherit; max-width: 100%; }
  button, textarea { color: inherit; font: inherit; background: #292538; border: 1px solid #8c7791; border-radius: .55rem; padding: .55rem .75rem; }
  button { min-height: 44px; cursor: pointer; }
  #start-recall, #view-visits { margin-top: .75rem; }
  dialog { width: min(calc(100% - 2rem), 32rem); box-sizing: border-box; padding: 1.25rem; color: inherit;
    background: #292538; border: 1px solid #8c7791; border-radius: .8rem; }
  dialog::backdrop { background: #171420; }
  dialog h2 { margin-top: 0; }
  dialog label { display: block; margin-bottom: .4rem; }
  dialog textarea { width: 100%; box-sizing: border-box; resize: vertical; }
  dialog details { margin: 1rem 0; }
  dialog summary { cursor: pointer; }
  #visit-list ol { padding: 0; list-style: none; }
  #visit-list li { padding-block: .6rem; border-bottom: 1px solid #ffffff38; }
  #visit-list small { display: block; }
  :focus-visible { outline: 2px solid #ffce91; outline-offset: 3px; }
${videoTranscriptStyles}
${visitReviewStyles}
</style>
</head>
<body>
<main>
  <h1>Daily Replay · ${date}</h1>
  <video controls playsinline preload="metadata">
    <source src="${videoSource}" type="video/${format}">
    ${track}
    Your browser cannot play this video.
  </video>
  ${chapterPicker}
  ${question ? `<button type="button" id="start-recall">Start recall</button>
  <dialog id="video-recall" aria-labelledby="recall-heading" aria-describedby="recall-question" data-date="${date}" data-topic="${escapeHtml(topic)}">
    <h2 id="recall-heading" tabindex="-1" autofocus>Check your understanding</h2>
    <p id="recall-question">${escapeHtml(question)}</p>
    <label for="recall-response">Your answer (optional)</label>
    <textarea id="recall-response" aria-describedby="recall-question" rows="3" maxlength="4000" autocomplete="off"></textarea>
    ${lesson ? `<details id="recall-answer"><summary>Reveal the answer</summary><p>${escapeHtml(lesson.answer)}</p></details>`
      : evidenceChapter ? `<p><button id="review-passage" type="button" data-chapter-start="${evidenceChapter.start}" disabled>${checkEvidence}</button></p>`
        : '<p>Check your answer against the original source in Daily Replay.</p>'}
    <button type="button" id="download-replay-reflection" disabled>Download reflection</button>
    <button type="button" id="back-to-video">Back to video</button>
  </dialog>` : ''}
  ${captures.length ? `<button type="button" id="view-visits">${captures.length} captured ${captures.length === 1 ? 'item' : 'items'}</button>
  <dialog id="video-visits" aria-labelledby="video-visits-heading">
    <h2 id="video-visits-heading" tabindex="-1" autofocus>Captured items</h2>
    ${renderVisitReview(captures, source?.url, Boolean(lesson), true)}
    <button type="button" id="close-visits">Back to video</button>
  </dialog>` : ''}
  ${phoneVideo ? '<p>The phone replay includes the lesson, captured titles and links, and the captioned video.</p>' : ''}
  <p>${saveVideo} · <a href="${captionsSource}" download="${date}.vtt">Save captions</a></p>
  ${transcript}
</main>
${scripts ? `<script>${scripts}</script>` : ''}
</body>
</html>
`;
}
