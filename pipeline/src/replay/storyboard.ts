import { replaySource, type ReplayBundle, type ReplayCapture } from '@second-brain/shared/schemas';
import { sampleReplay } from '@second-brain/shared/sample-replay';
import sampleArtwork from '@second-brain/shared/sample-storyboard' with { type: 'json' };

type Panel = { label: string } & ({ text: string } | { items: string[] });

interface CountRatio {
  part: number;
  whole: number;
  percent: number;
  partLabel: string;
  wholeLabel: string;
  cue: number;
}

interface Scene {
  label: string;
  title: string;
  panels: Panel[];
  speech: string[];
  panelCues?: number[];
  diagram?: 'worked_steps' | 'day_overview' | 'surface_gap';
  surface?: number[];
  countRatio?: CountRatio;
  pausePanel?: { label: string; text: string };
  pause?: number;
  timer?: string;
}

function captureTitle(capture: ReplayCapture): string {
  return (capture.title.trim() || capture.domain.trim()).replace(/\s+/g, ' ');
}

function shortTitle(title: string): string {
  const points = [...title];
  return points.length <= 46 ? title : `${points.slice(0, 45).join('').trimEnd()}…`;
}

function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

function dayExamples(captures: ReplayCapture[], focus: ReplayCapture): { title: string; domain: string }[] {
  const recent = captures.filter(capture => capture.url !== focus.url).reverse();
  const ranked = [...recent.filter(capture => capture.source === 'manual'), ...recent.filter(capture => capture.source !== 'manual')];
  const domains = new Set([focus.domain.toLowerCase()]);
  const titles = new Set([shortTitle(captureTitle(focus)).toLowerCase()]);
  const examples: { title: string; domain: string }[] = [];
  for (const distinctDomains of [true, false]) {
    for (const capture of ranked) {
      const title = shortTitle(captureTitle(capture));
      const domain = capture.domain.toLowerCase();
      const key = title.toLowerCase();
      if (!title || titles.has(key) || (distinctDomains && domains.has(domain))) continue;
      domains.add(domain);
      titles.add(key);
      examples.push({ title, domain: capture.domain });
      if (examples.length === 2) return examples;
    }
  }
  return examples;
}

const cueLimit = 150;
const longWordChunks = new RegExp(`.{1,${cueLimit}}`, 'gu');

function speechCues(text: string, splitLongWords = false): string[] {
  const cues: string[] = [];
  const words = text.trim().split(/\s+/u);
  const parts = splitLongWords ? words.flatMap(word => word.match(longWordChunks) ?? []) : words;
  let cue = '';
  for (const word of parts) {
    if (cue && cue.length + 1 + word.length > cueLimit) {
      cues.push(cue);
      cue = '';
    }
    cue = cue ? `${cue} ${word}` : word;
  }
  if (cue) cues.push(cue);
  return cues;
}

const sentenceBoundaries = new Intl.Segmenter('en', { granularity: 'sentence' });

function narratedSteps(parts: string[], singleLabel: string, stepLabel: string, maxPanels: number): Pick<Scene, 'panels' | 'diagram' | 'panelCues' | 'speech'> {
  const stepCount = Math.min(maxPanels, parts.length);
  const panelCues = Array.from({ length: stepCount }, (_, step) => Math.floor(step * parts.length / stepCount));
  return {
    panels: panelCues.map((start, step) => ({
      label: stepCount === 1 ? singleLabel : `${stepLabel} ${step + 1} OF ${stepCount}`,
      text: parts.slice(start, panelCues[step + 1]).join(' '),
    })),
    ...(stepCount > 1 ? { diagram: 'worked_steps', panelCues } : {}),
    speech: parts,
  };
}

function textSteps(text: string, singleLabel: string, stepLabel: string) {
  const parts = Array.from(sentenceBoundaries.segment(text)).flatMap(({ segment }) => speechCues(segment));
  return narratedSteps(parts, singleLabel, stepLabel, 4);
}

function pagedText(text: string, label: string): Pick<Scene, 'panels' | 'diagram' | 'panelCues' | 'speech'> {
  const speech = speechCues(text, true);
  if (speech.length === 1) return { panels: [{ label, text }], speech };
  // Group from the end so a short concluding sentence stays with its context.
  const parts = Array.from(sentenceBoundaries.segment(text)).flatMap(({ segment }) => speechCues(segment, true));
  const pages: string[] = [];
  for (const part of parts.reverse()) {
    const last = pages.at(-1);
    if (last && part.length + 1 + last.length <= cueLimit) {
      pages[pages.length - 1] = `${part} ${last}`;
    } else {
      pages.push(part);
    }
  }
  return narratedSteps(pages.reverse(), label, label, pages.length);
}

