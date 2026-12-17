import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ReplayBundle } from '@second-brain/shared/schemas';
import { closeDatabase, getDatabase } from '../../src/db/connection.js';
import { migrate } from '../../src/db/migrate.js';
import { saveDatedCaptures } from '../../src/db/operations.js';
import { ReplayChanged, sendReplayVideo, sendStandaloneReplay } from '../../src/messaging/replay-video.js';
import { removeDay } from '../../src/privacy/remove-day.js';
import { readReplay } from '../../src/replay/read.js';
import { getSourceReview } from '../../src/replay/source-lesson.js';
import { buildReplayStoryboard } from '../../src/replay/storyboard.js';
import { ensureReplayMedia, replayVideoDigest, saveReplayVideo } from '../../src/replay/video.js';
import { renderVideo } from '../../src/replay/video-tools.js';

vi.mock('../../src/replay/video-tools.js', () => ({ renderVideo: vi.fn() }));

const date = '2026-11-18';
const storyboard = {
  title: 'Source review',
  minimumDuration: 300,
  scenes: [],
};
const validVideo = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.from('Media payload')]);

const source = { url: 'https://example.org/tree', title: 'Shade', domain: 'example.org', source: 'manual' as const };
const lesson = {
  sourceUrl: source.url, topic: 'Where is the shade?', why: 'Compare the two sites.', idea: 'Measure at the same height.',
  exercise: 'Pick two sites.', question: 'Which height should you use?', answer: 'Use the same height.',
};
const focused: ReplayBundle = { format: 'second-brain-replay', version: 1, date, captures: [source], lesson };

function savePassage(text: string, savedAt: number) {
  const db = getDatabase();
  try {
    migrate(db);
    saveDatedCaptures(db, [{ date, capture: { ...source, timestamp: 1, passage: { text, savedAt } } }]);
    if (savedAt === 1) {
      db.prepare('INSERT INTO source_lessons (date, url, lesson) VALUES (?, ?, ?)')
        .run(date, source.url, JSON.stringify(lesson));
    }
  } finally {
    closeDatabase(db);
  }
}

it('repairs incomplete replay files and preserves other files in the cache folder', async () => {
  const recaps = path.join(await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!), 'recaps');
  const digest = await replayVideoDigest(JSON.stringify(storyboard), 'webm');
  const directory = path.join(recaps, date + '-video', digest);
  await fs.mkdir(directory, { recursive: true });
  const video = path.join(directory, 'replay.webm');
  const captions = path.join(directory, 'replay.vtt');
  const notes = path.join(directory, 'notes.txt');
  await fs.writeFile(video, 'Truncated');
  await fs.writeFile(notes, 'My notes');

  const render = vi.mocked(renderVideo).mockImplementation(async ([, , output]) => {
    await fs.writeFile(output, validVideo);
    await fs.writeFile(path.join(path.dirname(output), 'replay.vtt'), 'WEBVTT\n\n');
  });
  await expect(ensureReplayMedia(recaps, date, storyboard)).resolves.toBe(directory);
  expect(await fs.readFile(video)).toEqual(validVideo);
  expect(await fs.readFile(captions, 'utf8')).toBe('WEBVTT\n\n');
  expect(await fs.readFile(notes, 'utf8')).toBe('My notes');

  await expect(ensureReplayMedia(recaps, date, storyboard)).resolves.toBe(directory);
  expect(render).toHaveBeenCalledTimes(1);
  await fs.writeFile(captions, 'Broken WebVTT');
  await expect(ensureReplayMedia(recaps, date, storyboard)).resolves.toBe(directory);
  expect(render).toHaveBeenCalledTimes(2);

  await fs.unlink(captions);
  await fs.mkdir(captions);
  await expect(ensureReplayMedia(recaps, date, storyboard)).rejects.toThrow('not a regular file');
  expect(await fs.readFile(notes, 'utf8')).toBe('My notes');
  expect((await fs.readdir(recaps)).filter(name => name.startsWith('.second-brain-video-'))).toEqual([]);
});

it('shares a render between simultaneous requests and retries after a failure', async () => {
  const recaps = path.join(await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!), 'recaps');
  const render = vi.mocked(renderVideo).mockClear();
  render.mockRejectedValueOnce(new Error('Encoder stopped'));
  await expect(ensureReplayMedia(recaps, date, storyboard)).rejects.toThrow('Encoder stopped');
  render.mockImplementation(async ([, , output]) => {
    await fs.writeFile(output, validVideo);
    await fs.writeFile(path.join(path.dirname(output), 'replay.vtt'), 'WEBVTT\n\n');
  });
  const [first, second] = await Promise.all([
    ensureReplayMedia(recaps, date, storyboard),
    ensureReplayMedia(recaps, date, storyboard),
  ]);
  expect(first).toBe(second);
  expect(render).toHaveBeenCalledTimes(2);
});

