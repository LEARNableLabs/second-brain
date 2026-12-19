import { expect, it } from 'vitest';
import type { ReplayBundle, ReplayCapture } from '@second-brain/shared/schemas';
import { reviewExplicitProcedure } from '../../src/ai/generated-lesson.js';
import { buildReplayStoryboard } from '../../src/replay/storyboard.js';

function capture(domain: string, title: string, source: ReplayCapture['source'] = 'manual'): ReplayCapture {
  return { domain, title, source, url: `https://${domain}/${encodeURIComponent(title)}` };
}

const main = capture('example.org', 'Compare the air');
const replay = (captures: ReplayCapture[]): ReplayBundle => ({
  format: 'second-brain-replay', version: 1, date: '2026-12-14', focusUrl: main.url, captures,
});

it('uses only the selected source’s passage in the local guided review', () => {
  const other = capture('other.example', 'A different source');
  const day = replay([main, other]);
  const passage = { url: main.url, text: 'Measure at the same height.\nWrite down the starting conditions.' };
  const { minimumDuration, scenes } = buildReplayStoryboard(day, passage);
  const evidence = scenes.find(scene => scene.title === 'Saved passage');
  expect(minimumDuration).toBe(300);
  expect(evidence?.speech.slice(1, -1)).toEqual(['Measure at the same height.', 'Write down the starting conditions.']);
  expect(evidence?.panelCues).toEqual([1, 2]);
  expect(scenes.at(-1)?.speech.join(' ')).toContain('Saved Passage chapter');
  expect(buildReplayStoryboard(day, { ...passage, url: other.url })).toEqual(buildReplayStoryboard(day));
});

it('uses complete opening sentences when a saved passage exceeds the excerpt limit', () => {
  const first = 'Measure at the same height.';
  const passage = { url: main.url, text: `${first} ${'A long caveat with multiple details, '.repeat(15)}followed by a final example.` };
  const { scenes } = buildReplayStoryboard(replay([main]), passage);
  expect(scenes.find(scene => scene.title === 'Saved passage')?.panels).toEqual([{ label: 'SAVED EXCERPT', text: first }]);
});

it('opens with distinct captures and reveals the selected source on its narration cue', () => {
  const { scenes } = buildReplayStoryboard(replay([
    capture('museum.example', 'An art exhibit', 'live'),
    main,
    capture('tools.example', 'Repair a clock'),
    capture('tools.example', 'Read a gear diagram'),
    capture('example.org', 'Another forecast'),
  ]));
  const opening = scenes[0];
  expect(opening.diagram).toBe('day_overview');
  expect(opening.panels).toEqual([
    { label: 'CAPTURED SOURCES', text: '5' },
    { label: 'tools.example', text: 'Read a gear diagram' },
    { label: 'museum.example', text: 'An art exhibit' },
    { label: 'TODAY’S FOCUS', text: main.title },
  ]);
  expect(opening.panelCues).toEqual([0, 1, 2, 3]);
  expect(opening.speech[1]).toContain('Read a gear diagram');
  expect(opening.speech[2]).toContain('An art exhibit');
  expect(opening.speech[3]).toContain(main.title);
});

it('shows a same-site alternative when relevant and keeps a single-source opening readable', () => {
  const alternatives = [main, capture('example.org', 'A different measurement'), capture('another.example.org', main.title)];
  expect(buildReplayStoryboard(replay(alternatives)).scenes[0].panels[1]).toEqual({ label: 'example.org', text: 'A different measurement' });
  const opening = buildReplayStoryboard(replay([main])).scenes[0];
  expect(opening.panels[0]).toEqual({ label: 'CAPTURED SOURCE', text: '1' });
  expect(opening.panelCues).toEqual([0, 1]);
  expect(opening.speech[1]).toContain(main.title);
});

