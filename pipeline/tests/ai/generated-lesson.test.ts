import { expect, it } from 'vitest';
import { formatScheduledCuration } from '../../src/ai/curate.js';
import { checkGeneratedLesson, numberedSentences, reviewExplicitProcedure } from '../../src/ai/generated-lesson.js';

const sources = [
  { url: 'https://example.org/air', text: 'Use matching shielded thermometers to compare air temperatures.' },
  { url: 'https://example.org/paving', text: 'Pavement surface temperatures can exceed air temperatures.' },
];

it('keeps a source’s arithmetic and numerical example in its worked lesson', () => {
  const procedure = 'To calculate drainage, divide the drop by the elapsed time.';
  const example = 'For example, divide 6 inches by 3 hours to get 2 inches per hour.';
  const result = reviewExplicitProcedure(`The garden is open on weekends.\n${procedure}\n${example}\nSee the route map for opening times.`);
  expect(result?.lesson).toMatchObject({ topic: 'Calculate drainage', answer: `“${procedure} ${example}”` });
  expect(result?.lesson.example).toContain(example);
  expect(result?.lesson.example).not.toContain('opening times');
  expect(reviewExplicitProcedure(`${procedure}\n\n${example}`)?.lesson.answer).toBe(`“${procedure} ${example}”`);
});

it('keeps calculation exclusions with the formula and its worked example', () => {
  const formula = 'To calculate the seat occupancy rate, divide occupied seats by available seats.';
  const limits = 'Do not count seats closed for repair as available seats. Include only seats in the main hall.';
  const example = 'For example, 15 occupied seats out of 20 available seats give an occupancy rate of 75 percent.';
  const unrelated = 'Do not count ticket stubs from previous concerts.';
  const evidence = `${formula} ${limits} ${example}`;
  const passage = `${evidence} ${unrelated}`;
  const automatic = reviewExplicitProcedure(passage);
  expect(automatic?.lesson.answer).toBe(`“${evidence}”`);
  expect(automatic?.lesson.example).toContain(`“${evidence}”`);
  expect(automatic?.lesson.exercise).toBe('Keep the count of occupied seats at 15. Now increase the count of available seats. '
    + 'Would the percentage rise, fall, or stay the same? Explain why.');
  expect(passage.slice(automatic?.evidence.start, automatic?.evidence.end)).toBe(evidence);

  const reviewed = checkGeneratedLesson(passage, {
    ...lesson, topic: 'Calculate seat occupancy', exampleGoal: 'calculate seat occupancy',
    evidenceStart: 2, evidenceEnd: 2, exampleStep: 2,
  });
  expect(reviewed?.lesson.answer).toBe(`“${evidence}”`);
  expect(reviewed?.lesson.example).toContain(`“${evidence}”`);
  expect(reviewed?.lesson.exercise).not.toContain('Keep the count');
  expect(reviewExplicitProcedure(passage.replace('75 percent', '70 percent'))?.lesson.exercise).not.toContain('Keep the count');
  expect(reviewExplicitProcedure(`${formula}\n\n${limits}`)?.lesson.answer).toBe(`“${formula}”`);
  expect(reviewExplicitProcedure(`${formula} ${unrelated} ${limits}`)?.lesson.answer).toBe(`“${formula}”`);
});

it('keeps the scope of an explicit conditional comparison in its worked lesson', () => {
  const scope = 'For bulbs that bloom in spring, collect the records after the last flower fades.';
  const instruction = 'If you plan to compare bloom times across beds, record the first date each bed flowered.';
  const text = `Garden notes.\n${scope} ${instruction}\nThe greenhouse closes at four.`;
  const reviewed = reviewExplicitProcedure(text);
  expect(reviewed?.lesson).toMatchObject({ topic: 'Compare bloom times across beds', answer: `“${scope} ${instruction}”` });
  expect(reviewed?.lesson.example).toContain(`“${scope} ${instruction}”`);
  expect(text.slice(reviewed?.evidence.start, reviewed?.evidence.end)).toBe(`${scope} ${instruction}`);
  expect(reviewExplicitProcedure(`${scope}\n${instruction}`)?.lesson.answer).toBe(`“${instruction}”`);
  expect(reviewExplicitProcedure('If you plan to compare bloom times, the display lists dates from three gardens.')).toBeUndefined();
});