it('lets a guided desktop video return to the evidence available for recall', async () => {
  const recaps = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'recaps');
  const replay: ReplayBundle = { format: 'second-brain-replay', version: 1, date, captures: [source] };
  vi.mocked(renderVideo).mockImplementation(async ([, input, video]) => {
    const board = JSON.parse(await fs.readFile(input, 'utf8')) as { scenes: { title: string }[] };
    const chapters = JSON.stringify(board.scenes.map(({ title }, index) => ({ title, start: index * 30 })));
    await fs.writeFile(video, validVideo);
    await fs.writeFile(path.join(path.dirname(video), 'replay.vtt'), `WEBVTT\n\nNOTE Second Brain chapters\n${chapters}\n\n`);
  });
  const page = path.join(recaps, `${date}-video.html`);
  await saveReplayVideo(page, date, buildReplayStoryboard(replay), replay);
  const unannotated = await fs.readFile(page, 'utf8');
  expect(unannotated).toContain('What backs up your idea? What remains uncertain?');
  expect(unannotated).toContain('Check your answer against the original source in Daily Replay.');
  expect(unannotated).toContain('id="view-visits">1 captured item');
  expect(unannotated).toContain('data-review-visit aria-label="Review Shade"');
  expect(unannotated).not.toContain('id="review-passage"');

  const text = 'Measure at the same height.';
  await saveReplayVideo(page, date, buildReplayStoryboard(replay, { url: source.url, text }), replay);
  const annotated = await fs.readFile(page, 'utf8');
  expect(annotated).toContain('id="start-recall"');
  expect(annotated).toContain('id="review-passage" type="button" data-chapter-start="30" disabled>Check the saved passage');
  expect(annotated).not.toContain('id="recall-answer"');

  await saveReplayVideo(page, date, buildReplayStoryboard(replay, { url: source.url, text, cached: true }), replay);
  const cached = await fs.readFile(page, 'utf8');
  expect(cached).toContain('id="review-passage" type="button" data-chapter-start="30" disabled>Check the captured excerpt');
  expect(cached).not.toContain('id="recall-answer"');
});

it('embeds the cached phone movie and captions in a standalone daily replay', async () => {
  const output = await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!);
  const recaps = path.join(output, 'recaps');
  await fs.writeFile(path.join(output, 'config.json'), JSON.stringify({ outputDir: output }));
  const video = Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftypisom')]);
  const board = buildReplayStoryboard(focused);
  const chapterMarks = board.scenes.map(({ title }, index) => ({ title, start: index * 30 }));
  const captions = `WEBVTT\n\nNOTE Second Brain chapters\n${JSON.stringify(chapterMarks)}\n\n`;
  const render = vi.mocked(renderVideo).mockClear().mockImplementation(async ([, , destination]) => {
    await fs.writeFile(destination, video);
    await fs.writeFile(path.join(path.dirname(destination), 'replay.vtt'), captions);
  });
  const media = await ensureReplayMedia(recaps, date, board, 'mp4', focused);
  const original = await fs.readFile(path.join(media!, 'replay.mp4'));
  const page = path.join(recaps, `${date}-standalone.html`);
  await saveReplayVideo(page, date, board, focused, 'standalone');
  const html = await fs.readFile(page, 'utf8');
  expect(render).toHaveBeenCalledTimes(1);
  const embedded = Array.from(html.matchAll(/data:video\/mp4;base64,([A-Za-z0-9+/=]+)/gu));
  expect(embedded).toHaveLength(1);
  expect(Buffer.from(embedded[0][1], 'base64')).toEqual(original);
  expect(html).toContain('data:text/vtt;base64,' + Buffer.from(captions).toString('base64'));
  expect(html).toContain('data-filename="' + date + '.second-brain.mp4"');
  expect(html).toContain(lesson.question);
  expect(html).toContain('data-topic="' + lesson.topic + '"');
  expect(html).toContain('id="download-replay-reflection" disabled');
  expect(html).toContain('<summary>Read the video transcript</summary>');
  expect(html).toContain('data-chapter-start="30" aria-label="Jump to ' + chapterMarks[1].title + ' at 0:30"');
  expect(html).toContain('<p>' + board.scenes[1].speech[0] + '</p>');
  expect(html).not.toContain(date + '-mobile-video/');
  const chunks: Buffer[] = [];
  await sendStandaloneReplay(focused, output, async frame => {
    if (frame.kind === 'chunk') chunks.push(Buffer.from(frame.data, 'base64'));
  });
  expect(Buffer.concat(chunks).toString()).toBe(html);
  const send = vi.fn(async () => removeDay(date));
  await expect(sendStandaloneReplay(focused, output, send)).rejects.toBeInstanceOf(ReplayChanged);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ kind: 'start', bytes: Buffer.byteLength(html) });
  await expect(fs.stat(page)).rejects.toMatchObject({ code: 'ENOENT' });
  await saveReplayVideo(page, date, board, focused, 'standalone');
  await expect(fs.stat(page)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('discards video output when the selected passage changes during rendering', async () => {
  const output = await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!);
  const recaps = path.join(output, 'recaps');
  savePassage('Measure at the same height.', 1);
  const review = getSourceReview(date, source.url)!;
  expect(review.isLessonCurrent).toBeTypeOf('function');
  vi.mocked(renderVideo).mockImplementationOnce(async ([, , video]) => {
    savePassage('Measure around sunset instead.', 2);
    await fs.writeFile(video, validVideo);
    await fs.writeFile(path.join(path.dirname(video), 'replay.vtt'), 'WEBVTT\n\n');
  });
  await expect(ensureReplayMedia(recaps, date, buildReplayStoryboard(focused), 'webm', undefined, review.isLessonCurrent))
    .resolves.toBeUndefined();
  expect(await fs.readdir(recaps)).toEqual([]);
  const send = vi.fn();
  await expect(sendReplayVideo(focused, output, send, 'webm', review.isLessonCurrent)).rejects.toBeInstanceOf(ReplayChanged);
  expect(send).not.toHaveBeenCalled();
});