it('reveals each part of the worked example when its narration starts', () => {
  const example = 'Imagine comparing two playgrounds. Put a shielded thermometer by each bench. Read both sensors at the same time.';
  const { scenes } = buildReplayStoryboard({ ...replay([main]), focusUrl: undefined, lesson: {
    sourceUrl: main.url, topic: 'Make a fair comparison', why: 'The sun can warm a sensor.',
    idea: 'Use matching instruments and compare like with like.', example, exercise: 'Plan a comparison.',
    question: 'Which readings would you compare?', answer: 'Use measurements taken under the same conditions.',
  } });
  const worked = scenes.find(scene => scene.label === 'WORKED EXAMPLE');
  expect(worked?.diagram).toBe('worked_steps');
  expect(worked?.panelCues).toEqual([0, 1, 2]);
  expect(worked?.panels).toEqual([
    { label: 'STEP 1 OF 3', text: 'Imagine comparing two playgrounds.' },
    { label: 'STEP 2 OF 3', text: 'Put a shielded thermometer by each bench.' },
    { label: 'STEP 3 OF 3', text: 'Read both sensors at the same time.' },
  ]);
  expect(worked?.speech.slice(0, -1).join(' ')).toBe(example);
  expect(worked?.pause).toBe(18);
});

it('charts a verified count ratio only when the quoted example reaches its calculation', () => {
  const formula = 'To calculate the seat occupancy rate, divide occupied seats by available seats.';
  const limits = 'Do not count seats closed for repair as available seats. Include only seats in the main hall.';
  const calculation = 'For example, 15 occupied seats out of 20 available seats give an occupancy rate of 75 percent.';
  const lesson = reviewExplicitProcedure(`${formula} ${limits} ${calculation}`)?.lesson;
  expect(lesson).toBeDefined();
  const exampleScene = (candidate: NonNullable<typeof lesson>) => buildReplayStoryboard({
    ...replay([main]), lesson: { ...candidate, sourceUrl: main.url },
  }).scenes.find(scene => scene.label === 'WORKED EXAMPLE');

  const worked = exampleScene(lesson!);
  expect(worked?.countRatio).toEqual({
    part: 15, whole: 20, percent: 75, partLabel: 'occupied seats', wholeLabel: 'available seats', cue: 5,
  });
  expect(worked?.speech.slice(3, 5).join(' ')).toBe(limits);
  expect(worked?.speech[5]).toContain(calculation);
  const incorrect = calculation.replace('75 percent', '70 percent');
  const wrongSource = reviewExplicitProcedure(`${formula} ${limits} ${incorrect}`)?.lesson;
  expect(wrongSource).toBeDefined();
  expect(exampleScene(wrongSource!)?.countRatio).toBeUndefined();
  expect(exampleScene({ ...lesson!, answer: 'Divide the occupied seats by the available seats.' })?.countRatio).toBeUndefined();
});

it('leads with the lesson question before revealing visits and the deep-dive source', () => {
  const why = 'Two playgrounds have different surface temperatures. Is that enough to tell where the air is hotter?';
  const other = capture('museum.example', 'An art exhibit', 'live');
  const { scenes: [opening] } = buildReplayStoryboard({ ...replay([main, other]), focusUrl: undefined, lesson: {
    sourceUrl: main.url, topic: 'Compare air and ground', why,
    idea: 'A surface measurement tells you about the ground.', exercise: 'Plan a comparison.',
    question: 'What would you measure?', answer: 'Measure the air at both sites.',
  } });
  expect(opening.speech[0]).toBe(why);
  expect(opening.panelCues).toEqual([0, 2, 3]);
  expect(opening.speech[2]).toContain(other.title);
  expect(opening.speech[3]).toContain(main.title);
});

it('teaches the quoted conditions before the example and holds the recall answer until after the pause', () => {
  const quote = '“Apply the same number of coats to both samples. Let both samples dry completely. Compare them in the intended light.”';
  const { scenes } = buildReplayStoryboard({ ...replay([main]), focusUrl: undefined, lesson: {
    sourceUrl: main.url, topic: 'Compare paint samples', why: 'Compare the finish fairly.',
    idea: quote, example: 'Imagine choosing between two samples. Apply the same number of coats.',
    exercise: 'Plan a comparison.', question: 'How would you make it fair?', answer: quote,
  } });
  const [, guidance, example, practice, recall, answer] = scenes;
  expect(guidance.label).toBe('FROM THE SOURCE');
  expect(guidance.panelCues).toEqual([0, 1, 2]);
  expect(guidance.panels[1]).toMatchObject({ text: 'Let both samples dry completely.' });
  expect(guidance.speech.join(' ')).toBe(quote);
  expect(example.label).toBe('WORKED EXAMPLE');
  expect(practice.label).toBe('PRACTICE');
  expect(recall.speech).toEqual(['How would you make it fair?']);
  expect(recall.pause).toBe(18);
  expect(answer.speech.join(' ')).toBe(quote);
});