it('keeps both outcomes of a conditional procedure with its setup', () => {
  const setup = 'To measure the rain from a storm, use a straight-sided container.';
  const condition = 'If the container already holds water, mark the starting level and subtract it from the final level.';
  const alternative = 'Otherwise, read the depth directly after the storm.';
  const passage = `${setup} ${condition} ${alternative}`;
  const source = `${passage} A weather station can publish rainfall for a larger area.`;
  const automatic = reviewExplicitProcedure(source);
  expect(automatic?.lesson.answer).toBe(`“${passage}”`);
  expect(automatic?.lesson.example).toContain(`“${passage}”`);
  expect(automatic?.lesson.exercise).toBe('Imagine you want to measure the rain from a storm. Suppose the container already holds water. What would you do next, and why?');
  expect(source.slice(automatic?.evidence.start, automatic?.evidence.end)).toBe(passage);

  for (const sentence of [1, 2, 3]) {
    const checked = checkGeneratedLesson(source, {
      ...lesson, exampleGoal: 'measure rain from a storm',
      evidenceStart: sentence, evidenceEnd: sentence, exampleStep: sentence,
    });
    expect(checked?.lesson.answer).toBe(`“${passage}”`);
    expect(checked?.lesson.example).toContain(`“${passage}”`);
  }

  expect(reviewExplicitProcedure(`${setup}\n\n${condition} ${alternative}`)?.lesson.answer).toBe(`“${setup}”`);
  expect(reviewExplicitProcedure(`${setup} If the gauge is full, empty it. Otherwise, leave it in place.`)?.lesson.answer)
    .toBe(`“${setup}”`);

  const unpunctuated = `${setup} ${condition.replace(',', '')} ${alternative}`;
  const reviewed = reviewExplicitProcedure(unpunctuated);
  expect(reviewed?.lesson.answer).toBe(`“${unpunctuated}”`);
  expect(reviewed?.lesson.exercise).toContain('Change one detail in that setup.');
  expect(reviewed?.lesson.exercise).not.toContain('subtract');
});

it('uses the documented goal and choice when a model invents a different outcome for a conditional procedure', () => {
  const source = 'To record voices in two rooms, use the same microphone and keep the distance to the speaker fixed. '
    + 'If the microphone has an automatic gain option, switch it off before the comparison. '
    + 'Otherwise, leave the gain knob in the same position for both rooms.';
  const checked = checkGeneratedLesson(source, {
    ...lesson, topic: 'Compare voice recordings', exampleGoal: 'ensure the recording is clear and free of feedback',
    evidenceStart: 2, evidenceEnd: 2, exampleStep: 2,
    exerciseSituation: 'A school microphone is producing feedback during an assembly.',
    recallSituation: 'You are trying to stop microphone feedback during a rehearsal.',
  });
  expect(checked?.lesson.example).toBe(`Imagine you want to record voices in two rooms. Here is the guidance to apply. “${source}”`);
  expect(checked?.lesson.exercise).toBe('Imagine you want to record voices in two rooms. Suppose the microphone has an automatic gain option. What would you do next, and why?');
  expect(checked?.lesson.question).toMatch(/^From memory/);
  expect(checked?.lesson.answer).toBe(`“${source}”`);
});

it('keeps intermediate controls and both branches with an explicit comparison', () => {
  const setup = 'To compare two ink colours, use the same paper, printer and print settings.';
  const lighting = 'Keep the prints under the same light.';
  const condition = 'If the ink is still wet, wait until both prints dry.';
  const alternative = 'Otherwise, compare the prints side by side.';
  const passage = `${setup} ${lighting} ${condition} ${alternative}`;
  const source = `${passage} A screen preview may show different colours.`;
  const automatic = reviewExplicitProcedure(source);
  expect(automatic?.lesson.answer).toBe(`“${passage}”`);
  expect(automatic?.lesson.exercise).toBe('Imagine you want to compare two ink colours. Suppose the ink is still wet. What would you do next, and why?');

  for (const sentence of [1, 2, 3, 4]) {
    const checked = checkGeneratedLesson(source, {
      ...lesson, topic: 'Use the same light when comparing prints', exampleGoal: 'choose a brighter ink for the signs',
      evidenceStart: sentence, evidenceEnd: sentence, exampleStep: sentence,
    });
    expect(checked?.lesson.topic).toBe('Compare two ink colours');
    expect(checked?.lesson.example).toBe(`Imagine you want to compare two ink colours. Here is the guidance to apply. “${passage}”`);
    expect(source.slice(checked?.evidence.start, checked?.evidence.end)).toBe(passage);
  }
  const separate = `${setup} ${lighting}\n\n${condition} ${alternative}`;
  expect(reviewExplicitProcedure(separate)?.lesson.answer).toBe(`“${setup} ${lighting}”`);
});

