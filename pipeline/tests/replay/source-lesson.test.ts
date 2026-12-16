import { afterEach, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/connection.js';
import { migrate } from '../../src/db/migrate.js';
import { saveDatedCaptures } from '../../src/db/operations.js';
import { getSourceReview, prepareSourceLesson } from '../../src/replay/source-lesson.js';

const date = '2026-11-18';
const url = 'https://example.org/shade';
const passage = 'Measure the air at the same height at both sites.';
const config = { provider: 'ollama' as const };

function savePassage(text: string, savedAt: number) {
  const db = getDatabase();
  try {
    migrate(db);
    saveDatedCaptures(db, [{ date, capture: {
      url, title: 'Measuring shade', domain: 'example.org', source: 'manual',
      timestamp: 1, passage: { text, savedAt },
    } }]);
  } finally {
    closeDatabase(db);
  }
}

function output(evidenceStart: number, evidenceEnd = evidenceStart) {
  return JSON.stringify({ lesson: {
    topic: 'Make a fair comparison', why: 'You saved a method for comparing temperatures.',
    exampleGoal: 'compare the air near two benches', exampleStep: evidenceEnd,
    exerciseSituation: 'A gardener wants to compare the air in a greenhouse and on the patio.',
    recallSituation: 'A volunteer wants to measure air temperatures at two bus stops.', evidenceStart, evidenceEnd,
  } });
}

afterEach(() => vi.unstubAllGlobals());

it('validates evidence, stores an independent lesson, and invalidates it when the passage changes', async () => {
  const wrapped = '🌳 Field notes.\nMeasure the air (outside)\n  at the same height at both sites.';
  savePassage(wrapped, 1);
  let evidenceEnd = 4;
  const fetch = vi.fn(async (address: string, options?: RequestInit) => {
    if (address.endsWith('/api/status')) return Response.json({ cloud: { disabled: true } });
    if (address.endsWith('/api/tags')) return Response.json({ models: [{ name: 'llama3.1:latest' }] });
    expect(options?.redirect).toBe('error');
    const body = JSON.parse(String(options?.body));
    expect(body.prompt).toContain('"2. Measure the air (outside)","3. at the same height at both sites."');
    expect(body.format.properties.lesson.anyOf[0].required).toEqual(
      expect.arrayContaining(['exampleGoal', 'exampleStep', 'evidenceStart', 'evidenceEnd']),
    );
    return Response.json({ response: output(2, evidenceEnd) });
  });
  vi.stubGlobal('fetch', fetch);
  expect(await prepareSourceLesson(date, url, config)).toBeUndefined();
  expect(getSourceReview(date, url)?.lesson).toBeUndefined();

  evidenceEnd = 3;
  const lesson = await prepareSourceLesson(date, url, config);
  expect(lesson?.sourceUrl).toBe(url);
  expect(lesson?.example).toContain('two benches');
  expect(lesson?.example).toContain('“at the same height at both sites.”');
  expect(lesson?.idea).toBe('“Measure the air (outside) at the same height at both sites.”');
  expect(lesson?.answer).toBe(lesson?.idea);
  expect(lesson).not.toHaveProperty('evidence');
  const stored = getSourceReview(date, url);
  expect(stored?.evidence).toBeDefined();
  expect(wrapped.slice(stored?.evidence?.start, stored?.evidence?.end)).toBe('Measure the air (outside)\n  at the same height at both sites.');
  expect(await prepareSourceLesson(date, url, config)).toEqual(lesson);
  expect(fetch).toHaveBeenCalledTimes(6);

  savePassage('Compare both sites again after sunset.', 2);
  expect(getSourceReview(date, url)?.lesson).toBeUndefined();
  expect(getSourceReview(date, url)?.evidence).toBeUndefined();
});

it.each(['unstructured response', '{"lesson":null}', '{"lesson":{"evidence":"Measure the air at the same height"}}'])(
  'leaves the saved passage available after an unusable response (%s)', async response => {
    savePassage(passage, 1);
    vi.stubGlobal('fetch', vi.fn(async (address: string) => {
      if (address.endsWith('/api/status')) return Response.json({ cloud: { disabled: true } });
      if (address.endsWith('/api/tags')) return Response.json({ models: [{ name: 'llama3.1:latest' }] });
      return Response.json({ response });
    }));
    expect(await prepareSourceLesson(date, url, config)).toBeUndefined();
    expect(getSourceReview(date, url)).toMatchObject({ passage: { text: passage }, lesson: undefined });
  },
);

it('prepares and caches a quoted comparison when the local model declines to write a lesson', async () => {
  const instructions = 'To compare drainage in two planters, use pots of the same size.\n'
    + 'Add the same volume of water. Only compare the soil mixes if both pots started with similar moisture.';
  const text = `Field notes.\n${instructions}\nA nearby shop sells blue pots.`;
  savePassage(text, 1);
  const fetch = vi.fn(async (address: string) => {
    if (address.endsWith('/api/status')) return Response.json({ cloud: { disabled: true } });
    if (address.endsWith('/api/tags')) return Response.json({ models: [{ name: 'llama3.1:latest' }] });
    return Response.json({ response: '{"lesson":null}' });
  });
  vi.stubGlobal('fetch', fetch);

  const lesson = await prepareSourceLesson(date, url, config);
  const quote = `“${instructions.replace('\n', ' ')}”`;
  expect(lesson).toMatchObject({ topic: 'Compare drainage in two planters', idea: quote, answer: quote });
  expect(lesson?.example).toContain(quote);
  const evidence = getSourceReview(date, url)?.evidence;
  expect(text.slice(evidence?.start, evidence?.end)).toBe(instructions);
  expect(await prepareSourceLesson(date, url, config)).toEqual(lesson);
  expect(fetch).toHaveBeenCalledTimes(3);

  const archive = 'The exhibition opened in May. The main hall displayed photographs.';
  savePassage(archive, 2);
  expect(await prepareSourceLesson(date, url, config)).toBeUndefined();
  expect(getSourceReview(date, url)).toMatchObject({ passage: { text: archive }, lesson: undefined });
});

it('uses the saved comparison if the configured local model is unavailable', async () => {
  const comparison = 'To compare air temperatures, use matching shielded thermometers.';
  savePassage(comparison, 1);
  const fetch = vi.fn(async () => { throw new Error('No local Ollama'); });
  vi.stubGlobal('fetch', fetch);
  expect(await prepareSourceLesson(date, url, config)).toMatchObject({ answer: `“${comparison}”` });
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/status'), expect.anything());
});

it('opens a previously cached lesson without evidence', async () => {
  savePassage(passage, 1);
  const lesson = { sourceUrl: url, topic: 'Fair comparison', why: 'Compare two places.', idea: 'Use the same height.',
    exercise: 'Pick two places.', question: 'What stays the same?', answer: 'The height.' };
  const db = getDatabase();
  try {
    db.prepare('INSERT INTO source_lessons (date, url, lesson) VALUES (?, ?, ?)').run(date, url, JSON.stringify(lesson));
  } finally {
    closeDatabase(db);
  }
  expect(getSourceReview(date, url)).toMatchObject({ lesson, evidence: undefined });
  expect(await prepareSourceLesson(date, url, config)).toEqual(lesson);
});

it('discards a result if the saved passage changes while the model is working', async () => {
  savePassage(passage, 1);
  vi.stubGlobal('fetch', vi.fn(async (address: string) => {
    if (address.endsWith('/api/status')) return Response.json({ cloud: { disabled: true } });
    if (address.endsWith('/api/tags')) return Response.json({ models: [{ name: 'llama3.1:latest' }] });
    savePassage('Compare both sites again after sunset.', 2);
    return Response.json({ response: output(1) });
  }));
  expect(await prepareSourceLesson(date, url, config)).toBeUndefined();
  expect(getSourceReview(date, url)?.passage.text).toBe('Compare both sites again after sunset.');
});
