import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { sampleChapters } from '@second-brain/shared/sample-replay';
import { readReplayChapters } from '@second-brain/shared/schemas';

const originalURL = window.location.href;
afterEach(() => {
  window.history.replaceState(null, '', originalURL);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('opens the bundled sample without reading the browser library or contacting the companion', async () => {
  document.body.innerHTML = readFileSync('entrypoints/replay/index.html', 'utf8')
    .split('<body>')[1].split('</body>')[0];
  window.history.replaceState(null, '', '?sample=1');
  const playback = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const downloads: { file: string; url: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ file: this.download, url: this.href });
  });
  chrome.runtime.sendNativeMessage = vi.fn() as any;

  await import('../entrypoints/replay/main');
  expect(document.querySelector('#mode')?.textContent).toContain('Fictional activity');
  expect(document.querySelector<HTMLElement>('#worked-example')?.hidden).toBe(false);
  expect(document.querySelector('#example')?.textContent).toContain('45°C');
  expect(document.querySelectorAll('#sources > li')).toHaveLength(9);
  expect(document.querySelector<HTMLElement>('#personal-replay-settings')?.hidden).toBe(true);
  expect(chrome.storage.local.get).not.toHaveBeenCalled();
  expect(chrome.runtime.sendNativeMessage).not.toHaveBeenCalled();

  const phoneDownload = document.querySelector<HTMLButtonElement>('#save-phone-video')!;
  expect(phoneDownload.hidden).toBe(false);
  phoneDownload.click();
  expect(downloads).toEqual([{
    file: 'second-brain-sample.second-brain.mp4',
    url: 'chrome-extension://mock-id/demo/heat-map.second-brain.mp4',
  }]);
  expect(playback).not.toHaveBeenCalled();

  const picker = document.querySelector<HTMLSelectElement>('#focus-source')!;
  picker.value = picker.options[1].value;
  picker.dispatchEvent(new Event('change'));
  expect(document.querySelector<HTMLElement>('#replay-video')?.hidden).toBe(true);
  expect(phoneDownload.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('#worked-example')?.hidden).toBe(true);
  expect(document.querySelector('#primary-source')?.textContent).toContain(picker.options[1].text);
  picker.value = '';
  picker.dispatchEvent(new Event('change'));
  expect(document.querySelector<HTMLElement>('#worked-example')?.hidden).toBe(false);
  const videoRecall = document.querySelector<HTMLButtonElement>('#recall-from-video')!;
  expect(videoRecall.hidden).toBe(true);

  document.querySelector<HTMLButtonElement>('#watch-video')?.click();
  const player = document.querySelector<HTMLVideoElement>('#video-player')!;
  expect(player.getAttribute('src')).toBe('chrome-extension://mock-id/demo/heat-map.webm');
  expect(player.querySelector('track')?.getAttribute('src')).toBe('chrome-extension://mock-id/demo/heat-map.vtt');
  expect(player.hidden).toBe(false);
  expect(playback).toHaveBeenCalledOnce();
  expect(phoneDownload.parentElement?.id).toBe('video-actions');

  const visitsButton = document.querySelector<HTMLButtonElement>('#sources-from-video')!;
  const visitsDialog = document.querySelector<HTMLDialogElement>('#sources-dialog')!;
  visitsDialog.showModal = () => { visitsDialog.open = true; };
  visitsDialog.close = () => { visitsDialog.open = false; };
  expect(visitsButton.hidden).toBe(false);
  visitsButton.click();
  expect(pause).toHaveBeenCalledOnce();
  expect(visitsDialog.open).toBe(true);
  expect(document.querySelector('#sources-heading')?.textContent).toBe('9 example visits');
  const deepDive = document.querySelector('#sources a[href="https://www.epa.gov/heatislands/what-are-heat-islands"]');
  expect(deepDive?.closest('li')?.textContent).toContain('Deep-dive source');
  visitsDialog.close();

  Object.defineProperty(player, 'duration', { value: 300 });
  player.dispatchEvent(new Event('loadedmetadata'));
  const chapters = document.querySelector<HTMLSelectElement>('#video-chapter')!;
  expect(chapters.disabled).toBe(false);
  const expectedChapters = readReplayChapters(readFileSync('public/demo/heat-map.vtt', 'utf8'));
  expect(sampleChapters).toEqual(expectedChapters);
  expect(Array.from(chapters.options).slice(1).map(option => option.textContent)).toEqual(
    expectedChapters.map(chapter => chapter.title),
  );
  const recall = sampleChapters.find(chapter => chapter.title === 'Can you explain the gap?')!;
  chapters.value = String(recall.start);
  chapters.dispatchEvent(new Event('change'));
  expect(player.currentTime).toBeCloseTo(recall.start);
  expect(chapters.value).toBe('');

  expect(videoRecall.hidden).toBe(false);
  const dialog = document.querySelector<HTMLDialogElement>('#lesson-recall')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const answer = document.querySelector<HTMLDetailsElement>('#answer-box')!;
  const response = document.querySelector<HTMLTextAreaElement>('#recall-response')!;
  expect(response.getAttribute('aria-describedby')).toBe('question');
  expect(document.getElementById('recall-draft-help')?.hidden).toBe(true);
  videoRecall.click();
  expect(pause).toHaveBeenCalledTimes(2);
  expect(dialog.open).toBe(true);
  expect(answer.open).toBe(false);
  response.value = 'It measured the surface.';
  answer.open = true;
  dialog.close();
  videoRecall.click();
  expect(answer.open).toBe(false);
  expect(response.value).toBe('It measured the surface.');
  dialog.close();

  visitsButton.click();
  const selectedReview = visitsDialog.querySelector<HTMLButtonElement>('[aria-label="Review Europa Clipper"]')!;
  selectedReview.click();
  expect(visitsDialog.open).toBe(false);
  expect(document.querySelector('#primary-source')?.textContent).toContain('Europa Clipper');
  expect(picker.value).toBe('https://science.nasa.gov/mission/europa-clipper/');
  expect(document.activeElement).toBe(document.getElementById('topic'));
  expect(player.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('#review-slides')?.hidden).toBe(false);

  document.querySelector<HTMLButtonElement>('#sources-button')!.click();
  visitsDialog.querySelector<HTMLButtonElement>('[aria-label="Review What Are Heat Islands?"]')!.click();
  expect(picker.value).toBe('');
  expect(document.querySelector<HTMLElement>('#worked-example')?.hidden).toBe(false);
  expect(chrome.runtime.sendNativeMessage).not.toHaveBeenCalled();
});
