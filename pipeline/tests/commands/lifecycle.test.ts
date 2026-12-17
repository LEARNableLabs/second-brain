import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { handleMessage } from '../../src/messaging/host.js';
import { generateCommand } from '../../src/commands/generate.js';
import { captureConversationCommand } from '../../src/commands/capture-conversation.js';
import { fetchCommand } from '../../src/commands/fetch.js';
import { getDatabase, closeDatabase } from '../../src/db/connection.js';
import { getByDate, updateStatus } from '../../src/db/operations.js';
import { getContentByDate, saveContent, saveContentError } from '../../src/db/content-operations.js';
import { localDate } from '../../src/config/date.js';
import { setLocalModelPreference } from '../../src/config/local-model.js';
import { takeOlderRecap } from '../../src/db/recap-revisions.js';
import { exportCommand } from '../../src/commands/export.js';
import { curateCommand } from '../../src/commands/curate.js';
import { recapCommand } from '../../src/commands/recap.js';
import { readReplay } from '../../src/replay/read.js';
import { buildReplayStoryboard } from '../../src/replay/storyboard.js';
import { replaySource } from '@second-brain/shared/schemas';

const complete = vi.hoisted(() => vi.fn());
const provider = vi.hoisted(() => vi.fn());
vi.mock('../../src/generators/meta-fetcher.js', () => ({ fetchAllDescriptions: vi.fn(async () => new Map()) }));
vi.mock('../../src/git/auto-commit.js', () => ({ ensureGitRepo: vi.fn(), autoCommitNotes: vi.fn() }));
vi.mock('../../src/extractors/strategy.js', () => ({ extractContent: vi.fn(() => { throw new Error('Unexpected fetch'); }) }));
vi.mock('../../src/ai/provider.js', () => ({
  LocalCurationUnavailable: class extends Error {},
  isLocalProvider: (config: { provider: string }) => config.provider === 'ollama',
  createProvider: provider,
}));

let outputDir: string;
const scheduledSummary = (summary: string, lesson: object | null = null) =>
  JSON.stringify({ summary: [summary], lesson, topicClusters: [] });

beforeEach(() => {
  provider.mockReset().mockReturnValue({ complete });
  complete.mockReset().mockImplementation(async (_prompt, format) => format
    ? scheduledSummary('A useful [[Test topic]] conversation.')
    : '## Highlights\n\nA useful [[Test topic]] conversation.');
  outputDir = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'notes');
  fs.mkdirSync(outputDir);
  fs.writeFileSync(path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'config.json'), JSON.stringify({ outputDir, llm: { provider: 'ollama' } }));
});

