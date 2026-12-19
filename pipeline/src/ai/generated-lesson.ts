import { ReplayLessonSchema } from '@second-brain/shared/schemas';
import { z } from 'zod';
import { quotedCountRatio } from './count-ratio.js';

export const GeneratedLessonSchema = ReplayLessonSchema.omit({ sourceUrl: true, idea: true, example: true, exercise: true, question: true, answer: true })
  .extend({
    why: z.string().trim(),
    evidenceStart: z.number().int().positive(),
    evidenceEnd: z.number().int().positive(),
    exampleGoal: z.string().trim().min(1).max(160),
    exampleStep: z.number().int().positive(),
    exerciseSituation: z.string().trim().min(1).max(280),
    recallSituation: z.string().trim().min(1).max(280),
  });

export const lessonInstructions = `Teach one practical rule or distinction from the source. Start by selecting the evidence. Return null if the selected sentences cannot support a specific lesson and a worked example. A schedule, directory, or record that only lists facts may be useful to look up. Return null if it provides no rule or distinction to apply in a new situation.
- evidenceStart and evidenceEnd: Give the first and last sentence numbers for the rule and its necessary conditions. Keep a warning together with the recommended action that addresses it. For a procedure, include the setup, timing, and any later sentence that restricts when to apply it. Keep both branches when the source gives an if/otherwise choice. Use the same number twice if one sentence is enough. Keep the consecutive excerpt within 420 characters. The app teaches and reviews these sentences verbatim.
- topic: Give one short, specific question or insight.
- why: Copy one complete sentence from the source that explains why the choice matters. Use an empty string if the source gives no explanation.
- exampleGoal: Give a concrete hypothetical goal that fits after "Imagine you want to". Use one short verb phrase. Describe the goal before any action is taken or result is known. Keep the decision, conditions, and items being compared consistent with the selected sentences. Use only numerical values from the selected sentences.
- exampleStep: Within the selected range, choose the sentence that directly helps achieve this goal. If the passage names a trade-off, choose the action or effect that addresses the goal. Keep its qualifications within the evidence range. The app quotes the guidance and its context in the worked example.
- exerciseSituation: Put the same decision in a new setting. Change the thing being compared, the setting, or a constraint that matters. Give the setup in one sentence and leave the choice open. The app adds the question.
- recallSituation: Give a one-sentence setup that differs from both the example and practice. Change the setting, object, or constraint again. It must test the same source guidance. Leave the choice open and use only numerical values found in the selected sentences.`;

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

function sourceSentences(source: string) {
  return Array.from(sentenceSegmenter.segment(source), ({ segment, index }) => ({
    text: segment.trim(),
    start: index + segment.length - segment.trimStart().length,
    end: index + segment.trimEnd().length,
  })).filter(sentence => sentence.text.length > 0);
}

export function numberedSentences(source: string): string[] {
  return sourceSentences(source).map(({ text }, index) => `${index + 1}. ${text.replace(/\s+/gu, ' ')}`);
}