function reviewPrompt(text: string, label: string): Pick<Scene, 'panels' | 'diagram' | 'panelCues' | 'speech' | 'pausePanel'> {
  const steps = pagedText(text, label);
  return steps.diagram ? { ...steps, pausePanel: { label, text } } : steps;
}

const explicitCountRatio = /^for example, (?<part>[0-9]{1,6}) (?<partLabel>[a-z]+ (?<unit>[a-z]+)) out of (?<whole>[0-9]{1,6}) (?<wholeLabel>[a-z]+ \k<unit>) give(?:s)? (?:a|an) (?:[a-z]+ ){1,3}rate of (?<percent>[0-9]{1,3}(?:\.[0-9]{1,2})?) ?(?:percent|%)\.$/iu;

function countRatioAtEnd(speech: string[], sourceQuote?: string): CountRatio | undefined {
  const cue = speech.length - 1;
  const sentence = speech[cue]?.replace(/[“”]/gu, '');
  if (!sentence || !sourceQuote?.includes(sentence)) return;
  const match = explicitCountRatio.exec(sentence)?.groups;
  if (!match) return;
  const part = Number(match.part);
  const whole = Number(match.whole);
  const percent = Number(match.percent);
  if (whole === 0 || part > whole || Math.abs(100 * part / whole - percent) > 1e-9) return;
  return { part, whole, percent, partLabel: match.partLabel, wholeLabel: match.wholeLabel, cue };
}

function workedExample(example: string, sourceQuote?: string): Scene {
  const steps = textSteps(example, 'EXAMPLE', 'STEP');
  const countRatio = countRatioAtEnd(steps.speech, sourceQuote);
  return {
    label: 'WORKED EXAMPLE', title: 'See the idea in action',
    ...steps,
    ...(countRatio ? { countRatio } : {}),
    speech: [...steps.speech, 'Explain how the idea informs what you would do next.'],
    pause: 18, timer: 'Explain the example',
  };
}

function openingExcerpt(text: string): string {
  const clean = text.replace(/\s+/gu, ' ').trim();
  if (clean.length <= 420) return clean;
  const firstSentences = Array.from(sentenceBoundaries.segment(clean))
    .filter(({ index, segment }) => index + segment.trimEnd().length <= 419)
    .map(({ segment }) => segment).join('').trimEnd();
  if (firstSentences) return firstSentences;
  const openingWords = clean.slice(0, 419).replace(/\s+\S*$/u, '').replace(/[\uD800-\uDBFF]$/u, '');
  return `${openingWords}…`;
}

export const sourceRecallQuestion = 'What backs up your idea? What remains uncertain?';
export const savedPassageChapter = 'Saved passage';
export const capturedPageChapter = 'From the captured page';

export type ReplayVideoEvidence = { url: string; text: string; cached?: true };

export function buildSampleReplayStoryboard() {
  const storyboard = buildReplayStoryboard(sampleReplay);
  const example = storyboard.scenes.find(scene => scene.label === 'WORKED EXAMPLE');
  const surface = sampleArtwork.scenes.find(scene => scene.diagram === 'surface_gap')?.surface;
  if (example && example.speech.length >= 3 && surface?.length === 2) {
    example.diagram = 'surface_gap';
    example.surface = surface;
    example.panelCues = [0, 1, 2];
  }
  return storyboard;
}

