import { promises as fs } from 'node:fs';
import path from 'node:path';
import { lessonQuotesMatchPassage, rankReviewSources, ReplayBundleSchema, type ReplayBundle } from '@second-brain/shared/schemas';
import { parseDate } from '../config/date.js';
import { reviewExplicitProcedure } from '../ai/generated-lesson.js';
import { closeDatabase, getDatabase } from '../db/connection.js';
import { getContentBody, getReviewableContentUrls } from '../db/content-operations.js';
import { migrate } from '../db/migrate.js';
import { getByDate, getSavedPassages } from '../db/operations.js';
import { isRecapRevisionCurrent, readRecapRevision } from '../db/recap-revisions.js';
import { readReplayLesson, type ReplayLesson } from '../generators/recap.js';
import type { DayPublishCheck } from '../privacy/publish-day.js';
import type { ReplayVideoEvidence } from './storyboard.js';

export async function readReplay(date: string, outputDir: string): Promise<{
  bundle: ReplayBundle;
  captureTimestamps: number[];
  lesson: ReplayLesson | undefined;
  passages: ReturnType<typeof getSavedPassages>;
  passage?: ReturnType<typeof getSavedPassages>[number];
  videoEvidence?: ReplayVideoEvidence;
  isCurrent?: DayPublishCheck;
} | undefined> {
  const day = parseDate(date);
  let note = '';
  try {
    note = await fs.readFile(path.join(outputDir, `${day}.md`), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const db = getDatabase();
  let inputs;
  try {
    migrate(db);
    inputs = db.transaction(() => {
      const captures = getByDate(db, day);
      const passages = getSavedPassages(db, day);
      let lesson = readReplayLesson(note, captures);
      // A scheduled lesson can quote a separate sentence for its explanation.
      if (lesson && /^## Highlights\r?\n<!-- second-brain:curation [0-9a-f]{64} -->\r?$/m.test(note)) {
        const sourceUrl = lesson.source.url;
        const text = passages.find(passage => passage.url === sourceUrl)?.text ?? getContentBody(db, day, sourceUrl)?.slice(0, 1500);
        if (!lessonQuotesMatchPassage(lesson, text)) lesson = undefined;
      }
      if (!lesson) {
        for (const passage of passages) {
          const source = captures.find(capture => capture.url === passage.url);
          if (!source) continue;
          const procedure = reviewExplicitProcedure(passage.text);
          if (procedure) {
            lesson = { ...procedure.lesson, source };
            break;
          }
        }
      }
      let cachedEvidence: ReplayVideoEvidence | undefined;
      if (!lesson) {
        const savedSources = new Set(passages.map(passage => passage.url));
        const reviewable = getReviewableContentUrls(db, day);
        // Edited passages are the evidence for their own sources. Other captures can still support a lesson.
        const candidates = rankReviewSources(captures.filter(capture => !savedSources.has(capture.url) && reviewable.has(capture.url)));
        for (const source of candidates) {
          const text = getContentBody(db, day, source.url);
          if (text && !cachedEvidence) cachedEvidence = { url: source.url, text, cached: true };
          const procedure = text && reviewExplicitProcedure(text);
          if (procedure) {
            lesson = { ...procedure.lesson, source };
            break;
          }
        }
      }
      return { captures, passages, cachedEvidence, lesson, revision: readRecapRevision(db, day) };
    })();
  } finally {
    closeDatabase(db);
  }
  const { captures, passages, cachedEvidence, lesson, revision } = inputs;
  if (!captures.length) return;

  const passage = lesson ? passages.find(item => item.url === lesson.source.url) : passages[0];
  const videoEvidence = !lesson ? passage ?? cachedEvidence : undefined;
  const focusUrl = videoEvidence?.url;
  const bundle = ReplayBundleSchema.parse({
    format: 'second-brain-replay',
    version: 1,
    date: day,
    captures,
    lesson: lesson ? { ...lesson, sourceUrl: lesson.source.url } : undefined,
    ...(focusUrl ? { focusUrl } : {}),
  });
  const isCurrent: DayPublishCheck | undefined = revision ? db => isRecapRevisionCurrent(db, revision) : undefined;
  return { bundle, captureTimestamps: captures.map(capture => capture.timestamp), lesson, passages, ...(passage ? { passage } : {}),
    ...(videoEvidence ? { videoEvidence } : {}),
    ...(isCurrent ? { isCurrent } : {}),
  };
}