it('reveals a long answer in full as successive cards after the recall pause', () => {
  const first = '“To compare water absorption across paving materials, use equally sized samples and give each sample an identical initial moisture condition.';
  const second = 'Keep the water volume, pouring speed, measurement interval, and test surface angle constant.';
  const third = 'If a sample cracks or water spills beyond the container, repeat the measurement before drawing a conclusion.';
  const last = 'Record the final difference only after both samples have stopped dripping.”';
  const quote = [first, second, third, last].join(' ');
  const { scenes } = buildReplayStoryboard({ ...replay([main]), focusUrl: undefined, lesson: {
    sourceUrl: main.url, topic: 'Compare paving materials', why: 'Keep the test conditions consistent.',
    idea: quote, exercise: 'Plan a comparison.', question: 'When should you record the difference?', answer: quote,
  } });

  const answerIndex = scenes.findIndex(scene => scene.label === 'ANSWER');
  const answer = scenes[answerIndex];
  expect(scenes[answerIndex - 1]).toMatchObject({ speech: ['When should you record the difference?'], pause: 18 });
  expect(answer.diagram).toBe('worked_steps');
  expect(answer.panelCues).toEqual([0, 1, 2, 3]);
  expect(answer.panels).toEqual([first, second, third, last]
    .map((text, index) => ({ label: `ANSWER ${index + 1} OF 4`, text })));
  expect(answer.speech.join(' ')).toBe(quote);
});

it('reveals long prompts in parts and restores the whole scenario during practice and recall', () => {
  const context = 'A commuter is comparing two unfamiliar stations with complicated pedestrian connections and intermittent escalator closures.';
  const identifier = 'Northbound_Riverside_Stadium_Connector_WheelchairAccessible_PlatformLevel_Transfer_WeekendReplacement_2026';
  const action = 'Where would you add extra time before relying on the connection? Explain your choice.';
  const recallQuestion = 'Which part of a transfer deserves an explicit time estimate? Explain why.';
  const exercise = `${context} The route card is labelled ${identifier}. ${action}`;
  const question = `${context} Both stations offer a bus transfer. ${recallQuestion}`;
  const { scenes } = buildReplayStoryboard({ ...replay([main]), focusUrl: undefined, lesson: {
    sourceUrl: main.url, topic: 'Plan a transfer', why: 'Allow enough time to walk to the next platform.',
    idea: 'Count travel within the station.', exercise, question, answer: 'Include walking and boarding time.',
  } });
  const practice = scenes.find(scene => scene.label === 'PRACTICE');
  const recall = scenes.find(scene => scene.label === 'FROM MEMORY');

  expect(practice?.diagram).toBe('worked_steps');
  expect(practice?.panelCues).toEqual([0, 1, 2]);
  expect(practice?.panels.map(panel => 'text' in panel ? panel.text : '').join(' ')).toBe(exercise);
  expect(practice?.panels.at(-1)).toEqual({ label: 'EXERCISE 3 OF 3', text: action });
  expect(practice?.pausePanel).toEqual({ label: 'EXERCISE', text: exercise });
  expect(practice?.pause).toBe(45);
  expect(recall?.panels.at(-1)).toMatchObject({ text: `Both stations offer a bus transfer. ${recallQuestion}` });
  expect(recall?.speech.join(' ')).toBe(question);
  expect(recall?.pausePanel).toEqual({ label: 'QUESTION', text: question });
  expect(recall?.pause).toBe(18);
});