export function buildReplayStoryboard(bundle: ReplayBundle, sourceEvidence?: ReplayVideoEvidence): {
  title: string; minimumDuration: number; scenes: Scene[];
} {
  const { lesson } = bundle;
  const source = replaySource(bundle)!;
  const sourceTitle = captureTitle(source);
  const captures = bundle.captures.length;
  const examples = dayExamples(bundle.captures, source);
  const countLabel = captures === 1 ? 'CAPTURED SOURCE' : 'CAPTURED SOURCES';
  const overview = [`You captured ${captures === 1 ? 'one source' : `${captures} sources`} for this day.`,
    ...examples.map(({ title }, index) => sentence(`${index === 0 ? 'One capture was' : 'Another was'} ${title}`))];
  const hook = lesson ? speechCues(sentence(lesson.why)) : [];
  const introduceFocus = `Let’s focus on ${shortTitle(sourceTitle) || 'the selected source'}`;
  const minimumDuration = 5 * 60;
  const opening: Scene = {
    label: 'DAILY REPLAY', title: lesson?.topic ?? 'Revisit one thing',
    diagram: 'day_overview',
    panels: [
      { label: countLabel, text: String(captures) },
      ...examples.map(example => ({ label: example.domain, text: example.title })),
      { label: 'TODAY’S FOCUS', text: sourceTitle || 'Selected capture' },
    ],
    panelCues: [0, ...overview.map((_, index) => hook.length + index + 1)],
    speech: [
      ...hook,
      ...overview,
      sentence(introduceFocus),
      ...(!lesson ? ['Think back to the source on screen. Name one question that brought you to it.',
        'If you don’t remember, write a question you would like it to answer.'] : []),
    ],
    ...(!lesson ? { pause: 20, timer: 'Pick a question' } : {}),
  };
  if (!lesson) {
    const excerpt = sourceEvidence?.url === source.url ? openingExcerpt(sourceEvidence.text) : '';
    const fromCache = sourceEvidence?.cached === true;
    const evidenceTitle = fromCache ? capturedPageChapter : savedPassageChapter;
    const evidence = excerpt ? textSteps(excerpt, fromCache ? 'SOURCE EXCERPT' : 'SAVED EXCERPT', 'EXCERPT') : undefined;
    return {
      title: 'Source review',
      minimumDuration,
      scenes: [
        opening,
        evidence ? {
          label: 'FIND EVIDENCE', title: evidenceTitle,
          ...evidence,
          panelCues: (evidence.panelCues ?? [0]).map(cue => cue + 1),
          speech: [fromCache ? 'Here is an excerpt from the captured page.' : 'Here is an excerpt from the passage you saved.', ...evidence.speech,
            'Pick one detail that answers your question, or name what you still need to know.'],
          pause: 40, timer: 'Find evidence',
        } : {
          label: 'LOOK FOR EVIDENCE', title: 'Find an answer',
          panels: [{ label: 'YOUR QUESTION', text: 'Where does the source answer it?' },
            { label: 'ONE PIECE OF EVIDENCE', text: 'A passage, a diagram, or a number' }],
          speech: ['Open the selected capture in your Daily Replay. Pause this video if you want more reading time.',
            'Find a passage, diagram, or number that answers your question. If the source leaves it open, write down what you still need to know.'],
          pause: 55, timer: 'Find evidence',
        },
        {
          label: 'PRACTICE', title: 'Use it in a new situation',
          panels: [{ label: 'ONE SENTENCE', text: 'Explain the idea or the question you’re still working on.' },
            { label: 'YOUR EXAMPLE', text: 'Where might it change what you do?' }],
          speech: ['Put the idea in your own words. Think of a decision, task, or conversation where it could make a difference.',
            'Write what you would do and why. If you still have a question, write one way you could test it.'],
          pause: 40, timer: 'Try it yourself',
        },
        {
          label: 'FROM MEMORY', title: 'Check your reasoning',
          panels: [{ label: 'RECALL', text: sourceRecallQuestion }],
          speech: ['Without looking back, name the detail that supports your idea and one thing you’re still unsure about.',
            evidence ? `Use the ${fromCache ? evidenceTitle : 'Saved Passage'} chapter to check your answer. Record the detail or open question in Daily Replay.`
              : 'Check your answer against the source. Save the detail or open question you want to remember in Daily Replay.'],
          pause: 25, timer: 'Recall and reflect',
        },
      ],
    };
  }

  const sourceQuote = lesson.idea === lesson.answer && /^“.+”$/us.test(lesson.idea);
  const practice = reviewPrompt(lesson.exercise, 'EXERCISE');
  return {
    title: lesson.topic,
    minimumDuration,
    scenes: [
      opening,
      sourceQuote ? {
        label: 'FROM THE SOURCE', title: 'Read the guidance',
        ...textSteps(lesson.idea, 'SOURCE EXCERPT', 'EXCERPT'),
      } : {
        label: 'UNDERSTAND IT', title: 'The core idea',
        panels: [{ label: 'IDEA', text: lesson.idea }],
        speech: speechCues(lesson.idea),
      },
      ...(lesson.example ? [workedExample(lesson.example, sourceQuote ? lesson.idea : undefined)] : []),
      {
        label: 'PRACTICE', title: 'Try it',
        ...practice,
        speech: [...practice.speech, 'Take a moment to work it out. Pause if you want more time.'],
        pause: 45, timer: 'Try the exercise',
      },
      {
        label: 'FROM MEMORY', title: 'Check your understanding',
        ...reviewPrompt(lesson.question, 'QUESTION'),
        pause: 18, timer: 'Recall before the answer',
      },
      {
        label: 'ANSWER', title: 'Compare your reasoning',
        ...pagedText(lesson.answer, 'ANSWER'),
      },
      {
        label: 'REVISIT THE SOURCE', title: 'Keep exploring',
        panels: [{ label: 'YOUR REFLECTION', text: 'What will you use next time? When might it fail?' }],
        speech: ['Name a situation where this idea could help and one where you’d want more evidence.',
          'Save a sentence in Daily Replay. You can reopen the original source there to check your thinking.'],
        pause: 30, timer: 'Write a reflection',
      },
    ],
  };
}
