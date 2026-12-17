import path from 'path';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { localDate, parseDate } from '../config/date.js';
import { getDatabase, closeDatabase } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { getByDate, getSavedPassages, updateStatus } from '../db/operations.js';
import { getContentByDate } from '../db/content-operations.js';
import { isRecapRevisionCurrent, readRecapRevision } from '../db/recap-revisions.js';
import { readReplayLesson } from '../generators/recap.js';
import { saveDayNote } from '../generators/writer.js';
import { loadConfig, getOutputDir } from '../config/reader.js';
import { localCurationConfig } from '../config/local-model.js';
import { createProvider, isLocalProvider, LocalCurationUnavailable } from '../ai/provider.js';
import { buildCurationPrompt, dailyResponseFormat, formatScheduledCuration } from '../ai/curate.js';
import { scanVaultNotes } from '../ai/vault-scanner.js';
import type { DayPublishCheck } from '../privacy/publish-day.js';

interface CurateOptions {
  date?: string;
  dry?: boolean;
  eod?: boolean;
  localOnly?: boolean;
  scheduled?: boolean;
  isCurrent?: DayPublishCheck;
}

export async function curateCommand(options: CurateOptions = {}): Promise<boolean> {
  const date = options.date ? parseDate(options.date) : localDate();
  const isEndOfDay = options.eod || false;
  const localOnly = options.localOnly || options.scheduled;
  console.error(`Curating daily note for ${date}${isEndOfDay ? ' (end-of-day)' : ''}...`);

  const config = await loadConfig();
  const outputDir = getOutputDir(config);

  const llmConfig = localOnly ? await localCurationConfig(config.llm) : config.llm;
  if (!llmConfig || (localOnly && !isLocalProvider(llmConfig))) {
    console.error('No eligible AI provider configured. Daily Replay can still guide a source review.');
    return true;
  }
  // Allow ANTHROPIC_API_KEY env var as fallback for direct API usage
  if (llmConfig.provider === 'claude' && !llmConfig.apiKey) {
    llmConfig.apiKey = process.env.ANTHROPIC_API_KEY;
  }

  const db = getDatabase();
  try {
    const { applied } = migrate(db);
    if (applied > 0) {
      console.error(`Applied ${applied} migration(s).`);
    }

    const { allCaptures, content, passages, revision } = db.transaction(() => ({
      allCaptures: getByDate(db, date),
      content: getContentByDate(db, date),
      passages: localOnly ? getSavedPassages(db, date) : [],
      revision: options.scheduled && !options.isCurrent ? readRecapRevision(db, date) : undefined,
    }))();
    // The hourly runner also curates today's note directly, outside the recap job.
    const isCurrent: DayPublishCheck | undefined = options.isCurrent
      ?? (revision ? database => isRecapRevisionCurrent(database, revision) : undefined);
    // Get captures ready for curation (content_fetched status)
    const readyCaptures = allCaptures.filter(c => c.status === 'content_fetched');

    if (allCaptures.length === 0) {
      console.error(`No captures found for ${date}`);
      return true;
    }

    console.error(`Found ${allCaptures.length} captures, ${content.length} with extracted content`);

    // Scan vault for existing note titles (for wikilink matching)
    const vaultNotes = await scanVaultNotes(outputDir);
    console.error(`Found ${vaultNotes.length} vault notes for wikilink matching`);

    const { prompt, lessonSources, browsingSample } = buildCurationPrompt(
      date,
      allCaptures,
      content,
      vaultNotes,
      isEndOfDay,
      passages,
      options.scheduled,
    );
    const filename = `${date}.md`;
    const filepath = path.join(outputDir, filename);
    let marker: string | undefined;
    let existing = '';
    if (options.scheduled && !options.dry) {
      const digest = createHash('sha256').update(JSON.stringify([llmConfig.model, llmConfig.ollamaUrl, prompt, dailyResponseFormat])).digest('hex');
      marker = `<!-- second-brain:curation ${digest} -->`;
      existing = await fs.readFile(filepath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      if (existing.match(/^## Highlights\r?\n(<!-- second-brain:curation [0-9a-f]{64} -->)\r?$/m)?.[1] === marker) {
        return true;
      }
    }

    console.error('Generating AI summary...');
    const provider = createProvider(llmConfig, localOnly);
    const summary = options.scheduled
      ? formatScheduledCuration(await provider.complete(prompt, dailyResponseFormat), lessonSources, browsingSample)
      : (await provider.complete(prompt)).trim();
    const heading = /^## Highlights[ \t]*(?=\r?\n|$)/;
    if (!heading.test(summary)) throw new Error('AI response is missing the Highlights section');
    if (marker && readReplayLesson(existing, allCaptures) && !readReplayLesson(summary, allCaptures)) {
      console.error('Local curation returned an incomplete lesson. The scheduler will retry.');
      return false;
    }

    // Regenerate the full daily note with AI summary injected
    const markedSummary = marker ? summary.replace(heading, `## Highlights\n${marker}`) : summary;
    const { generateDailyNote } = await import('../generators/markdown.js');
    const markdown = generateDailyNote(date, allCaptures, undefined, markedSummary);

    if (options.dry) {
      console.log(markdown);
      return true;
    }

    if (!await saveDayNote(date, filepath, markdown, isCurrent)) {
      if (options.scheduled) console.error('The captured material changed during curation. The scheduler will retry.');
      return false;
    }
    console.error(`Wrote ${filepath}`);

    // Update status for curated captures
    for (const capture of readyCaptures) {
      updateStatus(db, capture.url, date, 'curated');
    }

    if (config.autoCommit && !localOnly) {
      const { ensureGitRepo, autoCommitNotes } = await import('../git/auto-commit.js');
      await ensureGitRepo(outputDir);
      if (await autoCommitNotes(outputDir, [filename])) {
        console.error('Auto-committed to notes repository');
      }
    }

    console.error(`Done: curated ${allCaptures.length} captures`);
    return true;
  } catch (err) {
    if (err instanceof LocalCurationUnavailable) {
      console.error(err.message);
      console.error('Daily Replay can still guide a source review.');
    } else {
      console.error('Curate failed:', err);
      process.exitCode = 1;
    }
    return false;
  } finally {
    closeDatabase(db);
  }
}