it('keeps a workshop schedule as a source review and allows its practical guidance', () => {
  const listing = 'The workshop starts at ten. Volunteers meet at the west gate. Spare helmets are stored in the blue box. The lunch break is at noon.';
  const response = { ...lesson, topic: 'Understanding the importance of preparation and organization',
    why: '', exampleGoal: 'arrive on time and be prepared for the workshop', evidenceEnd: 4 };
  expect(checkGeneratedLesson(listing, response)).toBeUndefined();

  const procedure = 'To compare two ink colours, use the same paper and print settings.';
  expect(reviewExplicitProcedure(`${listing}\n\n${procedure}`)?.lesson.answer).toBe(`“${procedure}”`);
});

it.each([
  {
    instruction: 'Use matching shielded thermometers to compare air temperatures under a tree and in the open.',
    condition: 'Read them at the same height and at the same time.',
    topic: 'Compare air temperatures under a tree and in the open',
  },
  {
    instruction: 'To photograph a moving cyclist sharply, use a shorter shutter time.',
    condition: 'It also lets in less light, so the image can be darker unless another setting changes.',
    topic: 'Photograph a moving cyclist sharply',
  },
])('teaches explicit source guidance about $topic without a model', ({ instruction, condition, topic }) => {
  const passage = `${instruction} ${condition}`;
  const source = `Notes from the weekend.\n${passage}\nThe exhibition closes on Sunday.`;
  const reviewed = reviewExplicitProcedure(source);
  expect(reviewed?.lesson).toMatchObject({
    topic,
    question: `How would you ${topic[0].toLowerCase() + topic.slice(1)}? Include any conditions or trade-offs from the source.`,
    answer: `“${passage}”`,
  });
  expect(reviewed?.lesson.example).toContain(`“${passage}”`);
  expect(source.slice(reviewed?.evidence.start, reviewed?.evidence.end)).toBe(passage);
});

it('keeps a listing and a lookup tool as ordinary source reviews', () => {
  expect(reviewExplicitProcedure('To photograph the event, the exhibition lists the approved viewing areas.')).toBeUndefined();
  expect(reviewExplicitProcedure('Use the visitor directory to compare opening times across exhibitions.')).toBeUndefined();
});

it.each([
  'Unless each thermometer has settled, wait before taking either reading.',
  'Except when a thermometer is still settling, record both readings at the same time.',
  'Provided that both readings have stabilized, record the temperatures at the same time.',
])('keeps an adjacent exception with the comparison it limits', exception => {
  const instruction = 'To compare the air in two rooms, use matching thermometers.';
  const passage = `${instruction} ${exception}`;
  const otherSubject = 'Unless both rooms are reserved, the courtyard is open to visitors.';
  const source = `${passage}\n\n${otherSubject}`;
  const automatic = reviewExplicitProcedure(source);
  expect(automatic?.lesson.answer).toBe(`“${passage}”`);
  expect(automatic?.lesson.example).toContain(`“${passage}”`);
  expect(source.slice(automatic?.evidence.start, automatic?.evidence.end)).toBe(passage);

  for (const sentence of [1, 2]) {
    const checked = checkGeneratedLesson(source, {
      ...lesson, exampleGoal: 'compare the air in two rooms',
      evidenceStart: sentence, evidenceEnd: sentence, exampleStep: sentence,
    });
    expect(checked?.lesson.answer).toBe(`“${passage}”`);
    expect(checked?.lesson.example).toContain(`“${passage}”`);
  }
});

