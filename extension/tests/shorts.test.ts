import { describe, expect, it } from 'vitest';
import { sampleReplay } from '@second-brain/shared/sample-replay';
import type { ReplayBundle, ReplayCapture } from '@second-brain/shared/schemas';
import { buildDayShort, buildPageShort, excerpt, resurface, searchCaptures, sharedWords, shortLength } from '../components/shorts';

const page = (name: string, source: ReplayCapture['source'] = 'manual'): ReplayCapture =>
  ({ url: `https://${name}.example/`, title: `${name} title`, domain: `${name}.example`, source });
const day = (captures: ReplayCapture[]): ReplayBundle =>
  ({ format: 'second-brain-replay', version: 1, date: '2026-12-20', captures });

describe('day shorts', () => {
  it('leads with saved pages and saves the guessing for when a page comes back', () => {
    const captures = [page('visited', 'live'), page('plain'), page('bread')];
    const details = new Map([['https://bread.example/', { description: 'A long cold rest gives the loaf its flavour.' }]]);
    const { scenes, focus } = buildDayShort(day(captures), details, 'Today');
    expect(scenes.map(scene => scene.kind)).toEqual(['intro', 'page', 'page', 'end']);
    expect(scenes[1].title).toBe('bread title');
    expect(scenes.some(scene => scene.eyebrow === 'You visited')).toBe(false);
    expect(focus?.url).toBe('https://bread.example/');
    expect(scenes[3].tip).toContain('quick quiz is ready');
    const automatic = buildDayShort(day([page('visited', 'live')]), new Map(), 'Today');
    expect(automatic.scenes[1].eyebrow).toBe('You visited');
  });

  it('uses the prepared lesson when there is one', () => {
    const { scenes } = buildDayShort(sampleReplay, new Map(), 'Sample');
    expect(scenes.map(scene => scene.kind)).toEqual(['intro', 'idea', 'idea', 'question', 'answer', 'end']);
    expect(scenes[3].title).toBe(sampleReplay.lesson!.question);
  });

  it('never invents an answer when only a title was saved', () => {
    const { scenes } = buildPageShort(page('bare'), undefined, '2026-12-20') as ReturnType<typeof buildPageShort>;
    expect(scenes.some(scene => scene.kind === 'answer')).toBe(false);
    expect(scenes.find(scene => scene.kind === 'question')?.body).toContain('open the page');
  });

  it('prefers the passage the reader chose over the page description', () => {
    const short = buildPageShort(page('a'), { passage: 'My passage.', description: 'Their blurb.' }, '2026-12-20');
    expect(short.scenes[0]).toMatchObject({ body: 'My passage.', quote: true });
    expect(shortLength(short)).toMatch(/sec$/);
  });
});

it('keeps whole sentences and marks a cut', () => {
  expect(excerpt('One sentence that is long enough to keep by itself. Another one here.', 60)).toBe('One sentence that is long enough to keep by itself.');
  expect(excerpt('word '.repeat(50), 30)).toMatch(/…$/);
});

it('brings back the oldest saved page that is due, and skips automatic captures', () => {
  const days = { '2026-12-19': [page('yesterday')], '2026-12-13': [page('week')], '2026-12-06': [page('auto', 'live')] };
  expect(resurface(days, '2026-12-20')).toMatchObject({ days: 7, capture: { title: 'week title' } });
  expect(resurface({}, '2026-12-20')).toBeUndefined();
  // Saving the same page again today means it does not need a second look.
  expect(resurface({ ...days, '2026-12-20': [page('week')] }, '2026-12-20')).toMatchObject({ days: 1 });
});