describe('pipeline lifecycle', () => {
  it('publishes a quoted daily lesson from a saved comparison without a model', async () => {
    fs.writeFileSync(path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'config.json'), JSON.stringify({ outputDir }));
    const date = '2026-04-10';
    const soil = 'To compare drainage in two planters, use pots of the same size. Add the same volume of water.';
    const first = { url: 'https://soil.example/guide', title: 'Comparing drainage', domain: 'soil.example',
      timestamp: 1, source: 'manual', passage: { text: soil, savedAt: 1 } };
    const second = { url: 'https://art.example/listing', title: 'Exhibition listings', domain: 'art.example',
      timestamp: 2, source: 'manual', passage: { text: 'The exhibition opened in May.', savedAt: 2 } };
    await handleMessage({ action: 'syncCaptures', captures: { [date]: [first, second] }, exportedAt: 2 });

    await recapCommand({ date, scheduled: true });
    expect(fs.readFileSync(path.join(outputDir, 'recaps', `${date}.html`), 'utf8')).toContain(soil);
    await recapCommand({ date, bundle: true });
    const exported = JSON.parse(fs.readFileSync(path.join(outputDir, 'recaps', `${date}.second-brain.json`), 'utf8'));
    expect(exported.captures).toHaveLength(2);
    expect(exported.lesson).toMatchObject({ sourceUrl: first.url, answer: `“${soil}”` });
    expect(provider).not.toHaveBeenCalled();

    await expect(handleMessage({ action: 'getSourceReview', date, sourceUrl: first.url })).resolves.toMatchObject({
      canPrepare: true, passage: { text: soil },
    });
    await expect(handleMessage({ action: 'getSourceReview', date, sourceUrl: first.url, prepare: true })).resolves.toMatchObject({
      lesson: { answer: `“${soil}”` }, evidence: { start: 0, end: soil.length },
    });
    await expect(handleMessage({ action: 'getSourceReview', date, sourceUrl: second.url })).resolves.toMatchObject({ canPrepare: false });
    expect(provider).not.toHaveBeenCalled();

    const edited = { ...first, passage: { text: 'The planter was made in May.', savedAt: 3 } };
    await handleMessage({ action: 'syncCaptures', captures: { [date]: [edited] }, exportedAt: 3 });
    await recapCommand({ date, scheduled: true });
    expect(fs.readFileSync(path.join(outputDir, 'recaps', `${date}.html`), 'utf8')).not.toContain(soil);
    await recapCommand({ date, bundle: true });
    const updated = JSON.parse(fs.readFileSync(path.join(outputDir, 'recaps', `${date}.second-brain.json`), 'utf8'));
    expect(updated.lesson).toBeUndefined();
    expect(updated.focusUrl).toBe(first.url);
  });

  it('uses the local model preference for scheduled curation and preserves the manual provider', async () => {
    const filename = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'config.json');
    const config = JSON.stringify({ outputDir, llm: { provider: 'claude-code', model: 'manual-model' } });
    fs.writeFileSync(filename, config);
    const date = '2026-04-10';
    handleMessage({ action: 'syncCaptures', captures: { [date]: [{
      url: 'https://example.org/guide', title: 'Saved guide', domain: 'example.org', timestamp: 1, source: 'manual',
    }] }, exportedAt: 1 });

    await setLocalModelPreference('chosen:latest');
    await recapCommand({ date, scheduled: true });
    expect(provider).toHaveBeenLastCalledWith({ provider: 'ollama', model: 'chosen:latest' }, true);
    await curateCommand({ date });
    expect(provider).toHaveBeenLastCalledWith({ provider: 'claude-code', model: 'manual-model' }, undefined);
    expect(fs.readFileSync(filename, 'utf8')).toBe(config);

    await setLocalModelPreference(null);
    await recapCommand({ date, scheduled: true });
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it.each([
    'I could not finish the lesson.',
    JSON.stringify({ lesson: { topic: 'An unsupported idea', why: '', evidenceStart: 4, evidenceEnd: 4,
      exampleGoal: 'compare two planters', exampleStep: 4, exerciseSituation: '', recallSituation: '' } }),
  ])('keeps a passage-backed lesson after an unusable local model response', async response => {
    const date = '2026-04-10';
    const text = 'To compare drainage in two planters, use pots of the same size. Add the same volume of water.';
    const sourceUrl = 'https://soil.example/guide';
    await handleMessage({ action: 'syncCaptures', captures: { [date]: [{
      url: sourceUrl, title: 'Comparing drainage', domain: 'soil.example', timestamp: 1, source: 'manual',
      passage: { text, savedAt: 1 },
    }] }, exportedAt: 1 });
    complete.mockResolvedValueOnce(response);
    await expect(handleMessage({ action: 'getSourceReview', date, sourceUrl, prepare: true })).resolves.toMatchObject({
      lesson: { sourceUrl, answer: `“${text}”` }, evidence: { start: 0, end: text.length },
    });
    expect(provider).toHaveBeenCalledWith({ provider: 'ollama' }, true);
    expect(complete).toHaveBeenCalledOnce();
  });

  it('keeps a saved passage first and considers other sites for a scheduled deep dive', async () => {
    const date = '2026-04-10';
    const raw = 'Apply the same number of coats to both samples. Let both samples dry before comparing them.';
    const saved = { url: 'https://paint.example/samples', title: 'Comparing paint samples', domain: 'paint.example',
      timestamp: 1, source: 'manual', passage: { text: raw, savedAt: 1000 } };
    const page = (domain: string, index: number) => ({ url: `https://${domain}/page-${index}`,
      title: `Visit ${domain} page ${index}`, domain, source: 'live', timestamp: index + 2 });
    const articles = Array.from({ length: 51 }, (_, index) => page('reference.example', index + 100));
    const transit = page('transit.example', 1);
    const transitEvidence = 'To compare the timing of two bus routes, use the same departure time. Include the walk to each stop.';
    const cultural = [transit, page('music.example', 2)];
    const captures = [saved, ...articles, ...cultural];
    handleMessage({ action: 'syncCaptures', captures: { [date]: captures }, exportedAt: 1000 });
    const db = getDatabase();
    try {
      for (const article of articles) {
        saveContent(db, article.url, date, { title: article.title, body: 'A long background article. '.repeat(70),
          contentType: 'article', wordCount: 350, extractedAt: 2 });
      }
      saveContent(db, transit.url, date, { title: transit.title, body: transitEvidence,
        contentType: 'article', wordCount: 22, extractedAt: 2 });
    } finally { closeDatabase(db); }
    complete.mockImplementationOnce(async (prompt, format) => {
      expect(Buffer.byteLength(prompt)).toBeLessThan(10_000);
      expect(format).toMatchObject({ properties: {
        summary: { maxItems: 4, items: { maxLength: 140 } },
        topicClusters: { maxItems: 4, items: { properties: {
          title: { maxLength: 60 },
          items: { maxItems: 3, items: { maxLength: 96 } },
        } } },
      } });
      expect(prompt).toContain('54 captured pages');
      expect(prompt).toContain('Capture 1: Comparing paint samples');
      expect(prompt).toContain('2. Let both samples dry before comparing them.');
      expect(prompt).toContain('Capture 3: Visit transit.example page 1');
      expect(prompt).toContain('2. Include the walk to each stop.');
      expect(prompt).toContain('music.example');
      expect(prompt).not.toContain(articles[0].url);
      return scheduledSummary('A busy day included a useful transit comparison.', {
        topic: 'Compare bus routes', why: 'Measure two plausible commutes', sourceNumber: 3,
        evidenceStart: 1, evidenceEnd: 2, exampleGoal: 'choose a bus for a weekend trip', exampleStep: 2,
        exerciseSituation: 'A visitor is weighing two ways to get to a gallery.',
        recallSituation: 'You are deciding which bus to take to a morning appointment.',
      });
    });
    await recapCommand({ date, scheduled: true });
    expect(complete).toHaveBeenCalledOnce();
    const note = fs.readFileSync(path.join(outputDir, date + '.md'), 'utf8');
    const snapshot = note.match(/### Across the day\n([\s\S]*?)\n\n### Executive Summary/)?.[1];
    expect(snapshot?.split('\n')).toEqual([
      '- Comparing paint samples · paint.example',
      '- Visit reference.example page 150 · reference.example',
      '- Visit music.example page 2 · music.example',
      '- Visit transit.example page 1 · transit.example',
    ]);
    const replay = (await readReplay(date, outputDir))!.bundle;
    expect(replay.lesson?.sourceUrl).toBe(transit.url);
    expect(replay.lesson?.answer).toBe(`“${transitEvidence}”`);
    expect(replay.captures).toHaveLength(captures.length);
  });

  it('uses locally available evidence to focus an uncurated replay and refreshes an older day', async () => {
    fs.writeFileSync(path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'config.json'), JSON.stringify({ outputDir }));
    const date = '2026-04-10';
    const article = { url: 'https://garden.example/soil', domain: 'garden.example', title: 'Reading soil moisture', timestamp: 1, source: 'live' };
    const map = { url: 'https://routes.example/map', domain: 'routes.example', title: 'Neighborhood route map', timestamp: 2, source: 'manual' };
    const listing = { url: 'https://events.example/exhibit', domain: 'events.example', title: 'Weekend exhibition', timestamp: 3, source: 'live' };
    handleMessage({ action: 'syncCaptures', captures: { [date]: [article, map, listing] }, exportedAt: 1 });
    const bundle = async () => (await readReplay(date, outputDir))!.bundle;
    await recapCommand({ date, scheduled: true });
    expect(replaySource(await bundle())?.url).toBe(map.url);
    const cutoff = '2026-04-11';
    expect(takeOlderRecap(cutoff)).toBeUndefined();

    const excerpt = 'A soil-moisture reading describes the soil around a probe at one point in time.';
    const later = 'A separate appendix lists older probe models and where they were manufactured.';
    const end = 'The appendix also includes maintenance records for the field station.';
    const body = [excerpt, ...Array<string>(6).fill(later), end].join(' ');
    const content = { title: article.title, body, contentType: 'article' as const, wordCount: 15, extractedAt: 2 };
    const db = getDatabase();
    try {
      saveContent(db, map.url, date, { title: map.title, body: 'Map, stops, parking', contentType: 'general', wordCount: 3, extractedAt: 2 });
      saveContentError(db, listing.url, date, 'Page unavailable');
      saveContent(db, article.url, date, content);
    } finally { closeDatabase(db); }
    await recapCommand({ scheduled: true });
    const { bundle: replay, videoEvidence } = (await readReplay(date, outputDir))!;
    expect(replay.focusUrl).toBe(article.url);
    expect(replay.lesson).toBeUndefined();
    expect(replay.captures.map(capture => capture.url)).toEqual([article.url, map.url, listing.url]);
    const storyboard = buildReplayStoryboard(replay, videoEvidence);
    expect(storyboard.scenes[0].panels).toContainEqual({ label: 'TODAY’S FOCUS', text: article.title });
    expect(storyboard.scenes[1]).toMatchObject({ title: 'From the captured page', speech: expect.arrayContaining([excerpt]) });
    expect(JSON.stringify(storyboard)).not.toContain(end);
    expect(storyboard.scenes.at(-1)?.speech.join(' ')).not.toContain(excerpt);
    expect(JSON.stringify(await handleMessage({ action: 'getReplay', date }))).not.toContain(excerpt);
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      await recapCommand({ date, video: true, dry: true });
      expect(output.mock.lastCall?.[0]).toContain(excerpt);
      await recapCommand({ date, mp4: true, dry: true });
      expect(output.mock.lastCall?.[0]).not.toContain(excerpt);
    } finally {
      output.mockRestore();
    }
    const slideshow = fs.readFileSync(path.join(outputDir, 'recaps', `${date}.html`), 'utf8');
    expect(slideshow).toContain(`<summary>Check against the source</summary><p><a href="${article.url}"`);
    expect(slideshow).not.toContain(excerpt);
    await recapCommand({ date, bundle: true });
    expect(fs.readFileSync(path.join(outputDir, 'recaps', `${date}.second-brain.json`), 'utf8')).not.toContain(excerpt);
    const check = getDatabase();
    try { saveContent(check, article.url, date, { ...content, extractedAt: 3 }); }
    finally { closeDatabase(check); }
    expect(takeOlderRecap(cutoff)).toBeUndefined();

    const approach = 'To compare soil moisture in different planters, use matching sensors. Take the same number of readings in each planter.';
    const background = 'The shop has more planter boxes arriving next week.';
    const edited = getDatabase();
    try {
      saveContent(edited, listing.url, date, { title: listing.title, body: 'The autumn exhibition opened on Saturday.',
        contentType: 'article', wordCount: 6, extractedAt: 4 });
      saveContent(edited, article.url, date, { ...content, body: `${background} ${approach}`, extractedAt: 4 });
    }
    finally { closeDatabase(edited); }
    await recapCommand({ scheduled: true });
    const lesson = (await bundle()).lesson;
    expect(lesson).toMatchObject({ sourceUrl: article.url, answer: `“${approach}”` });
    expect(lesson?.example).toContain(approach);
    const taught = fs.readFileSync(path.join(outputDir, 'recaps', `${date}.html`), 'utf8');
    expect(taught).toContain(approach);
    expect(taught).not.toContain(background);
    await recapCommand({ date, bundle: true });
    expect(fs.readFileSync(path.join(outputDir, 'recaps', `${date}.second-brain.json`), 'utf8')).not.toContain(background);
    expect(provider).not.toHaveBeenCalled();

    const mapProcedure = 'To compare route lengths, use the same map scale for both routes.';
    const manual = getDatabase();
    try { saveContent(manual, map.url, date, { title: map.title, body: mapProcedure, contentType: 'article', wordCount: 13, extractedAt: 5 }); }
    finally { closeDatabase(manual); }
    expect((await bundle()).lesson).toMatchObject({ sourceUrl: map.url, answer: `“${mapProcedure}”` });

    const passage = { text: 'The map’s dashed line marks a staircase.', savedAt: 6 };
    handleMessage({ action: 'syncCaptures', captures: { [date]: [{ ...map, passage }] }, exportedAt: 6 });
    expect((await bundle()).lesson).toMatchObject({ sourceUrl: article.url, answer: `“${approach}”` });
    expect((await readReplay(date, outputDir))?.passages).toContainEqual({ url: map.url, ...passage });

    const revised = getDatabase();
    try { saveContent(revised, article.url, date, { ...content, body: background, extractedAt: 7 }); }
    finally { closeDatabase(revised); }
    const guided = await bundle();
    expect(guided.focusUrl).toBe(map.url);
    expect(guided.lesson).toBeUndefined();
  });

  it('catches up one older day per scheduled run and refreshes a completed day after a late capture', async () => {
    fs.writeFileSync(path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'config.json'), JSON.stringify({ outputDir }));
    const dayAgo = (days: number) => {
      const date = new Date();
      date.setDate(date.getDate() - days);
      return localDate(date);
    };
    const [today, yesterday, recent, older] = [0, 1, 2, 3].map(dayAgo);
    const page = (title: string) => ({ url: `https://example.org/${title.replaceAll(' ', '-')}`, title,
      domain: 'example.org', timestamp: 1, source: 'manual' });
    handleMessage({ action: 'syncCaptures', captures: { [today]: [page('Today only')], [yesterday]: [page('Yesterday')],
      [recent]: [page('Previous day')], [older]: [page('Older day')] }, exportedAt: 1 });
    const recapFile = (date: string) => path.join(outputDir, 'recaps', `${date}.html`);
    await recapCommand({ scheduled: true });
    expect(fs.existsSync(recapFile(yesterday))).toBe(true);
    expect(fs.existsSync(recapFile(recent))).toBe(true);
    expect(fs.existsSync(recapFile(older))).toBe(false);
    expect(fs.existsSync(recapFile(today))).toBe(false);
    handleMessage({ action: 'syncCaptures', captures: { [recent]: [page('Late sync example')] }, exportedAt: 2 });
    await recapCommand({ scheduled: true });
    expect(fs.existsSync(recapFile(older))).toBe(true);
    await recapCommand({ scheduled: true });
    expect(fs.readFileSync(recapFile(recent), 'utf8')).toContain('Late sync example');
    expect(takeOlderRecap(yesterday)).toBeUndefined();
  });

  it('leaves a day pending when a capture arrives while curation is running', async () => {
    const date = '2026-04-10';
    const entry = { url: 'https://example.org/first', title: 'First', domain: 'example.org', timestamp: 1, source: 'manual' };
    handleMessage({ action: 'syncCaptures', captures: { [date]: [entry] }, exportedAt: 1 });
    complete.mockImplementationOnce(async () => {
      handleMessage({ action: 'syncCaptures', captures: { [date]: [{ ...entry, url: 'https://example.org/late', title: 'Late arrival' }] }, exportedAt: 2 });
      return scheduledSummary('Stale summary');
    });
    await recapCommand({ date, scheduled: true });
    expect(fs.existsSync(path.join(outputDir, `${date}.md`))).toBe(false);
    const file = path.join(outputDir, 'recaps', `${date}.html`);
    expect(fs.existsSync(file)).toBe(false);
    await recapCommand({ date, scheduled: true });
    expect(fs.readFileSync(file, 'utf8')).toContain('Late arrival');
    expect(takeOlderRecap('2026-04-11')).toBeUndefined();
  });

  it('keeps the current note when a passage changes during direct scheduled curation', async () => {
    const date = '2026-04-10';
    const entry = { url: 'https://example.org/guide', title: 'Field guide', domain: 'example.org',
      timestamp: 1, source: 'manual' };
    const sync = (text: string, savedAt: number) => handleMessage({
      action: 'syncCaptures', captures: { [date]: [{ ...entry, passage: { text, savedAt } }] }, exportedAt: savedAt,
    });
    const initial = 'Record the reading before opening the cover.';
    const edited = 'Let the sensor settle before recording the reading.';
    await sync(initial, 1);
    await generateCommand({ date, localOnly: true });
    const note = path.join(outputDir, `${date}.md`);
    const previous = fs.readFileSync(note, 'utf8');

    complete.mockImplementationOnce(async () => {
      await sync(edited, 2);
      return scheduledSummary(initial);
    }).mockResolvedValueOnce(scheduledSummary(edited));

    await expect(curateCommand({ date, scheduled: true })).resolves.toBe(false);
    expect(fs.readFileSync(note, 'utf8')).toBe(previous);
    await expect(curateCommand({ date, scheduled: true })).resolves.toBe(true);
    expect(complete.mock.calls[1][0]).toContain(edited);
    expect(fs.readFileSync(note, 'utf8')).toContain(edited);
    expect(fs.readFileSync(note, 'utf8')).not.toContain(initial);
  });

  it('refreshes yesterday’s lesson after late passage sync and skips unchanged scheduled prompts', async () => {
    const date = '2026-04-10';
    const url = 'https://example.com/shade';
    const capture = { url, title: 'Shade', domain: 'example.com', timestamp: 1, source: 'manual' };
    const sync = (text: string, savedAt: number) => handleMessage({
      action: 'syncCaptures', captures: { [date]: [{ ...capture, passage: { text, savedAt } }] }, exportedAt: savedAt,
    });
    const first = 'Take a reading before the group arrives.';
    const late = 'Measure both locations at the same time of day.';
    const lesson = (evidenceNumber: number) => scheduledSummary('A shade guide', {
      topic: 'Measure shade', sourceNumber: 1, why: 'You saved this guide',
      exampleGoal: 'compare two parks', exampleStep: evidenceNumber,
      exerciseSituation: 'A gardener compares a shed with the lawn.',
      recallSituation: 'A renter compares two balconies.', evidenceStart: evidenceNumber, evidenceEnd: evidenceNumber,
    });
    complete.mockResolvedValueOnce(lesson(1))
      .mockResolvedValueOnce(lesson(2))
      .mockResolvedValueOnce(lesson(1));
    sync(first, 1);
    await recapCommand({ date, scheduled: true });
    await generateCommand({ date, localOnly: true });
    await recapCommand({ date, scheduled: true });
    expect(complete).toHaveBeenCalledTimes(1);

    sync(late, 2);
    expect(await handleMessage({ action: 'getReplay', date })).toMatchObject({
      replay: { focusUrl: url }, passage: { text: late },
    });
    expect((await readReplay(date, outputDir))?.bundle.lesson).toBeUndefined();
    await recapCommand({ date, bundle: true });
    const exported = fs.readFileSync(path.join(outputDir, 'recaps', `${date}.second-brain.json`), 'utf8');
    expect(exported).not.toContain(first);
    expect(JSON.parse(exported).focusUrl).toBe(url);
    await recapCommand({ date, scheduled: true });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[1][0]).toContain(late);
    expect(complete.mock.calls[1][1].properties.lesson).toBeDefined();
    const slideshow = path.join(outputDir, 'recaps', `${date}.html`);
    expect(fs.readFileSync(slideshow, 'utf8')).not.toContain(first);
    expect(fs.readFileSync(slideshow, 'utf8')).toContain('Source review');
    await recapCommand({ date, scheduled: true });
    expect(complete).toHaveBeenCalledTimes(3);
    expect(fs.readFileSync(slideshow, 'utf8')).toContain(`<p class="takeaway">“${late}”</p>`);
    await recapCommand({ date, scheduled: true });
    expect(complete).toHaveBeenCalledTimes(3);

    handleMessage({ action: 'syncCaptures', captures: { [date]: [{ ...capture, url: 'https://example.org/map' }] }, exportedAt: 3 });
    complete.mockResolvedValueOnce(scheduledSummary('An updated overview'));
    await recapCommand({ date, scheduled: true });
    expect(complete).toHaveBeenCalledTimes(4);
    expect(fs.readFileSync(slideshow, 'utf8')).toContain(`<p class="takeaway">“${late}”</p>`);
  });

  it('opens a source review when a late edit removes the explanation while retaining the quoted rule', async () => {
    const date = '2026-04-10';
    const url = 'https://example.com/shade';
    const capture = { url, title: 'Shade', domain: 'example.com', timestamp: 1, source: 'manual' };
    const sync = (text: string, savedAt: number) => handleMessage({
      action: 'syncCaptures', captures: { [date]: [{ ...capture, passage: { text, savedAt } }] }, exportedAt: savedAt,
    });
    const rule = 'Measure both sections at the same height.';
    const original = 'Differences in sensor height can affect the reading.';
    const replacement = 'Matching the height keeps the comparison consistent.';
    const lesson = (why: string) => scheduledSummary('A shade guide', {
      topic: 'Compare shade fairly', sourceNumber: 1, why,
      exampleGoal: 'compare two shaded parts of a garden', exampleStep: 1,
      exerciseSituation: 'A gardener compares a shed with the lawn.',
      recallSituation: 'A renter compares two balconies.', evidenceStart: 1, evidenceEnd: 1,
    });
    complete.mockResolvedValueOnce(lesson(original)).mockResolvedValueOnce(lesson(replacement));
    sync(`${rule} ${original}`, 1);
    await recapCommand({ date, scheduled: true });
    expect((await readReplay(date, outputDir))?.bundle.lesson?.why).toBe(`“${original}”`);

    sync(`${rule} ${replacement}`, 2);
    const updated = await handleMessage({ action: 'getReplay', date });
    expect(updated).toMatchObject({ replay: { focusUrl: url }, passage: { text: `${rule} ${replacement}` } });
    expect((await readReplay(date, outputDir))?.bundle.lesson).toBeUndefined();
    await recapCommand({ date, bundle: true });
    const bundle = fs.readFileSync(path.join(outputDir, 'recaps', `${date}.second-brain.json`), 'utf8');
    expect(bundle).not.toContain(original);
    expect(JSON.parse(bundle).lesson).toBeUndefined();

    await recapCommand({ date, scheduled: true });
    const refreshed = (await readReplay(date, outputDir))?.bundle.lesson;
    expect(refreshed?.why).toBe(`“${replacement}”`);
    expect(refreshed?.answer).toBe(`“${rule}”`);
  });

  it('curates a conversation and retains its source after the final note is saved', async () => {
    const date = localDate();
    await captureConversationCommand({ topic: 'Test topic', summary: 'An important conversation.' });
    await curateCommand({ date, eod: true });
    const note = fs.readFileSync(path.join(outputDir, `${date}.md`), 'utf8');
    expect(note).toContain('A useful [[Test topic]] conversation.');
    const db = getDatabase();
    try {
      expect(getByDate(db, date)[0].status).toBe('curated');
      expect(getContentByDate(db, date)[0].body).toBe('An important conversation.');
    } finally { closeDatabase(db); }
  });
  it('preserves highlights and processing status across hourly generation', async () => {
    const date = localDate();
    handleMessage({ action: 'syncCaptures', exportedAt: Date.now(), captures: { [date]: [{ url: 'https://example.com', title: 'Example', domain: 'example.com', timestamp: Date.now(), source: 'live' }] } });
    const db = getDatabase();
    updateStatus(db, 'https://example.com', date, 'curated');
    closeDatabase(db);
    const note = path.join(outputDir, `${date}.md`);
    fs.writeFileSync(note, '---\ndate: test\n---\n\n## Highlights\n\nKeep this summary.\n\n## Topic Clusters\n\nKeep these too.\n\n## Browsing Log\n\nOld log.');
    await generateCommand({ date });
    const result = fs.readFileSync(note, 'utf8');
    expect(result).toContain('Keep this summary.');
    expect(result).toContain('Keep these too.');
    expect(result).toContain('[Example]');
    const check = getDatabase();
    try { expect(getByDate(check, date)[0].status).toBe('curated'); }
    finally { closeDatabase(check); }
  });

  it('keeps conversation summaries through generate and fetch', async () => {
    const date = localDate();
    await captureConversationCommand({ topic: 'Test topic', summary: 'An important conversation.' });
    await generateCommand({ date });
    await fetchCommand({ date });
    const db = getDatabase();
    try {
      expect(getByDate(db, date)[0].status).toBe('content_fetched');
      expect(getContentByDate(db, date)[0].body).toBe('An important conversation.');
    } finally { closeDatabase(db); }
  });

  it('preserves export snapshots during previews and successful imports', async () => {
    const file = path.join(process.env.SECOND_BRAIN_DATA_DIR!, 'export.json');
    const raw = JSON.stringify({ captures: { today: [{ url: 'https://example.com', title: 'Example', domain: 'example.com', timestamp: Date.now(), source: 'live' }] } });
    fs.writeFileSync(file, raw);
    await exportCommand({ dryRun: true });
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    const before = getDatabase();
    expect(getByDate(before, localDate())).toHaveLength(0);
    closeDatabase(before);
    await exportCommand();
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    const after = getDatabase();
    expect(getByDate(after, localDate())).toHaveLength(1);
    closeDatabase(after);
  });

  it('writes a local replay bundle with only the public capture fields and the linked lesson', async () => {
    await captureConversationCommand({ topic: 'Wrap this lesson', summary: 'An important conversation.' });
    const date = localDate();
    const db = getDatabase();
    const capture = getByDate(db, date)[0];
    closeDatabase(db);
    fs.writeFileSync(path.join(outputDir, `${date}.md`), [
      '## Highlights',
      '### Deep Dive',
      '- Topic: A focused lesson',
      `- Source: ${capture.url}`,
      '- Why: It came up today',
      '- Idea: A useful idea',
      '- Example: Use the idea to choose between two options',
      '- Exercise: Apply the idea',
      '- Question: How did it work?',
      '- Answer: Here is why',
    ].join('\n'));
    await recapCommand({ date, bundle: true });
    const file = path.join(outputDir, 'recaps', `${date}.second-brain.json`);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      format: 'second-brain-replay', version: 1, date,
      captures: [{ url: capture.url, title: capture.title, domain: capture.domain, source: capture.source }],
      lesson: {
        topic: 'A focused lesson', sourceUrl: capture.url, why: 'It came up today',
        idea: 'A useful idea', example: 'Use the idea to choose between two options',
        exercise: 'Apply the idea', question: 'How did it work?', answer: 'Here is why',
      },
    });
    await recapCommand({ date });
    const slideshow = fs.readFileSync(path.join(outputDir, 'recaps', `${date}.html`), 'utf8');
    expect(slideshow.indexOf('Worked example')).toBeLessThan(slideshow.indexOf('Apply the idea'));
    expect(slideshow).toContain('Use the idea to choose between two options');
  });
});