it.each(['selected-passage', 'daily'])('stops sending a cached %s video when the passage changes during transfer', async (mode) => {
  const output = await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!);
  savePassage('Measure at the same height.', 1);
  const daily = (await readReplay(date, output))!;
  const bundle = mode === 'daily' ? daily.bundle : focused;
  const isCurrent = mode === 'daily' ? daily.isCurrent : getSourceReview(date, source.url)!.isLessonCurrent;
  expect(isCurrent).toBeTypeOf('function');
  vi.mocked(renderVideo).mockImplementationOnce(async ([, , video]) => {
    await fs.writeFile(video, validVideo);
    await fs.writeFile(path.join(path.dirname(video), 'replay.vtt'), 'WEBVTT\n\n');
  });
  await ensureReplayMedia(path.join(output, 'recaps'), date, buildReplayStoryboard(bundle));
  const send = vi.fn(async () => savePassage('Measure around sunset instead.', 2));
  await expect(sendReplayVideo(bundle, output, send, 'webm', isCurrent)).rejects.toBeInstanceOf(ReplayChanged);
  expect(send).toHaveBeenCalledExactlyOnceWith({ kind: 'start', bytes: validVideo.length, captions: 'WEBVTT\n\n' });
});

it('removes private scratch files while a video is being generated', async () => {
  const output = await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!);
  const recaps = path.join(output, 'recaps');
  await fs.writeFile(path.join(output, 'config.json'), JSON.stringify({ outputDir: output }));
  let remainingAtRemoval: string[] | undefined;
  const render = vi.mocked(renderVideo).mockClear().mockImplementationOnce(async ([, input, video, mode]) => {
    expect(mode).toBe('--managed-workdir');
    const stage = path.dirname(input);
    await fs.mkdir(path.join(stage, 'daily-replay-scratch'));
    await fs.writeFile(path.join(stage, 'daily-replay-scratch', 'narration.wav'), 'unfinished narration');
    await removeDay(date);
    remainingAtRemoval = await fs.readdir(recaps);
    await fs.writeFile(video, validVideo);
  });
  await expect(ensureReplayMedia(recaps, date, storyboard)).resolves.toBeUndefined();
  expect(render).toHaveBeenCalledOnce();
  expect(remainingAtRemoval).toEqual([]);
  expect(await fs.readdir(recaps)).toEqual([]);
});

it('declines to stage video outside the recap directory through a symlink', async () => {
  const output = await fs.realpath(process.env.SECOND_BRAIN_DATA_DIR!);
  const other = path.join(output, 'other');
  const recaps = path.join(output, 'recaps');
  await fs.mkdir(other);
  await fs.symlink(other, recaps);
  await expect(ensureReplayMedia(recaps, date, storyboard)).rejects.toThrow('not a regular directory');
  expect(await fs.readdir(other)).toEqual([]);
});
