import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readReplayChapters } from '@second-brain/shared/schemas';
import { sampleReplay } from '@second-brain/shared/sample-replay';
import { localDate, parseDate } from '../config/date.js';
import { getOutputDir, loadConfig, type Config } from '../config/reader.js';
import { dailyVideoEnabled } from '../config/daily-video.js';
import { finishRecap, getRecapRevision, isRecapRevisionCurrent, takeOlderRecap, type ScheduledDay } from '../db/recap-revisions.js';
import { renderDemoRecap, renderRecap } from '../generators/recap.js';
import { saveDayNote } from '../generators/writer.js';
import type { DayPublishCheck } from '../privacy/publish-day.js';
import { readBundledSampleVideo } from '../replay/bundled-sample-video.js';
import { readReplay } from '../replay/read.js';
import { buildReplayStoryboard, buildSampleReplayStoryboard } from '../replay/storyboard.js';
import { renderStandalonePhoneReplay, saveReplayVideo } from '../replay/video.js';

interface RecapOptions {
  date?: string;
  dry?: boolean;
  demo?: boolean;
  generated?: boolean;
  ifMissing?: boolean;
  bundle?: boolean;
  video?: boolean;
  mp4?: boolean;
  standalone?: boolean;
  scheduled?: boolean;
}

export async function recapCommand(options: RecapOptions): Promise<void> {
  if (options.generated) {
    if (!options.demo) throw new Error('--generated requires --demo');
    const storyboard = buildSampleReplayStoryboard();
    const { video, captions } = await renderStandalonePhoneReplay(storyboard, sampleReplay);
    const transcript = storyboard.scenes.map(({ title, speech }) => ({ title, paragraphs: speech }));
    process.stdout.write(options.mp4 ? video : renderDemoRecap(video, readReplayChapters(captions), transcript));
    return;
  }
  if (options.demo) {
    const video = (options.video || options.mp4)
      ? await readBundledSampleVideo(options.mp4 ? 'phone-replay' : 'video')
      : undefined;
    process.stdout.write(options.mp4 && video ? video : renderDemoRecap(video));
    return;
  }

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const date = options.date ? parseDate(options.date) : localDate(yesterday);
  const config = await loadConfig();
  if (!options.scheduled) {
    await writeReplay(date, config, options);
    return;
  }

  async function refresh(job?: ScheduledDay) {
    if (job && await writeReplay(job.date, config, options, db => isRecapRevisionCurrent(db, job))) finishRecap(job);
  }
  if (options.date) {
    await refresh(getRecapRevision(date));
    return;
  }

  const jobs = [() => getRecapRevision(date), () => takeOlderRecap(date)];
  for (const pending of jobs) {
    try {
      await refresh(pending());
    } catch (error) {
      console.error('Scheduled replay failed:', error);
      process.exitCode = 1;
    }
  }
}

async function writeReplay(date: string, config: Config, options: RecapOptions, isCurrent?: DayPublishCheck): Promise<boolean> {
  const outputDir = getOutputDir(config);
  const suffix = options.standalone ? '-standalone.html'
    : options.mp4 ? '-mobile-video.html' : options.video ? '-video.html' : options.bundle ? '.second-brain.json' : '.html';
  const filepath = path.join(outputDir, 'recaps', date + suffix);

  if (options.ifMissing) {
    try {
      await fs.access(filepath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  let curationReady = true;
  if (options.scheduled) {
    const { curateCommand } = await import('./curate.js');
    curationReady = await curateCommand({ date, eod: true, scheduled: true, isCurrent });
  }
  const replay = await readReplay(date, outputDir);
  if (!replay) {
    console.error(`No captures found for ${date}`);
    return false;
  }
  const isReplayCurrent = isCurrent ?? replay.isCurrent;

  if (options.video || options.mp4 || options.standalone) {
    const format = options.standalone ? 'standalone' : options.mp4 ? 'mp4' : 'webm';
    const storyboard = buildReplayStoryboard(replay.bundle, format === 'webm' ? replay.videoEvidence : undefined);
    if (options.dry) process.stdout.write(JSON.stringify(storyboard, null, 2) + '\n');
    else await saveReplayVideo(filepath, date, storyboard, replay.bundle, format, isReplayCurrent);
    return true;
  }

  const output = options.bundle
    ? JSON.stringify(replay.bundle, null, 2) + '\n'
    : renderRecap(date, replay.bundle.captures, replay.lesson, { sourceUrl: replay.bundle.focusUrl });
  if (options.dry) {
    process.stdout.write(output);
    return true;
  }
  let existing: string | undefined;
  if (options.scheduled) {
    try {
      existing = await fs.readFile(filepath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (existing !== output) {
    if (!await saveDayNote(date, filepath, output, isReplayCurrent)) return false;
    console.error(`Wrote ${filepath}`);
  }
  if (options.scheduled && await dailyVideoEnabled(config.dailyVideo)) {
    await saveReplayVideo(path.join(outputDir, 'recaps', date + '-video.html'), date,
      buildReplayStoryboard(replay.bundle, replay.videoEvidence), replay.bundle, 'webm', isReplayCurrent);
  }
  return curationReady;
}
