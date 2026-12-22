import browser from 'webextension-polyfill';
import { sampleChapters, sampleReplay, sampleTranscript } from '@second-brain/shared/sample-replay';
import { lessonQuotesMatchPassage, replaySource, type ReplayBundle, type ReplayCapture, type ReplayChapter } from '@second-brain/shared/schemas';
import {
  chooseSourcePassage, focusReplay, getPreviousCompanionReplayDate, loadDailyReplay, loadSourceReview,
  type ReplayPassage, type SourceEvidence,
} from '../../components/replay';
import { loadReplayVideo, loadStandaloneReplay, ReplayChanged, VideoToolsUnavailable, type TranscriptSection } from '../../components/replay-video';
import { prepareReflectionEditor } from './reflection-editor';
import { initializeDailyVideoSettings } from './daily-video-settings';
import {
  enableReplayReminders, previousReplayDate, removeReplayReminderPermission, replayRemindersEnabled, REPLAY_REMINDERS_KEY,
} from '../../components/replay-reminders';
import {
  captureDate, changedDayRemoval, createBrowserBackup, getCaptureDates, getReflection, hasReflectionChange,
  listReflectionDates, readPlaybackPosition, readRecallDraft, recordDayRemoval,
  REFLECTION_LIMIT, restoreBrowserBackup, writePlaybackPosition, writeRecallDraft, type DayRemoval,
} from '../../components/capture-store';

const form = document.querySelector<HTMLFormElement>('#day-form')!;
const dateInput = document.querySelector<HTMLInputElement>('#day')!;
const article = document.querySelector<HTMLElement>('#lesson')!;
const status = document.querySelector<HTMLElement>('#status')!;
const startRecall = document.querySelector<HTMLButtonElement>('#start-recall')!;
const lessonRecall = document.querySelector<HTMLDialogElement>('#lesson-recall')!;
const recallResponse = document.querySelector<HTMLTextAreaElement>('#recall-response')!;
const recallReflection = document.querySelector<HTMLButtonElement>('#recall-reflection')!;
const closeRecall = lessonRecall.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const answerBox = document.querySelector<HTMLDetailsElement>('#answer-box')!;
const answerLabel = answerBox.querySelector('summary')!;
const reviewSlides = document.querySelector<HTMLButtonElement>('#review-slides')!;
const slides = document.querySelector<HTMLDialogElement>('#source-slides')!;
const slideHeading = document.getElementById('slide-heading')!;
const slideCaptures = document.getElementById('slide-captures')!;
const slideSource = document.getElementById('slide-source')!;
const slidePassage = document.getElementById('slide-passage')!;
const slideBack = document.querySelector<HTMLButtonElement>('#slide-back')!;
const slideNext = document.querySelector<HTMLButtonElement>('#slide-next')!;
const sourcesDialog = document.querySelector<HTMLDialogElement>('#sources-dialog')!;
const sourcesButton = document.querySelector<HTMLButtonElement>('#sources-button')!;
const closeSources = document.querySelector<HTMLButtonElement>('#close-sources')!;
const primary = document.querySelector<HTMLElement>('#primary-source')!;
const sourcePicker = document.querySelector<HTMLDivElement>('#source-picker')!;
const focusSource = document.querySelector<HTMLSelectElement>('#focus-source')!;
const prepareSource = document.querySelector<HTMLButtonElement>('#prepare-source-lesson')!;
const backToSuggested = document.querySelector<HTMLButtonElement>('#back-to-suggested-lesson')!;
const sourceLessonStatus = document.querySelector<HTMLElement>('#source-lesson-status')!;
const keepBrowser = document.querySelector<HTMLButtonElement>('#keep-browser-passage')!;
const keepDesktop = document.querySelector<HTMLButtonElement>('#keep-desktop-passage')!;
const sourceList = document.querySelector<HTMLOListElement>('#sources')!;
const sourcesSearch = document.querySelector<HTMLInputElement>('#sources-search')!;
const removeButton = document.querySelector<HTMLButtonElement>('#remove-day')!;
const videoSection = document.querySelector<HTMLElement>('#replay-video')!;
const watchVideo = document.querySelector<HTMLButtonElement>('#watch-video')!;
const savePhoneVideo = document.querySelector<HTMLButtonElement>('#save-phone-video')!;
const saveStandalone = document.querySelector<HTMLButtonElement>('#save-standalone-replay')!;
const continueWithText = document.querySelector<HTMLButtonElement>('#continue-with-text')!;
const videoStatus = document.querySelector<HTMLElement>('#video-status')!;
const videoToolsLink = document.getElementById('video-tools-link')!;
const player = document.querySelector<HTMLVideoElement>('#video-player')!;
const videoActions = document.getElementById('video-actions')!;
const recallFromVideo = document.querySelector<HTMLButtonElement>('#recall-from-video')!;
const sourcesFromVideo = document.querySelector<HTMLButtonElement>('#sources-from-video')!;
const chapterControls = document.querySelector<HTMLDivElement>('#video-chapters')!;
const chapterSelect = document.querySelector<HTMLSelectElement>('#video-chapter')!;
const transcript = document.querySelector<HTMLDetailsElement>('#video-transcript')!;
const transcriptText = document.getElementById('transcript-text')!;
const confirmation = document.querySelector<HTMLDialogElement>('#remove-confirmation')!;
const sampleLink = document.querySelector<HTMLAnchorElement>('#sample-link')!;
const query = new URLSearchParams(location.search);
const sampleMode = query.get('sample') === '1';
let linkedSource = query.get('source') ?? '';
let playOnOpen = query.get('play') === '1';
const phoneDownloadStarted = 'Phone replay download started. Move the MP4 to your phone, then choose Import replay in Second Brain.';
const reviewQuestion = 'Without looking back, what makes your example a good fit for the idea?';
const editor = sampleMode ? undefined : prepareReflectionEditor((date, link) => {
  dateInput.value = date;
  void openDay(link, undefined, 'reflection');
});

let displayed: ReplayBundle | undefined;
type ReplayOptions = Pick<Awaited<ReturnType<typeof loadDailyReplay>>, 'passages' | 'video' | 'videoSources' | 'companionFocus'
  | 'phoneVideo' | 'standaloneReplay' | 'sourceLessons' | 'lessonAwaitingPassageSync'>;