it('asks about the effect of shorter exposure in dimmer light when the lesson teaches that trade-off', () => {
  const instruction = 'To photograph a moving cyclist sharply, use a shorter shutter time.';
  const tradeoff = 'It also lets in less light, so the image can be darker unless another setting changes.';
  const exercise = reviewExplicitProcedure(`${instruction} ${tradeoff}`)?.lesson.exercise;
  expect(exercise).toBe('You are taking the same kind of photo in dimmer light and still want the subject to look sharp. '
    + 'If you follow the source’s advice, what might happen to the brightness of the image?');
  expect(reviewExplicitProcedure(instruction)?.lesson.exercise).not.toContain('dimmer light');
  expect(reviewExplicitProcedure(`${instruction} It can make fine details easier to see. ${tradeoff}`)?.lesson.exercise)
    .not.toContain('dimmer light');
});

const lesson = {
  topic: 'Compare air temperatures', why: 'A warm sensor can mislead you.',
  idea: 'Shield both instruments so direct radiation does not skew the comparison.',
  evidenceStart: 1, evidenceEnd: 1,
  exampleGoal: 'compare under a tree and in the open using a shielded thermometer at each site',
  exampleStep: 1,
  exerciseSituation: 'A teacher plans to compare air temperatures at two school playgrounds.',
  recallSituation: 'Two apartments get different sunlight and a renter wants to compare the air on their balconies.',
};

it('keeps the supported lesson with distinct practice situations', () => {
  expect(checkGeneratedLesson(sources[0].text, lesson)?.lesson.exercise).toContain(lesson.exerciseSituation);
  const response = JSON.stringify({ summary: ['Air and surfaces answer different questions.'],
    lesson: { ...lesson, sourceNumber: 1, answer: 'The paved road will be warmer.' }, topicClusters: [] });
  const note = formatScheduledCuration(response, sources);
  expect(note).toContain('- Source: ' + sources[0].url);
  expect(note).toContain(`- Answer: “${sources[0].text}”`);
  expect(note).not.toContain('The paved road will be warmer.');
});

it.each([
  { sourceNumber: 3 },
  { evidenceStart: 2 },
  { evidenceEnd: 2 },
])('keeps the overview when the model chooses an invalid extent (%o)', changes => {
  const response = JSON.stringify({ summary: ['A day spent learning about shade.'],
    lesson: { ...lesson, sourceNumber: 1, ...changes }, topicClusters: [] });
  const note = formatScheduledCuration(response, sources);
  expect(note).toContain('A day spent learning about shade.');
  expect(note).not.toContain('### Deep Dive');
});

it('asks the learner to vary the setup when practice repeats the one-step example', () => {
  const exerciseSituation = 'Now compare under a tree and in the open using a shielded thermometer at each site.';
  const exercise = checkGeneratedLesson(sources[0].text, { ...lesson, exerciseSituation })?.lesson.exercise;
  expect(exercise).toContain('Imagine you want to compare under a tree and in the open');
  expect(exercise).toContain('Change one detail in that setup.');
});

it('drops a practice situation that restates several clauses of the worked solution', () => {
  const source = 'To compare air temperature under a tree and in an open courtyard, use matching shielded thermometers. Place both sensors at the same height and read them at the same time.';
  const result = checkGeneratedLesson(source, {
    ...lesson,
    evidenceEnd: 2,
    exampleGoal: 'judge a temperature difference near a school entrance',
    exerciseSituation: 'Use matching shielded thermometers. Place both sensors at the same height and read them at the same time.',
  });
  expect(result?.lesson.exercise).toContain('Change one detail in that setup.');
  expect(result?.lesson.exercise).not.toContain('same height');
  expect(result?.lesson.answer).toBe(`“${source}”`);
});