function words(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function phrases(tokens: string[], length = 4): Set<string> {
  return new Set(tokens.slice(length - 1).map((_, index) => tokens.slice(index, index + length).join(' ')));
}

function repeats(first: string, second: string): boolean {
  const left = words(first);
  const right = words(second);
  if (left.join(' ') === right.join(' ')) return true;
  const a = phrases(left);
  const b = phrases(right);
  const shorter = Math.min(a.size, b.size);
  const shared = [...a].filter(phrase => b.has(phrase)).length;
  // A long situation can reword the setup while still repeating several clauses of the solution.
  return (shared >= 2 && shared / shorter >= 0.7) || (shared >= 6 && shared / shorter >= 0.35);
}

const scenarioFraming = /^(?:now\s+)?(?:(?:imagine|suppose)\s+)?(?:you\s+(?:(?:want|need|plan)\s+to\s+)?)?/iu;
const scenarioConnectors = new Set([
  'a', 'an', 'and', 'at', 'by', 'different', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'two', 'where', 'with',
]);

function sameScenario(first: string, second: string): boolean {
  if (!first || !second) return false;
  const left = words(first.replace(scenarioFraming, ''));
  const right = words(second.replace(scenarioFraming, ''));
  if (repeats(left.join(' '), right.join(' '))) return true;
  const a = new Set(left.filter(word => !scenarioConnectors.has(word)));
  const b = new Set(right.filter(word => !scenarioConnectors.has(word)));
  const shared = [...a].filter(word => b.has(word)).length;
  // Allow the decision vocabulary to carry over when the new setup also introduces its own details.
  return shared >= 4 && shared / Math.min(a.size, b.size) >= 0.8 && shared / Math.max(a.size, b.size) >= 2 / 3;
}

const writtenNumbers = /\p{Nd}+(?:[.,/]\p{Nd}+)*/gu;

function situationSetup(situation: string, sourceNumbers: Set<string>): string {
  const sentences = sourceSentences(situation);
  while (sentences.at(-1)?.text.match(/[?？][”’"']?$/u)) sentences.pop();
  if (sentences.length !== 1 || !/[.!。！]$/u.test(sentences[0].text)) return '';
  const setup = sentences[0].text.replace(/\s+/gu, ' ');
  if (/[?？]/u.test(setup) || setup.match(writtenNumbers)?.some(number => !sourceNumbers.has(number))) return '';
  return setup;
}

function isRestriction(sentence: string): boolean {
  return /^only\b.+\b(?:if|when|after|where|unless)\b/isu.test(sentence);
}

function needsPreviousSentence(sentence: string, previous = ''): boolean {
  return /^(?:it|they|this|that|these|those|both|also|then|however|but|instead|otherwise|on the other hand)\b/iu.test(sentence)
    || /^\p{L}+\s+(?:it|them|that|those|this|these|both)\b/iu.test(sentence)
    || isRestriction(sentence)
    || (/^to compare\b/iu.test(previous) && /^\p{L}+\s+(?:the same|matching|equal)\b/iu.test(sentence))
    || (/^(?:changing|varying)\b.+\bconditions\b/isu.test(sentence) && /\bboth\b/iu.test(previous))
    || (/^if\b/iu.test(sentence) && isRestriction(previous));
}

function followsWarning(sentence: string, previous: string): boolean {
  if (!/^if\b/iu.test(previous)) return false;
  // Link a goal-led instruction to a conditional warning about the same object.
  const object = /^to\s+[^,]+,\s+\p{L}+\s+the\s+(\p{L}+)/iu.exec(sentence)?.[1];
  return object !== undefined && words(previous).includes(object.toLowerCase());
}

const comparisonDirective = /^(?:to |if you (?:plan|want|need) to )(compare [^,?!]{1,150}),\s+(?:use|match|measure|keep|record|hold|take|apply)\s+/iu;
const calculationDirective = /^to (calculate [^,?!]{1,150}),\s+(?:divide|multiply|add|subtract)\s+/iu;
const calculationQualifier = /^(?:exclude\b|(?:(?:do not|never|only)\s+(?:count|include)|(?:count|include)\s+only)\b)/iu;
const calculationExample = /^(?:for example\b|example:)/iu;
const methodFirstComparison = /^(use (?:matching|identical|the same|equal) [^.!?]{1,150}?)\s+to (compare [^.!?]{1,150})[.!]?$/iu;
const measurementOrPhotographyDirective = /^to ((?:measure|photograph) [^,?!]{1,150}),\s+(?:use|choose|place|hold|set)\s+/iu;
const shorterExposure = /^to photograph [^,?!]+,\s+(?:use|choose|set) a shorter (?:shutter|exposure) time[.!]$/iu;
const darkerImage = /^it (?:also )?lets in less light, so the (?:image|photo) (?:can|may) be darker\b/iu;
const conditionContinuation = /^(?:unless|except\s+(?:if|when)|provided\s+that|as\s+long\s+as)\b/iu;
const purposeBeforeInstruction = /^(?:to |if you (?:plan|want|need) to )(?:compare|calculate|measure|photograph) [^,?!]+,\s+/iu;
const paragraphBreak = /\r?\n[^\S\r\n]*\r?\n/u;
const lookupRecord = /\b(?:catalog(?:ue)?|directory|exhibition|inventory|opening (?:date|hours)|timetable|(?:class|event|festival|meeting|session|workshop)\s+(?:begins?|ends?|starts?))\b/iu;
const matchedConditions = /^(?:check|hold|keep|measure|place|read|record|use|view)\s+[^.!?]*\b(?:the same|equal|identical|matching)\b/iu;
const instruction = /^(?:(?:to|when|if|unless|then|otherwise)\b[^,]*,\s*)?(?:add|allow|apply|avoid|choose|check|compare|divide|do not|hold|keep|let|match|measure|multiply|open|place|read|record|remove|select|set|shield|start|subtract|take|try|use|view|wait|write)\b/iu;
const explanation = /\b(?:because|therefore|whereas|rather than|so that|depends? on|means|refers to|differs? from|(?:more|less|better|higher|lower|larger|smaller|warmer|colder) than|(?:can|may) (?:affect|cause|change|distort|exceed|improve|lead to|make|mislead|prevent|preserve|reduce)|does not (?:distinguish|measure|recover|restore))\b/iu;

function conditionalProcedure(source: string, sentences: ReturnType<typeof sourceSentences>, index: number) {
  const previous = sentences[index - 1];
  const branch = sentences[index];
  const alternative = sentences[index + 1];
  if (!previous || !branch || !alternative || !/^otherwise\b/iu.test(alternative.text)) return;
  if (paragraphBreak.test(source.slice(previous.end, branch.start))
    || paragraphBreak.test(source.slice(branch.end, alternative.start))) return;

  let first = index - 1;
  while (first > 0 && matchedConditions.test(sentences[first].text)
    && !paragraphBreak.test(source.slice(sentences[first - 1].end, sentences[first].start))) first--;
  const setup = sentences[first];
  const method = /^to\s+([^,?!]{1,150}),\s+(?:use|choose|set|keep|record|measure|place|take|hold|add)\s+(.+)/isu.exec(setup.text);
  const object = /^if\s+(?:the|your)\s+(\p{L}+)/iu.exec(branch.text)?.[1];
  if (method && object && words(source.slice(setup.start, previous.end)).includes(object.toLowerCase())) {
    const condition = /^if\s+([^,?!]+),/iu.exec(branch.text)?.[1];
    return { goal: method[1].replace(/\s+/gu, ' '), condition: condition?.replace(/\s+/gu, ' ') };
  }
}

function calculationLinks(source: string, sentences: ReturnType<typeof sourceSentences>) {
  const links = new Set<number>();
  let operands: Set<string> | undefined;
  for (const [index, { text, start }] of sentences.entries()) {
    const calculation = calculationDirective.exec(text);
    if (calculation) {
      operands = new Set(words(text.slice(calculation[0].length))
        .filter(word => word.length >= 3 && !scenarioConnectors.has(word)));
      continue;
    }
    const calculationTerms = operands;
    if (!calculationTerms) continue;
    const inParagraph = !paragraphBreak.test(source.slice(sentences[index - 1].end, start));
    const qualifies = calculationQualifier.test(text) && words(text).some(word => calculationTerms.has(word));
    if (inParagraph && (qualifies || calculationExample.test(text))) links.add(index);
    else operands = undefined;
  }
  return links;
}

function linkedRange(source: string, sentences: ReturnType<typeof sourceSentences>, calculations: Set<number>, first: number, last: number) {
  const linked = (index: number) => {
    const { text: previous, end } = sentences[index - 1];
    const { text: sentence, start } = sentences[index];
    const gap = source.slice(end, start);
    if (conditionContinuation.test(sentence)) return !paragraphBreak.test(gap);
    if (matchedConditions.test(sentence) && (/^to compare\b/iu.test(previous) || matchedConditions.test(previous))) {
      return !paragraphBreak.test(gap);
    }
    if (conditionalProcedure(source, sentences, index)) return true;
    return calculations.has(index) || needsPreviousSentence(sentence, previous) || followsWarning(sentence, previous)
      || (/^for\s/iu.test(previous) && /^if you\s/iu.test(sentence)
        && comparisonDirective.test(sentence.replace(/\s+/gu, ' ')) && !/[\r\n]/u.test(gap))
      || (calculationDirective.test(previous) && calculationExample.test(sentence));
  };
  while (first > 0 && linked(first)) first--;
  while (last + 1 < sentences.length && linked(last + 1)) last++;
  return { first, last, start: sentences[first].start, end: sentences[last].end };
}

export function checkGeneratedLesson(source: string, generated: z.infer<typeof GeneratedLessonSchema>) {
  const { topic, why, evidenceStart, evidenceEnd, exerciseSituation, recallSituation, exampleGoal, exampleStep } = generated;
  if (!topic.trim()) return;
  const sentences = sourceSentences(source);
  if (evidenceEnd < evidenceStart || evidenceEnd > sentences.length) return;
  const calculations = calculationLinks(source, sentences);
  const { start, end } = linkedRange(source, sentences, calculations, evidenceStart - 1, evidenceEnd - 1);
  const quote = source.slice(start, end).replace(/\s+/gu, ' ');
  if (quote.length < 12 || quote.length > 420) return;
  if (lookupRecord.test(source) && !sourceSentences(quote).some(({ text }) => instruction.test(text) || explanation.test(text))) return;
  const rationale = why.trim().replace(/\s+/gu, ' ');
  const sourceRationale = rationale.length <= 420
    && sentences.some(sentence => sentence.text.replace(/\s+/gu, ' ') === rationale);
  const sourceNumbers = new Set(quote.match(writtenNumbers) ?? []);
  const proposedGoal = exampleGoal.trim()
    .replace(/^(?:(?:imagine\s+)?you\s+want\s+to\s+|to\s+)+/iu, '')
    .replace(/\.$/u, '');
  const candidate = sentences[exampleStep - 1];
  const stepRange = candidate && candidate.start >= start && candidate.end <= end
    ? linkedRange(source, sentences, calculations, exampleStep - 1, exampleStep - 1)
    : undefined;
  let procedure;
  if (stepRange) {
    for (let index = stepRange.first + 1; index < stepRange.last && !procedure; index++) {
      procedure = conditionalProcedure(source, sentences, index);
    }
  }
  const goal = procedure?.goal ?? proposedGoal;
  const usableGoal = /\p{L}/u.test(goal) && !/[?!？！]/u.test(goal) && sourceSentences(goal).length === 1
    && !goal.match(writtenNumbers)?.some(number => !sourceNumbers.has(number));
  const step = usableGoal && stepRange && source.slice(stepRange.start, stepRange.end).replace(/\s+/gu, ' ');
  const exampleSetup = step && (/^imagine\s/iu.test(goal)
    ? `I${goal.slice(1)}.`
    : `Imagine you want to ${goal.replace(/^[A-Z](?=[a-z])/u, first => first.toLowerCase())}.`);
  const example = exampleSetup && `${exampleSetup} Here is the guidance to apply. “${step}”`;
  if (!example && !(sourceRationale && rationale !== quote)) return;

  // Small models sometimes return a question or reuse the worked example. Keep the source-backed lesson
  // and give the reader a transfer task when an invented situation would repeat or give away the answer.
  const guidance = sourceSentences(quote).map(({ text }) =>
    methodFirstComparison.exec(text)?.[1] ?? text.replace(purposeBeforeInstruction, '')).join(' ');
  const guidancePhrases = phrases(words(guidance), 6);
  const givesAwayGuidance = (text: string) => repeats(guidance, text)
    || [...phrases(words(text), 6)].some(phrase => guidancePhrases.has(phrase));
  const repeatsAnswer = (text: string) => repeats(quote, text) || givesAwayGuidance(text);
  const practiceSetup = situationSetup(exerciseSituation, sourceNumbers);
  const recallSetup = situationSetup(recallSituation, sourceNumbers);
  const practice = practiceSetup && !sameScenario(goal, practiceSetup) && !repeatsAnswer(practiceSetup);
  const recall = recallSetup && !sameScenario(goal, recallSetup)
    && !(practice && sameScenario(practiceSetup, recallSetup)) && !repeatsAnswer(recallSetup);
  const canReuseSetup = exampleSetup && !givesAwayGuidance(goal);
  const sourceQuote = `“${quote}”`;
  const exercise = procedure?.condition && exampleSetup ? `${exampleSetup} Suppose ${procedure.condition}. What would you do next, and why?`
    : practice && !procedure ? `${practiceSetup} How would you apply the idea here? Explain your choice.`
    : canReuseSetup ? `${exampleSetup} Change one detail in that setup. Would the same guidance still apply? Explain your choice.`
    : 'Think of a decision from your own day where this idea could help. What would you do, and what would you check first?';
  const question = recall && !procedure ? `${recallSetup} What guidance from the source would you use here?`
    : 'From memory, explain the source’s main guidance. What limit, condition, or reason helps you decide when to use it?';

  return {
    lesson: {
      topic: procedure ? goal[0].toUpperCase() + goal.slice(1) : topic,
      why: sourceRationale ? `“${rationale}”` : 'As you read the excerpt, look for when the guidance applies.',
      idea: sourceQuote,
      ...(example ? { example } : {}),
      exercise, question,
      answer: sourceQuote,
    },
    evidence: { start, end },
  };
}

export function reviewExplicitProcedure(source: string) {
  if (!/\bto\s+(?:compare|calculate|measure|photograph)\b/iu.test(source)) return;
  const sentences = sourceSentences(source);
  for (const [index, { text }] of sentences.entries()) {
    const instruction = text.replace(/\s+/gu, ' ');
    const goal = (comparisonDirective.exec(instruction) ?? calculationDirective.exec(instruction)
      ?? measurementOrPhotographyDirective.exec(instruction))?.[1] ?? methodFirstComparison.exec(instruction)?.[2];
    if (!goal) continue;
    const step = index + 1;
    const checked = checkGeneratedLesson(source, {
      topic: goal[0].toUpperCase() + goal.slice(1), why: '',
      evidenceStart: step, evidenceEnd: step, exampleGoal: goal, exampleStep: step,
      exerciseSituation: '', recallSituation: '',
    });
    if (checked?.lesson.example) {
      const recallGoal = goal[0].toLowerCase() + goal.slice(1);
      checked.lesson.question = `How would you ${recallGoal}? Include any conditions or trade-offs from the source.`;
      const next = sentences[index + 1];
      if (shorterExposure.test(instruction) && next && next.end <= checked.evidence.end
        && darkerImage.test(next.text.replace(/\s+/gu, ' '))) {
        checked.lesson.exercise = 'You are taking the same kind of photo in dimmer light and still want the subject to look sharp. '
          + 'If you follow the source’s advice, what might happen to the brightness of the image?';
      } else {
        const ratio = quotedCountRatio(sourceSentences(checked.lesson.example).at(-1)?.text, checked.lesson.idea);
        if (ratio) {
          checked.lesson.exercise = `Keep the count of ${ratio.partLabel} at ${ratio.part}. Now increase the count of ${ratio.wholeLabel}. `
            + 'Would the percentage rise, fall, or stay the same? Explain why.';
        }
      }
      return checked;
    }
  }
}