let daily: { bundle: ReplayBundle } & ReplayOptions | undefined;
type PassageConflict = { date: string; browser: ReplayPassage; desktop: ReplayPassage };
let passageConflict: PassageConflict | undefined;
let sourceLessonActive = false;
let request = 0;
let openedDate = '';
let confirmingDate = '';
let removalState: DayRemoval | undefined;
let openingDay = false;
const removingDates = new Set<string>();
let videoLoad: AbortController | undefined;
type PlaybackPosition = { date: string; digest: string; seconds?: number };
type ReadyReplayVideo = Awaited<ReturnType<typeof loadReplayVideo>> & { playback?: PlaybackPosition };
let readyVideo: ReadyReplayVideo | undefined;
let activePlayback: PlaybackPosition | undefined;
let mediaURLs: string[] = [];
let recallKey = '';
let activeRecall: (Parameters<typeof readRecallDraft>[0] & { loaded: boolean; edited: boolean }) | undefined;

recallResponse.maxLength = REFLECTION_LIMIT;
recallReflection.hidden = sampleMode;
document.getElementById('recall-draft-help')!.hidden = sampleMode;
if (sampleMode) recallResponse.setAttribute('aria-describedby', 'question');
function openRecall(from: 'lesson' | 'slides' | 'video' = 'lesson') {
  player.pause();
  answerBox.open = false;
  document.getElementById('recall-step')!.hidden = from !== 'slides';
  closeRecall.textContent = from === 'video' ? 'Back to video' : 'Back to replay';
  text('recall-status', '');
  lessonRecall.showModal();
  const draft = activeRecall;
  if (!draft || draft.loaded || draft.edited) return;
  draft.loaded = true;
  void readRecallDraft(draft).then((saved) => {
    if (draft !== activeRecall || draft.edited) return;
    recallResponse.value = saved;
    recallReflection.disabled = !saved.trim();
  }).catch(() => {
    draft.loaded = false;
    if (draft === activeRecall && !draft.edited) text('recall-status', 'Could not open the saved answer.');
  });
}
startRecall.addEventListener('click', () => openRecall());
recallFromVideo.addEventListener('click', () => openRecall('video'));
function openSources(fromVideo: boolean) {
  player.pause();
  closeSources.textContent = fromVideo ? 'Back to video' : 'Back to replay';
  sourcesDialog.showModal();
}
sourcesButton.addEventListener('click', () => openSources(false));
sourcesFromVideo.addEventListener('click', () => openSources(true));
function captureSearchText(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}
function filterCapturedSources() {
  const query = captureSearchText(sourcesSearch.value.trim());
  let matches = 0;
  sourceList.querySelectorAll<HTMLLIElement>('li').forEach(item => {
    item.hidden = !item.dataset.search?.includes(query);
    if (!item.hidden) matches++;
  });
  text('sources-search-status', !query ? '' : matches === 0 ? 'No matching captures.'
    : `${matches} ${matches === 1 ? 'match' : 'matches'}`);
}
sourcesSearch.addEventListener('input', filterCapturedSources);
recallResponse.addEventListener('input', () => {
  recallReflection.disabled = !recallResponse.value.trim();
  text('recall-status', '');
  const draft = activeRecall;
  const answer = recallResponse.value;
  if (!draft) return;
  draft.edited = true;
  void writeRecallDraft(draft, answer).catch(() => {
    if (draft === activeRecall && recallResponse.value === answer) text('recall-status', 'Could not save your answer in this browser.');
  });
});
recallReflection.addEventListener('click', () => {
  const response = recallResponse.value.trim();
  if (!editor || !response) return;
  const error = editor.addRecallResponse(response);
  if (error) {
    text('recall-status', error);
    return;
  }
  lessonRecall.close();
  document.getElementById('reflection-text')!.focus();
});

function text(id: string, value: string) {
  document.getElementById(id)!.textContent = value;
}