it.each([
  'Imagine you want to compare the air in two rooms. Use matching thermometers and record both readings at the same time.',
  'A student uses matching thermometers to record both readings at the same time.',
])('does not give away a source instruction in a generated practice or recall prompt', exerciseSituation => {
  const source = 'To compare the air in two rooms, use matching thermometers. Except when a thermometer is still settling, record both readings at the same time.';
  const checked = checkGeneratedLesson(source, {
    ...lesson, evidenceEnd: 2, exampleStep: 2,
    exampleGoal: 'make the comparison fair by recording both readings at the same time',
    exerciseSituation,
    recallSituation: 'You are comparing two classrooms. Record both readings at the same time.',
  });
  expect(checked?.lesson.exercise).toMatch(/^Think of a decision from your own day/);
  expect(checked?.lesson.question).toMatch(/^From memory/);
  expect(checked?.lesson.answer).toBe(`“${source}”`);
});

it.each([
  'To compare afternoon air temperatures under the trees and beside the school entrance, use matching shielded thermometers.',
  'Use matching shielded thermometers to compare afternoon air temperatures under the trees and beside the school entrance.',
])('can reuse the source’s goal in practice without repeating the method', instruction => {
  const result = reviewExplicitProcedure(instruction);
  expect(result?.lesson.exercise).toContain('compare afternoon air temperatures under the trees and beside the school entrance');
  expect(result?.lesson.exercise).not.toContain('use matching shielded thermometers');
});

it('keeps distinct setups when the model appends questions to them', () => {
  const checked = checkGeneratedLesson(sources[0].text, {
    ...lesson,
    exerciseSituation: `${lesson.exerciseSituation} How much warmer will one playground be?`,
    recallSituation: `${lesson.recallSituation} What temperature difference will they see?`,
  });
  expect(checked?.lesson.exercise).toBe(`${lesson.exerciseSituation} How would you apply the idea here? Explain your choice.`);
  expect(checked?.lesson.question).toBe(`${lesson.recallSituation} What guidance from the source would you use here?`);
});

it('drops unsupported measurements from both prompts and keeps the worked setup', () => {
  const checked = checkGeneratedLesson(sources[0].text, {
    ...lesson,
    exerciseSituation: 'One school playground is 5 degrees warmer than another.',
    recallSituation: 'Two apartment balconies differ by 10 degrees.',
  });
  expect(checked?.lesson.exercise).toContain('Change one detail in that setup.');
  expect(checked?.lesson.question).toContain('From memory, explain the source’s main guidance');
  expect(checked?.lesson.question).not.toContain('Imagine you want to compare under a tree');
  expect(checked?.lesson.exercise).not.toContain('degrees');
  expect(checked?.lesson.question).not.toContain('degrees');
});

it.each([
  ['compare the survey scores of two different groups', 'Imagine you want to compare the survey scores of two groups of students.'],
  ['compare the heights of two bars with a starting axis at 45 and at zero',
    'Imagine you want to compare the heights of two bars in a chart where the vertical axis starts at 45 and at zero.'],
])('substitutes a transfer task when the practice rephrases the worked example (%s)', (exampleGoal, exerciseSituation) => {
  const source = 'Two bars show a survey score of 48 and 52. If the vertical axis starts at 45, the taller bar can look much larger even though the scores are close. To compare bar lengths, start the axis at zero.';
  const checked = checkGeneratedLesson(source, {
    ...lesson, evidenceEnd: 3, exampleStep: 2, exampleGoal, exerciseSituation,
    recallSituation: `Suppose you want to ${exampleGoal}.`,
  });
  expect(checked?.lesson.exercise).toContain('Change one detail in that setup.');
  expect(checked?.lesson.question).toMatch(/^From memory/);
  expect(checked?.lesson.answer).toBe(`“${source}”`);
});

it('keeps a different practice setting and asks for unaided recall when the same setup comes back', () => {
  const source = 'Use matching instruments to compare readings taken in two places.';
  const exerciseSituation = 'A gardener plans to compare the air in a greenhouse and on the patio.';
  const checked = checkGeneratedLesson(source, {
    ...lesson, exampleGoal: 'compare the air at two bus stops', exerciseSituation,
    recallSituation: 'A gardener wants to compare the air on the patio and in the greenhouse.',
  });
  expect(checked?.lesson.exercise).toContain(exerciseSituation);
  expect(checked?.lesson.question).toMatch(/^From memory/);
});

