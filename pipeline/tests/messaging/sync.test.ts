import { describe, expect, it } from 'vitest';
import { handleMessage } from '../../src/messaging/host.js';
import { closeDatabase, getDatabase } from '../../src/db/connection.js';
import { getCaptureStats, getByDate } from '../../src/db/operations.js';
import { localDate } from '../../src/config/date.js';

describe('native host persistence', () => {
  it('persists and deduplicates before acknowledging, including manual upgrades', () => {
    const entry = { url: 'https://example.com', title: 'Example', domain: 'example.com', timestamp: Date.now(), source: 'live' };
    const msg = { action: 'syncCaptures' as const, captures: { today: [entry] }, exportedAt: Date.now() };
    expect(handleMessage(msg)).toMatchObject({ success: true, received: 1, inserted: 1 });
    entry.source = 'manual';
    expect(handleMessage(msg)).toMatchObject({ success: true, inserted: 0 });
    const db = getDatabase();
    try {
      expect(getCaptureStats(db).total).toBe(1);
      expect(getByDate(db, localDate())[0].source).toBe('manual');
    } finally { closeDatabase(db); }
  });

  it('rejects a malformed batch without acknowledging success', () => {
    expect(handleMessage({ action: 'syncCaptures', captures: { today: [{}] }, exportedAt: Date.now() })).toHaveProperty('error');
    expect(handleMessage(null as any)).toHaveProperty('error');
  });

  it('preserves the browser day when the desktop timezone differs', () => {
    const entry = { url: 'https://example.com', title: 'Example', domain: 'example.com', timestamp: Date.now(), source: 'live' };
    const browserDay = '2026-01-01';
    expect(handleMessage({ action: 'syncCaptures', captures: { [browserDay]: [entry] }, exportedAt: Date.now() }))
      .toMatchObject({ success: true, received: 1 });
    const db = getDatabase();
    try { expect(getByDate(db, browserDay)).toHaveLength(1); } finally { closeDatabase(db); }
  });

  it('keeps the latest saved passage and omits it from the portable lesson', async () => {
    const date = '2026-04-12';
    const url = 'https://example.org/worked-example';
    const capture = { url, title: 'Example', domain: 'example.org', timestamp: 1, source: 'manual' };
    const sendPassage = (text: string, savedAt: number) => handleMessage({ action: 'syncCaptures',
      captures: { [date]: [{ ...capture, passage: { text, savedAt } }] }, exportedAt: 3 });
    expect(sendPassage('Latest example', 2)).toMatchObject({ success: true, passagesSupported: true, passageConflicts: [] });
    expect(sendPassage('Latest example', 1)).toMatchObject({ success: true, passageConflicts: [] });
    expect(sendPassage('Stale example', 1)).toMatchObject({ success: true, passageConflicts: [0] });
    const reply = await handleMessage({ action: 'getReplay', date });
    expect(reply.passage).toEqual({ url, text: 'Latest example', savedAt: 2 });
    expect(reply.replay.captures[0]).not.toHaveProperty('passage');
  });

  it('keeps the explicitly chosen version when an older browser batch arrives later', async () => {
    const date = '2026-04-12';
    const sourceUrl = 'https://example.org/shade';
    const browserPassage = { text: 'Browser excerpt', savedAt: 500 };
    const desktopPassage = { text: 'Desktop excerpt', savedAt: 2 };
    const capture = { url: sourceUrl, title: 'Shade', domain: 'example.org', timestamp: 1, source: 'manual' };
    const sync = (passage: typeof browserPassage) => handleMessage({ action: 'syncCaptures',
      captures: { [date]: [{ ...capture, passage }] }, exportedAt: 1000 });
    const choose = (choice: 'browser' | 'desktop', expected = desktopPassage) => handleMessage({
      action: 'resolveSourcePassage', date, sourceUrl, browserPassage, desktopPassage: expected, choice,
    });
    sync(desktopPassage);
    const lesson = { sourceUrl, topic: 'Shade', why: 'Try this.', idea: 'Use the saved evidence.',
      exercise: 'Try it at home.', question: 'What changed?', answer: 'The shade changed.' };
    const db = getDatabase();
    try {
      db.prepare('INSERT INTO source_lessons (date, url, lesson) VALUES (?, ?, ?)').run(date, sourceUrl, JSON.stringify(lesson));
    } finally { closeDatabase(db); }
    const kept = choose('desktop').passage;
    expect(kept.text).toBe(desktopPassage.text);
    expect(kept.savedAt).toBeGreaterThan(browserPassage.savedAt);
    await expect(handleMessage({ action: 'getSourceReview', date, sourceUrl })).resolves.toMatchObject({ lesson });
    expect(sync(browserPassage)).toMatchObject({ passageConflicts: [0] });
    expect(choose('browser')).toHaveProperty('error');
    const resolved = choose('browser', kept).passage;
    expect(resolved).toMatchObject({ url: sourceUrl, text: browserPassage.text });
    expect(resolved.savedAt).toBeGreaterThan(kept.savedAt);
    await expect(handleMessage({ action: 'getSourceReview', date, sourceUrl })).resolves.toMatchObject({
      passage: resolved, lesson: undefined,
    });
  });
});