function setActionsPending(pending: boolean, ...buttons: HTMLButtonElement[]) {
  for (const button of buttons) {
    if (pending) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
}

function sourceName(capture: ReplayCapture): string {
  return capture.title.trim() || capture.domain || capture.url;
}

function sourceLabel(capture: ReplayCapture): HTMLAnchorElement | Text {
  const label = sourceName(capture);
  const url = new URL(capture.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return document.createTextNode(label);
  }
  const link = document.createElement('a');
  link.textContent = label;
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

let showingDaySlide = true;

function showSourceSlide(day: boolean) {
  const source = displayed && replaySource(displayed);
  if (!displayed || !source || reviewSlides.hidden) return;
  showingDaySlide = day;
  const count = displayed.captures.length;
  const passage = daily?.passages?.find(item => item.url === source.url);
  text('slide-progress', day ? 'Step 1 of 3' : 'Step 2 of 3');
  slideHeading.textContent = day ? `${count} captured ${count === 1 ? 'item' : 'items'}` : 'Find one idea to keep';
  text('slide-prompt', day ? '' : passage
    ? 'Read your saved passage. Think of one situation where you could use it.'
    : 'Think back to the selected item, or reopen it. Where could you use one idea from it?');
  slideCaptures.hidden = !day;
  slideCaptures.replaceChildren();
  if (day) {
    for (const capture of displayed.captures.slice(0, 3)) {
      const item = document.createElement('li');
      item.textContent = sourceName(capture);
      slideCaptures.append(item);
    }
  }
  slideSource.hidden = day;
  slideSource.replaceChildren(sourceLabel(source));
  slidePassage.hidden = day || !passage;
  slidePassage.textContent = passage?.text ?? '';
  slideBack.hidden = day;
  slideNext.textContent = day ? 'Review selected source' : 'Test yourself';
  if (slides.open) slideHeading.focus();
}

reviewSlides.addEventListener('click', () => {
  showSourceSlide(true);
  slides.showModal();
});
slideBack.addEventListener('click', () => showSourceSlide(true));
slideNext.addEventListener('click', () => {
  if (showingDaySlide) showSourceSlide(false);
  else {
    slides.close();
    reviewSlides.focus();
    openRecall('slides');
  }
});

function show(bundle: ReplayBundle, passages: ReplayPassage[], evidence?: SourceEvidence): string {
  const { lesson, captures } = bundle;
  const source = replaySource(bundle);
  const passage = passages.find(item => item.url === source?.url);
  const question = lesson?.question ?? (bundle.focusUrl && source
    ? `What from “${sourceName(source).slice(0, 160)}” supports your example?` : reviewQuestion);
  const nextRecallKey = JSON.stringify([bundle.date, source?.url, question]);
  if (nextRecallKey !== recallKey) {
    recallKey = nextRecallKey;
    activeRecall = source && !sampleMode ? { date: bundle.date, url: source.url, prompt: question, loaded: false, edited: false } : undefined;
    recallResponse.value = '';
    recallReflection.disabled = true;
  }
  text('mode', sampleMode ? 'Sample day · Fictional activity'
    : sourceLessonActive && passage ? 'Saved-passage deep dive' : lesson ? 'Deep dive' : 'Look again');
  text('topic', lesson?.topic ?? 'One page worth a second look');
  const suggestsManualSave = !bundle.focusUrl && source?.source === 'manual' && captures.length > 1;
  text('why', lesson?.why ?? (passage
    ? 'Read your saved passage and look for one idea you can put into practice.'
    : suggestsManualSave ? 'Start with a source you saved. Look for one idea you can put into practice.'
      : 'Revisit the selected capture and look for one idea you can put into practice.'));
  primary.replaceChildren();
  if (source) primary.append('Start here · ', sourceLabel(source));
  document.getElementById('saved-passage')!.hidden = !passage;
  document.getElementById('passage-evidence')!.hidden = !evidence;
  const passageText = document.getElementById('passage-text')!;
  if (passage && evidence) {
    const mark = document.createElement('mark');
    mark.textContent = passage.text.slice(evidence.start, evidence.end);
    passageText.replaceChildren(passage.text.slice(0, evidence.start), mark, passage.text.slice(evidence.end));
  } else {
    passageText.textContent = passage?.text ?? '';
  }
  document.getElementById('explanation')!.hidden = !lesson;
  text('idea', lesson?.idea ?? '');
  document.getElementById('worked-example')!.hidden = !lesson?.example;
  text('example', lesson?.example ?? '');
  text('exercise', lesson?.exercise ?? 'Write the main idea in one sentence, then give an example from your own day.');
  startRecall.hidden = !lesson;
  reviewSlides.hidden = !source || Boolean(lesson);
  if (slides.open) slides.close();
  document.getElementById('source-recall')!.hidden = Boolean(lesson);
  text('source-question', lesson ? '' : question);
  text('question', question);
  if (lessonRecall.open) lessonRecall.close();
  answerBox.open = false;
  answerBox.hidden = !lesson && !passage;
  answerLabel.textContent = lesson ? 'Reveal the answer' : 'Check your saved passage';
  text('answer', lesson?.answer ?? passage?.text ?? '');
  if (sourcesDialog.open) sourcesDialog.close();
  const sourcesHeading = sampleMode ? `${captures.length} example visits`
    : `${captures.length} captured ${captures.length === 1 ? 'item' : 'items'}`;
  text('sources-heading', sourcesHeading);
  sourcesButton.textContent = sourcesHeading;
  sourcesFromVideo.textContent = sourcesHeading;
  const items = document.createDocumentFragment();
  const suggested = daily && replaySource(daily.bundle)?.url;
  for (const capture of captures) {
    const item = document.createElement('li');
    item.dataset.search = captureSearchText(`${sourceName(capture)}\n${capture.domain}`);
    const row = document.createElement('div');
    row.className = 'visit-row';
    const identity = document.createElement('div');
    const detail = document.createElement('small');
    const labels = [capture.domain];
    if (capture.source === 'manual') labels.push('Saved');
    if (lesson && capture.url === source?.url) labels.push('Deep-dive source');
    else if (capture.url === source?.url) labels.push('Selected for review');
    detail.textContent = labels.join(' · ');
    identity.append(sourceLabel(capture), detail);
    row.append(identity);
    if (capture.url !== source?.url) {
      const review = document.createElement('button');
      review.type = 'button';
      review.textContent = 'Review';
      review.setAttribute('aria-label', `Review ${sourceName(capture)}`);
      review.addEventListener('click', () => {
        sourcesDialog.close();
        focusSource.value = capture.url === suggested ? '' : capture.url;
        returnToSourceSelection();
        document.getElementById('topic')!.focus();
      });
      row.append(review);
    }
    item.append(row);
    items.append(item);
  }
  if (sourceList.dataset.date !== bundle.date) sourcesSearch.value = '';
  sourceList.dataset.date = bundle.date;
  sourceList.replaceChildren(items);
  filterCapturedSources();
  article.hidden = false;
  return question;
}

function showSelectedSource(): string {
  if (!daily) return '';
  const selected = focusSource.value;
  displayed = selected ? focusReplay(daily.bundle, selected) : daily.bundle;
  sourceLessonActive = false;
  setPassageConflict();
  setSourceLessonStatus('');
  prepareSource.hidden = true;
  setActionsPending(false, prepareSource);
  backToSuggested.hidden = true;
  refreshReplayMedia();
  void openSource(false);
  return show(displayed, daily.passages ?? []);
}

function refreshReplayMedia() {
  const hadVideoFocus = document.activeElement === player || videoActions.contains(document.activeElement)
    || transcript.contains(document.activeElement);
  clearVideo();
  const cached = !focusSource.value && !sourceLessonActive && daily?.video;
  const source = displayed && replaySource(displayed);
  const awaitingSync = source && source.url === daily?.lessonAwaitingPassageSync;
  const canRender = source && daily?.videoSources?.includes(source.url);
  videoSection.hidden = !awaitingSync && !cached && !canRender;
  watchVideo.hidden = Boolean(awaitingSync);
  savePhoneVideo.hidden = sampleMode ? !cached : Boolean(awaitingSync) || !canRender || !daily?.phoneVideo;
  saveStandalone.hidden = sampleMode || Boolean(awaitingSync) || !canRender || !daily?.standaloneReplay;
  watchVideo.textContent = sampleMode ? 'Watch the five-minute sample'
    : cached ? 'Watch replay video' : 'Make video for this source';
  if (sampleMode && cached) showTranscript(sampleTranscript);
  if (awaitingSync) videoStatus.textContent = 'Sync this passage and reopen the day to use video.';
  if (hadVideoFocus) (videoSection.hidden || watchVideo.hidden ? document.getElementById('topic')! : watchVideo).focus();
}

function setSourceLessonStatus(message: string) {
  sourceLessonStatus.textContent = message;
}

function setPassageConflict(conflict?: PassageConflict) {
  passageConflict = conflict;
  document.getElementById('passage-conflict')!.hidden = !conflict;
  text('passage-heading', conflict ? 'Browser version' : 'Passage you saved');
  text('desktop-passage', conflict?.desktop.text ?? '');
  text('passage-choice-status', '');
  setActionsPending(false, keepBrowser, keepDesktop);
}

async function openSource(prepare: boolean) {
  const active = displayed;
  const day = daily;
  if (!active || !day?.sourceLessons) return;
  const source = replaySource(active);
  if (!source || !day.videoSources?.includes(source.url)) return;
  const passages = day.passages ?? [];
  const current = passages.find(passage => passage.url === source.url);
  if (sourceLessonActive) return;
  if (prepare) {
    setActionsPending(true, prepareSource);
    setSourceLessonStatus(current ? 'Opening a lesson from your saved passage. Local generation may take a few minutes.'
      : 'Opening a lesson from the page text stored on this computer.');
  }
  try {
    const review = await loadSourceReview(active.date, source.url, prepare);
    if (displayed !== active || daily !== day) return;
    const hadPrepareFocus = document.activeElement === prepareSource;
    if (review.canResolve && current?.pendingSync && review.passage && current.text !== review.passage.text) {
      prepareSource.hidden = true;
      setPassageConflict({ date: active.date, browser: current, desktop: review.passage });
      setSourceLessonStatus('Compare the two saved versions below.');
      if (hadPrepareFocus) document.getElementById('passage-heading')!.focus();
      return;
    }
    if (current && (!review.passage || current.savedAt > review.passage.savedAt
        || (current.text !== review.passage.text && (current.pendingSync || current.savedAt === review.passage.savedAt)))) {
      prepareSource.hidden = true;
      setSourceLessonStatus('This passage is saved in the browser. Sync it to prepare a deep dive.');
      if (hadPrepareFocus) document.getElementById('topic')!.focus();
      return;
    }
    const freshPassage = review.passage && (!current || review.passage.savedAt > current.savedAt)
      ? review.passage : undefined;
    if (freshPassage) {
      day.passages = [freshPassage, ...passages.filter(passage => passage.url !== source.url)];
    }
    const unsupportedLesson = Boolean(freshPassage && active.lesson
      && !lessonQuotesMatchPassage(active.lesson, freshPassage.text));
    const changedVideoEvidence = unsupportedLesson || Boolean(!active.lesson && freshPassage && freshPassage.text !== current?.text);
    if (unsupportedLesson) {
      displayed = focusReplay(active, source.url);
      if (active === day.bundle) {
        day.bundle = displayed;
        focusSource.options[0].textContent = `Suggested: ${sourceName(source)}`;
      }
    }
    if (changedVideoEvidence && !focusSource.value) day.video = false;
    const lesson = prepare || !displayed.lesson ? review.lesson : undefined;
    const sameCachedLesson = review.lesson && !review.passage && JSON.stringify(review.lesson) === JSON.stringify(active.lesson);
    prepareSource.hidden = Boolean(lesson) || sameCachedLesson || (!review.canPrepare && !review.lesson);
    prepareSource.textContent = review.lesson ? review.passage ? 'Open saved-passage lesson' : 'Open cached-page lesson'
      : 'Prepare a deep dive';
    if (lesson) {
      setActionsPending(false, prepareSource);
      sourceLessonActive = true;
      displayed = { ...displayed, focusUrl: undefined, lesson };
      backToSuggested.hidden = focusSource.value !== '' || !day.bundle.lesson;
    }
    if (lesson || changedVideoEvidence) refreshReplayMedia();
    if (lesson || freshPassage) {
      const question = show(displayed, day.passages ?? [], lesson ? review.evidence : undefined);
      editor?.updateContext(question);
    }
    if (hadPrepareFocus && lesson) document.getElementById('topic')!.focus();
    setSourceLessonStatus(prepare && lesson ? 'Deep dive ready.'
      : unsupportedLesson && !lesson ? 'The saved passage changed. The review now uses the updated text.' : '');
  } catch (error) {
    if (displayed === active && prepare) {
      setSourceLessonStatus(error instanceof Error ? error.message : 'Could not prepare a lesson.');
    }
  } finally {
    if (prepare && displayed === active) setActionsPending(false, prepareSource);
  }
}

async function keepPassage(choice: 'browser' | 'desktop') {
  const conflict = passageConflict;
  const day = daily;
  if (!conflict || !day || keepBrowser.hasAttribute('aria-disabled')) return;
  setActionsPending(true, keepBrowser, keepDesktop);
  const choiceStatus = document.getElementById('passage-choice-status')!;
  choiceStatus.textContent = 'Saving your choice…';
  try {
    const passage = await chooseSourcePassage(conflict.date, conflict.browser, conflict.desktop, choice);
    void browser.runtime.sendMessage({ action: 'syncCaptures' }).catch(() => {});
    const refreshed = day.lessonAwaitingPassageSync === conflict.browser.url
      ? await loadDailyReplay(conflict.date).catch(() => undefined) : undefined;
    if (passageConflict !== conflict || daily !== day) return;
    const hadChoiceFocus = document.activeElement === keepBrowser || document.activeElement === keepDesktop;
    day.passages = [passage, ...(day.passages ?? []).filter(item => item.url !== passage.url)];
    const question = refreshed?.bundle ? prepareReplay(refreshed.bundle, refreshed, focusSource.value) : showSelectedSource();
    editor?.updateContext(question);
    if (hadChoiceFocus) document.getElementById('passage-heading')!.focus();
    status.textContent = 'Passage synced.';
  } catch (error) {
    if (passageConflict === conflict) {
      choiceStatus.textContent = error instanceof Error ? error.message : 'Could not save the passage choice.';
      setActionsPending(false, keepBrowser, keepDesktop);
    }
  }
}

keepBrowser.addEventListener('click', () => { void keepPassage('browser'); });
keepDesktop.addEventListener('click', () => { void keepPassage('desktop'); });

prepareSource.addEventListener('click', () => {
  if (!prepareSource.hidden && !prepareSource.hasAttribute('aria-disabled')) void openSource(true);
});

function prepareReplay(bundle: ReplayBundle, options: ReplayOptions = {}, selection = ''): string {
  daily = { ...options, bundle };
  const suggested = replaySource(bundle)?.url;
  const alternatives = bundle.captures.filter(capture => capture.url !== suggested);
  focusSource.replaceChildren(new Option(bundle.lesson ? 'Suggested deep dive'
    : `Suggested: ${sourceName(bundle.captures.find(capture => capture.url === suggested) ?? bundle.captures[0])}`, ''),
    ...alternatives.map(capture => new Option(sourceName(capture), capture.url)));
  sourcePicker.hidden = alternatives.length === 0;
  focusSource.value = alternatives.some(capture => capture.url === selection) ? selection : '';
  return showSelectedSource();
}

function returnToSourceSelection() {
  const prompt = showSelectedSource();
  editor?.updateContext(prompt);
}

focusSource.addEventListener('change', returnToSourceSelection);
backToSuggested.addEventListener('click', () => {
  if (backToSuggested.hidden) return;
  returnToSourceSelection();
  document.getElementById('topic')!.focus();
});

function showTranscript(sections: TranscriptSection[]) {
  const content = document.createDocumentFragment();
  for (const { title, paragraphs } of sections) {
    if (title) {
      const heading = document.createElement('h3');
      heading.textContent = title;
      content.append(heading);
    }
    for (const paragraph of paragraphs) {
      const text = document.createElement('p');
      text.textContent = paragraph;
      content.append(text);
    }
  }
  transcriptText.replaceChildren(content);
  transcript.open = false;
  transcript.hidden = sections.length === 0;
}

function clearVideo(keepTranscript = false) {
  videoToolsLink.hidden = true;
  videoLoad?.abort();
  videoLoad = undefined;
  readyVideo = undefined;
  continueWithText.hidden = true;
  savePlaybackPosition();
  activePlayback = undefined;
  if (player.hasAttribute('src')) {
    player.removeAttribute('src');
    player.replaceChildren();
    player.load();
  }
  for (const url of mediaURLs) URL.revokeObjectURL(url);
  mediaURLs = [];
  player.hidden = true;
  videoActions.hidden = true;
  if (sampleMode && savePhoneVideo.parentElement === videoActions) watchVideo.after(savePhoneVideo);
  recallFromVideo.hidden = true;
  sourcesFromVideo.hidden = true;
  chapterControls.hidden = true;
  chapterSelect.disabled = true;
  chapterSelect.replaceChildren();
  if (!keepTranscript) showTranscript([]);
  watchVideo.hidden = false;
  setActionsPending(false, watchVideo, savePhoneVideo, saveStandalone);
  videoStatus.textContent = '';
}

function playVideo(videoURL: string, captionsURL: string, chapters: ReplayChapter[], playback?: PlaybackPosition) {
  const hadWatchFocus = document.activeElement === watchVideo;
  const track = document.createElement('track');
  track.kind = 'captions';
  track.srclang = 'en';
  track.label = 'English';
  track.src = captionsURL;
  track.default = sampleMode;
  player.append(track);
  chapterControls.hidden = chapters.length < 2;
  chapterSelect.replaceChildren(new Option('Jump to a chapter', ''),
    ...chapters.map(chapter => new Option(chapter.title, String(chapter.start))));
  activePlayback = playback;
  player.src = videoURL;
  player.hidden = false;
  recallFromVideo.hidden = !displayed || !replaySource(displayed);
  sourcesFromVideo.hidden = !displayed?.captures.length;
  if (sampleMode) videoActions.append(savePhoneVideo);
  videoActions.hidden = chapterControls.hidden && recallFromVideo.hidden && sourcesFromVideo.hidden;
  watchVideo.hidden = true;
  videoStatus.textContent = '';
  if (hadWatchFocus) player.focus();
  void player.play().catch(() => {});
}

function playReadyVideo({ video, captions, chapters, playback }: ReadyReplayVideo) {
  readyVideo = undefined;
  mediaURLs = [URL.createObjectURL(video), URL.createObjectURL(captions)];
  playVideo(mediaURLs[0], mediaURLs[1], chapters, playback);
}

player.addEventListener('loadedmetadata', () => {
  chapterSelect.disabled = chapterControls.hidden || !Number.isFinite(player.duration);
  const saved = activePlayback?.seconds;
  if (saved !== undefined && player.duration - saved >= 5) player.currentTime = saved;
});

async function loadPlaybackPosition(date: string, video: Blob): Promise<PlaybackPosition | undefined> {
  try {
    const hash = await crypto.subtle.digest('SHA-256', await video.arrayBuffer());
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    return { date, digest, seconds: await readPlaybackPosition(date, digest) };
  } catch {
    return undefined;
  }
}

function savePlaybackPosition(periodic = false) {
  const playback = activePlayback;
  if (!playback || !Number.isFinite(player.duration) || player.readyState < HTMLMediaElement.HAVE_METADATA) return;
  const time = Math.floor(player.currentTime);
  const seconds = time >= 5 && player.duration - time >= 5 && !player.ended ? time : undefined;
  if (seconds === playback.seconds || (periodic && Math.abs((seconds ?? 0) - (playback.seconds ?? 0)) < 10)) return;
  const previous = playback.seconds;
  playback.seconds = seconds;
  void writePlaybackPosition(playback.date, playback.digest, seconds).catch(() => {
    if (playback.seconds === seconds) playback.seconds = previous;
  });
}

player.addEventListener('timeupdate', () => savePlaybackPosition(true));
player.addEventListener('seeked', () => savePlaybackPosition());
player.addEventListener('pause', () => savePlaybackPosition());
player.addEventListener('ended', () => savePlaybackPosition());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) savePlaybackPosition();
});