it('quotes the chosen step without publishing an invented outcome supplied in an old example field', () => {
  const source = 'Apply the same number of coats to both paint samples. Let the samples dry completely. View them under the intended lighting.';
  const response = JSON.stringify({ summary: ['Compare paint samples.'], lesson: {
    ...lesson, sourceNumber: 1, evidenceEnd: 3, exampleStep: 3, exampleGoal: 'choose two paint colors for a wall mural',
    example: 'This suggests that the difference is due to the lighting conditions.',
  }, topicClusters: [] });
  const note = formatScheduledCuration(response, [{ url: sources[0].url, text: source }]);
  expect(note).toContain('- Example: Imagine you want to choose two paint colors for a wall mural. Here is the guidance to apply. “Let the samples dry completely. View them under the intended lighting.”');
  expect(note).not.toContain('the difference is due to the lighting');
  expect(note).toContain(`- Answer: “${source}”`);
});

it.each([1, 2, 3, 4])('keeps the paint procedure together when sentence %i is selected on its own', step => {
  const procedure = 'To compare two paint colors fairly, paint equal-sized samples on the same material using the same number of coats. Let both samples dry completely. Then view both samples side by side under the lighting in which they will be used. Changing several conditions at once makes it harder to tell whether the color or the conditions caused a difference.';
  const source = `A color chart helps you browse options. ${procedure} Some shops offer sample pots.`;
  const sentence = step + 1;
  const checked = checkGeneratedLesson(source, {
    ...lesson, evidenceStart: sentence, evidenceEnd: sentence, exampleStep: sentence,
    exampleGoal: 'choose a color for a wall mural',
  });
  expect(checked?.lesson.example).toContain(`“${procedure}”`);
  expect(checked?.lesson.answer).toBe(`“${procedure}”`);
  expect(source.slice(checked?.evidence.start, checked?.evidence.end)).toBe(procedure);
});

it('keeps cited numbers in the goal and falls back when the goal adds numerical settings', () => {
  const source = 'At 1/1000 of a second a shorter exposure can make a moving subject look sharper. A longer exposure can preserve motion as a streak.';
  const exampleGoal = 'photograph running water at 1/1000 of a second';
  expect(checkGeneratedLesson(source, { ...lesson, exampleGoal })?.lesson.example).toContain(exampleGoal);
  const checked = checkGeneratedLesson(source, { ...lesson, exampleGoal: exampleGoal.replace('1/1000', '1/10') });
  expect(checked).toBeUndefined();
});

it('keeps the lesson without an example when a distinct explanation quotes the source', () => {
  const why = 'Extra coats can change how the finished color looks.';
  const source = `Apply the same number of coats to both samples. ${why}`;
  const checked = checkGeneratedLesson(source, { ...lesson, exampleStep: 2, why });
  expect(checked?.lesson.idea).toBe('“Apply the same number of coats to both samples.”');
  expect(checked?.lesson.example).toBeUndefined();
  expect(checked?.lesson.why).toBe(`“${why}”`);
});

const motion = 'A shorter shutter time records less subject movement during the exposure, so it can make a moving subject look sharper.';
const brightness = 'It also lets less light reach the sensor, so the image may be darker if the other settings stay the same.';
const photography = `${motion}\n  ${brightness} A longer exposure can preserve motion as a streak.`;

it.each([1, 2])('shows the photographic action and its linked trade-off when step %i is selected', exampleStep => {
  const checked = checkGeneratedLesson(photography, {
    ...lesson, evidenceEnd: 3, exampleStep, exampleGoal: 'capture detail in a moving car',
  });
  expect(checked?.lesson.example).toBe(`Imagine you want to capture detail in a moving car. Here is the guidance to apply. “${motion} ${brightness}”`);
  expect(checked?.lesson.answer).toContain('A longer exposure');
});

it.each([1, 2])('restores the linked trade-off when the evidence selects only step %i', exampleStep => {
  const checked = checkGeneratedLesson(photography, {
    ...lesson, evidenceStart: exampleStep, evidenceEnd: exampleStep, exampleStep,
  });
  expect(checked?.lesson.example).toContain(`“${motion} ${brightness}”`);
  expect(checked?.lesson.answer).toBe(`“${motion} ${brightness}”`);
});