it('searches every word across titles, sites, descriptions, and passages, newest first', () => {
  const days = {
    '2026-12-18': [{ ...page('old'), description: 'Crème brûlée basics' }],
    '2026-12-20': [{ ...page('new'), passage: { text: 'A better creme base' } }, page('other')],
  };
  expect(searchCaptures(days, 'creme').map(hit => hit.date)).toEqual(['2026-12-20', '2026-12-18']);
  // Every page with a meaningful word matches; pages with more of them come first.
  expect(searchCaptures(days, 'creme brulee').map(hit => hit.date)).toEqual(['2026-12-18', '2026-12-20']);
  expect(searchCaptures(days, 'that one about the brulee').map(hit => hit.date)).toEqual(['2026-12-18']);
  expect(searchCaptures(days, 'the and of')).toEqual([]);
  const long = { '2026-12-19': [{ ...page('bread'), description: 'Keep the dough cold overnight.' }, { ...page('roses'), title: 'When to prune roses', domain: 'gardenwise.example' }] };
  expect(searchCaptures(long, 'how to keep my tomatoes and roses healthy in the garden').map(hit => hit.capture.title)).toEqual(['When to prune roses']);
  const pruning = { '2026-12-17': [{ ...page('roses'), title: 'When to prune roses', description: 'Cut above an outward-facing bud in late winter.' }] };
  expect(searchCaptures(pruning, 'I want to remember how to cut back my rose bushes in spring')).toHaveLength(1);
  expect(searchCaptures(pruning, 'how do I stop my rose bushes getting tangled and flowering more')).toHaveLength(1);
  const calls = { '2026-12-14': [{ ...page('roads'), title: 'Why wider roads do not fix traffic', description: 'Planners call this induced demand.' }] };
  expect(searchCaptures(calls, 'fewer pointless video calls')).toEqual([]);
  expect(searchCaptures(calls, 'induced demand')).toHaveLength(1);
  const twice = { '2026-12-14': [{ ...page('roads'), title: 'Roads' }], '2026-12-20': [{ ...page('roads'), title: 'Roads' }] };
  expect(searchCaptures(twice, 'roads').map(hit => hit.date)).toEqual(['2026-12-20']);
  const garden = { '2026-12-17': [{ ...page('roses'), domain: 'gardenwise.example', title: 'When to prune roses' }],
    '2026-12-19': [{ ...page('meet'), title: 'How to run a meeting' }] };
  expect(searchCaptures(garden, 'gardening')).toHaveLength(1);
  expect(searchCaptures(garden, 'meetings').map(hit => hit.capture.title)).toEqual(['How to run a meeting']);
  expect(searchCaptures(days, '  ')).toEqual([]);
});


it('asks before showing the page when testing an older save', () => {
  const capture = { url: 'https://a.example/', title: 'Roads', domain: 'a.example', source: 'manual' } as ReplayCapture;
  const quiz = buildPageShort(capture, { description: 'Induced demand.' }, '2026-12-13', true);
  expect(quiz.scenes.map(({ kind }) => kind)).toEqual(['question', 'answer', 'end']);
  expect(quiz.scenes[0].title).toContain('Roads');
  expect(quiz.scenes.findIndex(({ title }) => title.includes('Induced'))).toBe(1);
});

it('gathers the week’s saved pages, newest first, and leaves out automatic ones', async () => {
  const { weekPages } = await import('../components/shorts');
  const entry = (url: string, source = 'manual') => ({ url: `https://${url}.example/`, title: url, domain: `${url}.example`, source }) as ReplayCapture;
  const days = { '2026-12-12': [entry('old')], '2026-12-13': [entry('week-old'), entry('c')], '2026-12-14': [entry('a'), entry('auto', 'live')], '2026-12-20': [entry('b'), entry('c')] };
  expect(weekPages(days, '2026-12-20').map(({ capture }) => capture.title)).toEqual(['c', 'b', 'a', 'week-old']);
});

it('says how close a quiz guess came, word by word', () => {
  expect(sharedWords('More lanes make traffic worse', 'Wider roads fill with new traffic within years')).toEqual(['traffic']);
  expect(sharedWords('More lanes make traffic worse', 'More lanes make traffic worse')).toEqual(['lanes', 'traffic', 'worse']);
  expect(sharedWords('bread', 'Cut roses in late winter')).toEqual([]);
});