chapterSelect.addEventListener('change', () => {
  if (chapterSelect.disabled || !chapterSelect.value) return;
  const start = Number(chapterSelect.value);
  if (start >= 0 && start < player.duration) player.currentTime = start;
  chapterSelect.value = '';
});

function showSample() {
  document.getElementById('exit-sample')!.hidden = false;
  document.getElementById('download')!.hidden = true;
  prepareReplay(sampleReplay, { video: true });
  playLinkedVideo();
}

/** A play button elsewhere in the extension leads straight to the video. */
function playLinkedVideo() {
  if (playOnOpen && daily?.video && !focusSource.value) void requestVideo('watch');
  playOnOpen = false;
}

watchVideo.addEventListener('click', () => { void requestVideo('watch'); });
savePhoneVideo.addEventListener('click', () => { void requestVideo('phone'); });
saveStandalone.addEventListener('click', () => { void requestVideo('html'); });
continueWithText.addEventListener('click', () => {
  const passageVisible = !document.getElementById('saved-passage')!.hidden;
  const target = passageVisible ? 'passage-heading' : displayed?.lesson ? 'idea-heading' : 'exercise-heading';
  document.getElementById(target)!.focus();
});

async function requestVideo(action: 'watch' | 'phone' | 'html') {
  const button = { watch: watchVideo, phone: savePhoneVideo, html: saveStandalone }[action];
  const saving = action !== 'watch';
  if (videoSection.hidden || button.hidden) return;
  if (sampleMode) {
    if (action === 'phone') {
      downloadFile('second-brain-sample.second-brain.mp4', browser.runtime.getURL('demo/heat-map.second-brain.mp4'));
      videoStatus.textContent = phoneDownloadStarted;
    } else {
      playVideo(browser.runtime.getURL('demo/heat-map.webm'), browser.runtime.getURL('demo/heat-map.vtt'), sampleChapters);
    }
    return;
  }
  if (!displayed || videoLoad) return;
  if (!saving && readyVideo) {
    playReadyVideo(readyVideo);
    return;
  }
  const date = displayed.date;
  const source = replaySource(displayed);
  if (!source || source.url === daily?.lessonAwaitingPassageSync) return;
  const expectRender = saving || sourceLessonActive || Boolean(focusSource.value) || !daily?.video;
  const canRender = daily?.videoSources?.includes(source.url) === true;
  if (saving && !canRender) return;
  const selectedSource = sourceLessonActive || Boolean(focusSource.value) || source.url !== daily?.companionFocus;
  const passage = !saving && !displayed.lesson && daily?.passages?.find(item => item.url === source.url);
  const videoRequest = {
    expectedView: { sourceUrl: source.url, lesson: displayed.lesson ?? null, ...(passage ? { passage: passage.text } : {}) },
    ...(canRender ? { render: true, ...(selectedSource ? { sourceUrl: source.url } : {}) } : {}),
    ...(sourceLessonActive ? { sourceLesson: true as const } : {}),
  };
  const controller = new AbortController();
  const focusWhenRequested = document.activeElement;
  videoLoad = controller;
  setActionsPending(true, watchVideo, savePhoneVideo, saveStandalone);
  continueWithText.hidden = false;
  videoToolsLink.hidden = true;
  videoStatus.textContent = canRender && expectRender
    ? 'Preparing the video on this computer. The first render may take a few minutes.'
    : 'Loading video from the local companion…';
  try {
    if (action === 'html') {
      const page = await loadStandaloneReplay(date, controller.signal, videoRequest);
      if (controller.signal.aborted) return;
      downloadBlob(`${date}-standalone.html`, page);
      videoStatus.textContent = 'Offline HTML download started.';
      return;
    }
    const loaded = await loadReplayVideo(date, controller.signal,
      action === 'phone' ? { ...videoRequest, format: 'mp4' } : videoRequest);
    if (controller.signal.aborted) return;
    if (action === 'phone') {
      downloadBlob(`${date}.second-brain.mp4`, loaded.video);
      videoStatus.textContent = phoneDownloadStarted;
    } else {
      const playback = await loadPlaybackPosition(date, loaded.video);
      if (controller.signal.aborted) return;
      const prepared = { ...loaded, playback };
      showTranscript(loaded.transcript);
      if (!lessonRecall.open && (document.activeElement === focusWhenRequested || document.activeElement === watchVideo)) {
        playReadyVideo(prepared);
      } else {
        readyVideo = prepared;
        watchVideo.textContent = 'Play replay video';
        videoStatus.textContent = 'Video ready to play.';
      }
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof VideoToolsUnavailable) {
      videoStatus.textContent = error.message;
      videoToolsLink.hidden = false;
    } else if (error instanceof ReplayChanged) videoStatus.textContent = error.message;
    else videoStatus.textContent = action === 'html' ? 'Could not save the offline HTML. Try again or continue with the review below.'
      : action === 'phone' ? 'Could not save the phone replay. Try again or continue with the review below.'
        : 'Could not load this video. The text replay is still available below.';
  } finally {
    if (videoLoad === controller) {
      videoLoad = undefined;
      setActionsPending(false, watchVideo, savePhoneVideo, saveStandalone);
      if (document.activeElement === continueWithText) button.focus();
      continueWithText.hidden = true;
    }
  }
}