it.each([1, 2, 3, 4])('keeps the setup, measurement, condition, and recovery together for worked step %i', exampleStep => {
  const setup = 'To compare how quickly water drains from two planters, use pots of the same size with the same number of drainage holes.';
  const measurement = 'Add the same volume of water and measure at the same time after pouring.';
  const condition = 'Only compare the soil mixes if both pots started with similar moisture.';
  const recovery = 'If one pot was already wet, let it dry to the same starting condition and repeat.';
  const passage = `${setup} ${measurement} ${condition} ${recovery}`;
  const input = { ...lesson, exampleGoal: 'compare drainage in two planters' };
  const checked = checkGeneratedLesson(passage, { ...input, evidenceEnd: 4, exampleStep });
  expect(checked?.lesson.example).toContain(`“${passage}”`);
  const narrow = checkGeneratedLesson(passage, { ...input, evidenceStart: exampleStep, evidenceEnd: exampleStep, exampleStep });
  expect(narrow?.lesson.example).toContain(`“${passage}”`);
  expect(narrow?.lesson.answer).toBe(`“${passage}”`);
  const adjacent = checkGeneratedLesson(passage, { ...input, exampleStep });
  expect(adjacent?.lesson.answer).toBe(`“${passage}”`);
});

it('keeps a lookup-only response as a source review when it offers neither a supported step nor an explanation', () => {
  const source = 'The exhibition opened in May. The main hall displayed photographs.';
  const response = { ...lesson, topic: 'Understanding the timing of events in an exhibition',
    why: 'Knowing the timing is crucial for planning an exhibition.', exampleStep: 2,
    exampleGoal: 'plan a closing reception' };
  expect(checkGeneratedLesson(source, response)).toBeUndefined();
  expect(checkGeneratedLesson(source, { ...response, why: 'The exhibition opened in May.' })).toBeUndefined();
  const note = formatScheduledCuration(JSON.stringify({ summary: ['A visit to an exhibition listing.'],
    lesson: { ...response, sourceNumber: 1 }, topicClusters: [] }), [{ url: sources[0].url, text: source }]);
  expect(note).toContain('A visit to an exhibition listing.');
  expect(note).not.toContain('### Deep Dive');
});

it('does not turn a catalogue entry into instructions based on a plausible worked step', () => {
  const source = 'The collection lists ten prints. The first room has five of them. The opening date was a Friday, and the catalogue has a blue cover.';
  const response = { ...lesson, topic: 'Determining the order of prints in a catalogue',
    why: '', exampleGoal: 'find the first print in the catalogue', exampleStep: 2, evidenceEnd: 3 };
  expect(checkGeneratedLesson(source, response)).toBeUndefined();
  expect(checkGeneratedLesson(source, { ...response, evidenceStart: 2, evidenceEnd: 2 })).toBeUndefined();
  const guidance = 'Use side lighting to compare the texture of two prints.';
  const checked = checkGeneratedLesson(`${source} ${guidance}`, {
    ...response, evidenceStart: 4, evidenceEnd: 4, exampleStep: 4, exampleGoal: 'compare two print textures',
  });
  expect(checked?.lesson.answer).toBe(`“${guidance}”`);
});

it('falls back when the linked restriction cannot fit in the teaching excerpt', () => {
  const setup = 'Use matching thermometers and measure both sites at the same time.';
  const restriction = `Only compare the readings if ${'both sensors have settled and the conditions at both sites remain stable for the duration of the measurement, '.repeat(4)}and the same observer records them.`;
  expect(checkGeneratedLesson(`${setup} ${restriction}`, lesson)).toBeUndefined();
});

it('keeps the origin of a lossy export with a worked step that refers to that export', () => {
  const loss = 'A lossy export discards some information to make the file smaller.';
  const conversion = 'Converting that export to a lossless format does not recover the discarded information.';
  const passage = `${loss} ${conversion}`;
  const checked = checkGeneratedLesson(passage, {
    ...lesson, evidenceEnd: 2, exampleStep: 2, exampleGoal: 'keep an editable recording',
  });
  expect(checked?.lesson.example).toContain(`“${passage}”`);
});

it.each([2, 3])('keeps the axis warning and its remedy together when sentence %i is selected', sentence => {
  const guidance = 'If the vertical axis starts at 45, the taller bar can look much larger even though the scores are close. To compare bar lengths, start the axis at zero.';
  const source = `📊 Two bars show a survey score of 48 and 52. ${guidance} For a chart about trips, use a map.`;
  const checked = checkGeneratedLesson(source, {
    ...lesson, topic: 'How to compare bar lengths', exampleGoal: 'compare two survey scores',
    evidenceStart: sentence, evidenceEnd: sentence, exampleStep: sentence,
  });
  expect(checked?.lesson.example).toContain(`“${guidance}”`);
  expect(checked?.lesson.answer).toBe(`“${guidance}”`);
  expect(source.slice(checked?.evidence.start, checked?.evidence.end)).toBe(guidance);
});

it('keeps an instruction about a different object outside the warning', () => {
  const warning = 'If the pavement gets direct sun, it can be hotter than the surrounding air.';
  const source = `${warning} To measure the air temperature, shield the thermometer from sunlight.`;
  const checked = checkGeneratedLesson(source, lesson);
  expect(checked?.lesson.answer).toBe(`“${warning}”`);
});

it('uses a quoted explanation when the source supports it and drops a contradictory paraphrase', () => {
  const rationale = 'Converting a lossy file to a lossless format does not restore the discarded information.';
  const passage = `Keep a lossless copy if you expect to make more edits. ${rationale}`;
  const grounded = checkGeneratedLesson(passage, { ...lesson, why: rationale })?.lesson;
  expect(grounded?.why).toBe(`“${rationale}”`);
  const contradicted = checkGeneratedLesson(passage, { ...lesson, why: rationale.replace('does not restore', 'restores') })?.lesson;
  expect(contradicted?.why).toBe('As you read the excerpt, look for when the guidance applies.');
  expect(contradicted?.answer).toBe('“Keep a lossless copy if you expect to make more edits.”');
});

it.each([
  ['Imagine you want to compare the air near two benches.', 'Imagine you want to compare the air near two benches.'],
  ['Compare the air near two benches', 'Imagine you want to compare the air near two benches.'],
  ['Imagine comparing the air near two benches.', 'Imagine comparing the air near two benches.'],
])('formats model-provided goal phrasing once (%s)', (exampleGoal, setup) => {
  const checked = checkGeneratedLesson(sources[0].text, { ...lesson, exampleGoal });
  expect(checked?.lesson.example).toBe(`${setup} Here is the guidance to apply. “${sources[0].text}”`);
});

it.each([
  { recallSituation: lesson.exerciseSituation },
  { recallSituation: 'How much warmer will a paved road be than the grass?' },
  { recallSituation: 'A volunteer needs to compare the air around two' },
  { recallSituation: sources[0].text },
])('uses source recall when the proposed question repeats or asks for a prediction (%o)', changes => {
  const checked = checkGeneratedLesson(sources[0].text, { ...lesson, ...changes });
  expect(checked?.lesson.question).toContain('From memory');
  expect(checked?.lesson.answer).toBe(`“${sources[0].text}”`);
});

it('resolves consecutive sentence numbers to the same characters shown to the model', () => {
  const source = '🌳 Field notes.\n  Use matching shielded sensors.\n  Read them at the same time.';
  expect(numberedSentences(source)).toEqual(['1. 🌳 Field notes.', '2. Use matching shielded sensors.', '3. Read them at the same time.']);
  const checked = checkGeneratedLesson(source, { ...lesson, evidenceStart: 2, evidenceEnd: 3, exampleStep: 2 });
  expect(checked?.lesson.answer).toBe('“Use matching shielded sensors. Read them at the same time.”');
  expect(source.slice(checked?.evidence.start, checked?.evidence.end)).toBe('Use matching shielded sensors.\n  Read them at the same time.');
});

it('keeps a short four-sentence passage when the model selects it in full', () => {
  const source = 'Sunlight warms unshielded sensors. Use a shield. Match the height. Read both at the same time.';
  const checked = checkGeneratedLesson(source, { ...lesson, evidenceEnd: 4 });
  expect(checked?.lesson.answer).toBe(`“${source}”`);
});