player.addEventListener('error', () => {
  if (!player.hasAttribute('src')) return;
  const hadVideoFocus = document.activeElement === player || document.activeElement === chapterSelect;
  clearVideo(true);
  videoSection.hidden = false;
  videoStatus.textContent = 'Could not play this video. You can read the lesson below.';
  if (hadVideoFocus) watchVideo.focus();
});

window.addEventListener('pagehide', () => clearVideo());
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  if (sampleMode) showSample();
  else void openDay();
});

function updateRemoveAction() {
  const unavailable = !dateInput.validity.valid || removalState === 'removed';
  const pending = openingDay || removingDates.has(openedDate);
  if (unavailable && document.activeElement === removeButton) dateInput.focus();
  removeButton.disabled = unavailable;
  setActionsPending(pending && !unavailable, removeButton);
}

function readDay(date: string) {
  return Promise.allSettled([loadDailyReplay(date), getReflection(date)]);
}

function hasReview([replay, reflection]: Awaited<ReturnType<typeof readDay>>): boolean {
  if (replay.status === 'fulfilled' && replay.value.removal) return false;
  return (replay.status === 'fulfilled' && Boolean(replay.value.bundle))
    || (reflection.status === 'fulfilled' && Boolean(reflection.value));
}

async function readEarlierReview(before: string, isCurrent: () => boolean) {
  const [captures, reflections, companionDate] = await Promise.all([
    getCaptureDates().catch(() => []),
    listReflectionDates().catch(() => []),
    getPreviousCompanionReplayDate(before),
  ]);
  const localDates = [...new Set([...captures, ...reflections])].filter(date => date < before).sort().reverse();
  let companion = companionDate;
  let localIndex = 0;
  while (isCurrent()) {
    const local = localDates[localIndex];
    const date = local && (!companion || local >= companion) ? local : companion;
    if (!date) return;
    const result = await readDay(date);
    if (!isCurrent()) return;
    if (hasReview(result)) return { date, result };
    if (date === local) localIndex++;
    if (date === companion) companion = await getPreviousCompanionReplayDate(date);
  }
}

async function openDay(focusFrom?: HTMLElement, fallbackDate?: string, destination: 'lesson' | 'reflection' = 'lesson') {
  const id = ++request;
  const focusWhenRequested = focusFrom ?? (destination === 'reflection' ? document.activeElement : undefined);
  editor?.clear();
  clearVideo();
  sampleLink.hidden = true;
  let day = dateInput.value;
  const selection = openedDate === day ? focusSource.value : linkedSource;
  linkedSource = '';
  if (openedDate !== day) removeButton.textContent = 'Remove this day';
  openedDate = day;
  removalState = undefined;
  openingDay = dateInput.validity.valid;
  displayed = undefined;
  daily = undefined;
  activeRecall = undefined;
  recallKey = '';
  setPassageConflict();
  if (slides.open) slides.close();
  if (lessonRecall.open) lessonRecall.close();
  if (sourcesDialog.open) sourcesDialog.close();
  article.hidden = true;
  primary.replaceChildren();
  sourceList.replaceChildren();
  focusSource.replaceChildren();
  for (const field of ['topic', 'why', 'idea', 'example', 'passage-text', 'exercise', 'question', 'answer']) text(field, '');
  updateRemoveAction();
  if (!dateInput.validity.valid) {
    status.textContent = 'Choose a review date.';
    return;
  }
  status.textContent = 'Opening your replay…';
  try {
    let result = await readDay(day);
    if (id !== request) return;
    if (fallbackDate && !hasReview(result)) {
      const fallback = await readDay(fallbackDate);
      if (id !== request || dateInput.value !== day) return;
      const earlier = hasReview(fallback) ? { date: fallbackDate, result: fallback }
        : await readEarlierReview(day, () => id === request && dateInput.value === day);
      if (id !== request || dateInput.value !== day) return;
      if (earlier) {
        result = earlier.result;
        day = earlier.date;
        dateInput.value = day;
        openedDate = day;
      }
    }
    const [replay, saved] = result;
    const reflection = saved.status === 'fulfilled' ? saved.value : undefined;
    if (replay.status === 'rejected' && !reflection) throw replay.reason;
    const replayView: Awaited<ReturnType<typeof loadDailyReplay>> = replay.status === 'fulfilled'
      ? replay.value : { browserOnly: true };
    const { bundle, browserOnly, removal, companionLoadFailed } = replayView;
    removalState = removal;
    removeButton.textContent = 'Remove this day';
    if (removal) {
      if (removal === 'pending') {
        status.textContent = 'Removed from this browser. If you use the desktop companion, its copy is removed when it next connects.';
        removeButton.textContent = 'Retry desktop removal';
      } else if (removal === 'archived') {
        status.textContent = 'This date was marked as removed in the restored browser backup.';
        removeButton.textContent = 'Remove desktop copy';
      } else {
        status.textContent = 'This day was removed from the browser and local companion.';
      }
      return;
    }
    if (!bundle && reflection) {
      status.textContent = companionLoadFailed
        ? 'Could not open the companion recap. Showing your saved reflection.'
        : 'Showing your saved reflection for this date.';
      editor?.show(day, '', reflection);
      if (focusWhenRequested && document.activeElement === focusWhenRequested) {
        document.getElementById('reflection-heading')!.focus();
      }
      return;
    }
    if (!bundle) {
      sampleLink.hidden = false;
      status.textContent = companionLoadFailed
        ? 'Could not open this day from the local companion. Try again.'
        : browserOnly ? 'No browser captures for this day. Choose another date or connect the local companion.'
        : 'No captures for this day. Choose another date.';
      return;
    }
    status.textContent = companionLoadFailed
      ? 'Could not open the companion recap. Showing captures saved in this browser.'
      : browserOnly ? 'Showing pages saved in this browser.' : '';
    const prompt = prepareReplay(bundle, replayView, selection);
    editor?.show(day, prompt, reflection);
    playLinkedVideo();
    if (focusWhenRequested && document.activeElement === focusWhenRequested) {
      document.getElementById(destination === 'reflection' ? 'reflection-heading' : 'topic')!.focus();
    }
  } catch {
    if (id === request) status.textContent = 'Could not open this day. Try again.';
  } finally {
    if (id === request) {
      openingDay = false;
      updateRemoveAction();
    }
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const focused = document.activeElement;
  void openDay(focused instanceof HTMLElement && form.contains(focused) ? focused : undefined);
});
dateInput.addEventListener('change', () => { void openDay(); });

for (const [id, date] of [['review-today', captureDate], ['review-yesterday', previousReplayDate]] as const) {
  const button = document.getElementById(id)!;
  button.addEventListener('click', () => {
    dateInput.value = date();
    void openDay(button);
  });
}

async function finishRemoval(date: string) {
  if (!date || removingDates.has(date)) return;
  removingDates.add(date);
  if (openedDate === date) updateRemoveAction();
  try {
    await recordDayRemoval(date);
    if (openedDate === date) void openDay();
    await browser.runtime.sendMessage({ action: 'syncCaptures' }).catch(() => {});
    if (openedDate === date) await openDay();
  } catch {
    if (openedDate === date) status.textContent = 'Could not remove the browser data.';
  } finally {
    removingDates.delete(date);
    if (openedDate === date) updateRemoveAction();
  }
}

removeButton.addEventListener('click', () => {
  if (removeButton.disabled || removeButton.hasAttribute('aria-disabled')) return;
  if (removalState === 'pending') {
    void finishRemoval(openedDate);
  } else {
    confirmingDate = openedDate;
    text('remove-title', `Remove ${confirmingDate}?`);
    confirmation.showModal();
  }
});

function closeRemovalDialog(remove: boolean) {
  const date = confirmingDate;
  confirmingDate = '';
  confirmation.close();
  if (date === openedDate && document.activeElement === document.body && !removeButton.disabled) removeButton.focus();
  if (remove) void finishRemoval(date);
}

confirmation.addEventListener('submit', event => {
  event.preventDefault();
  closeRemovalDialog(event.submitter instanceof HTMLButtonElement && event.submitter.value === 'remove');
});
confirmation.addEventListener('cancel', event => {
  event.preventDefault();
  closeRemovalDialog(false);
});

function downloadJson(file: string, data: object) {
  downloadBlob(file, new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
}

function downloadBlob(file: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  downloadFile(file, url);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadFile(file: string, url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = file;
  link.click();
}

document.getElementById('download')!.addEventListener('click', () => {
  if (displayed) downloadJson(`${displayed.date}.second-brain.json`, displayed);
});

const backup = document.querySelector<HTMLButtonElement>('#backup')!;
const rangeForm = document.querySelector<HTMLFormElement>('#backup-range')!;
const backupStart = document.querySelector<HTMLInputElement>('#backup-start')!;
const backupEnd = document.querySelector<HTMLInputElement>('#backup-end')!;
const backupSelected = document.querySelector<HTMLButtonElement>('#backup-selected')!;
const restore = document.querySelector<HTMLButtonElement>('#restore-backup')!;
const backupFile = document.querySelector<HTMLInputElement>('#backup-file')!;
const phoneBackupLimit = 16 * 1024 * 1024;

function setBackupPending(pending: boolean) {
  backup.disabled = pending;
  backupSelected.disabled = pending;
  restore.disabled = pending;
}

async function exportBackup(range?: { start: string; end: string }) {
  if (backup.disabled) return;
  setBackupPending(true);
  text('backup-status', '');
  try {
    const archive = await createBrowserBackup(range);
    if (!(Object.keys(archive.captures).length || Object.keys(archive.reflections).length || archive.removedDates.length)) {
      text('backup-status', range ? 'There is no browser data in those dates.' : 'There is no browser data to back up.');
      return;
    }
    const filename = range ? `second-brain-browser-backup-${range.start}-to-${range.end}.json` : 'second-brain-browser-backup.json';
    const file = new Blob([JSON.stringify(archive) + '\n'], { type: 'application/json' });
    downloadBlob(filename, file);
    text('backup-status', file.size > phoneBackupLimit
      ? 'Browser backup download started. For phone restore, export a date range that fits within 16 MB.'
      : 'Browser backup download started.');
  } catch (error) {
    text('backup-status', error instanceof RangeError ? error.message : 'Could not read the browser library.');
  } finally {
    setBackupPending(false);
  }
}

backup.addEventListener('click', () => { void exportBackup(); });
rangeForm.addEventListener('submit', event => {
  event.preventDefault();
  void exportBackup({ start: backupStart.value, end: backupEnd.value });
});

restore.addEventListener('click', () => backupFile.click());
backupFile.addEventListener('change', async () => {
  const file = backupFile.files?.[0];
  backupFile.value = '';
  if (!file) return;
  setBackupPending(true);
  text('backup-status', 'Restoring browser backup…');
  try {
    let archive: unknown;
    try {
      archive = JSON.parse(await file.text());
    } catch {
      throw new Error('Could not read the JSON backup file.');
    }
    const restored = await restoreBrowserBackup(archive);
    const updates = [
      restored.captures ? `${restored.captures} ${restored.captures === 1 ? 'capture' : 'captures'}` : '',
      restored.reflections ? `${restored.reflections} ${restored.reflections === 1 ? 'reflection' : 'reflections'}` : '',
      restored.archivedDates ? `${restored.archivedDates} removed-date ${restored.archivedDates === 1 ? 'record' : 'records'}` : '',
    ].filter(Boolean);
    const message = updates.length ? `Restored ${updates.join(', ')}.` : 'The browser library is already up to date.';
    const skipped = restored.excludedDates
      ? ` Skipped ${restored.excludedDates} ${restored.excludedDates === 1 ? 'date' : 'dates'} marked as removed.` : '';
    text('backup-status', message + skipped);
    if (updates.length && !editor?.hasDraft() && !recallResponse.value.trim()) void openDay();
  } catch (error) {
    text('backup-status', error instanceof Error ? error.message : 'Could not restore the browser backup.');
  } finally {
    setBackupPending(false);
  }
});

const reminders = document.querySelector<HTMLInputElement>('#replay-reminders')!;
let changingReminder = false;
async function loadReminderSetting() {
  try {
    const enabled = await replayRemindersEnabled();
    if (!changingReminder) reminders.checked = enabled;
  } catch {
    text('reminder-status', 'Could not read the reminder setting.');
  } finally {
    if (!changingReminder) reminders.disabled = false;
  }
}

reminders.addEventListener('change', async () => {
  const turningOn = reminders.checked;
  reminders.disabled = true;
  changingReminder = true;
  text('reminder-status', '');
  try {
    if (turningOn && !await enableReplayReminders()) {
      reminders.checked = false;
      text('reminder-status', 'Notifications are blocked. Allow them to receive reminders.');
    } else if (!turningOn) {
      await removeReplayReminderPermission();
    }
  } catch {
    text('reminder-status', 'Could not change the reminder setting.');
  } finally {
    changingReminder = false;
    await loadReminderSetting();
  }
});

if (sampleMode) {
  showSample();
} else {
  form.hidden = false;
  document.getElementById('review-shortcuts')!.hidden = false;
  document.getElementById('personal-replay-settings')!.hidden = false;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[REPLAY_REMINDERS_KEY]) void loadReminderSetting();
    if (hasReflectionChange(changes)) void editor?.refreshDates();
    if (changedDayRemoval(changes, openedDate)) void openDay();
  });
  void loadReminderSetting();
  void initializeDailyVideoSettings();
  void editor?.refreshDates();
  dateInput.value = query.get('date') ?? '';
  if (dateInput.value) void openDay(undefined, undefined, location.hash === '#reflection-heading' ? 'reflection' : 'lesson');
  else {
    const now = new Date();
    dateInput.value = previousReplayDate(now);
    void openDay(undefined, captureDate(now));
  }
}
