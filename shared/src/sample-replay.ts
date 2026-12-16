import sample from './demo/sample-replay.json' with { type: 'json' };
import storyboard from './demo/sample-storyboard.json' with { type: 'json' };
import { ReplayBundleSchema, type ReplayChapter } from './schemas.js';

export const sampleReplay = ReplayBundleSchema.parse(sample);
export const sampleTranscript = storyboard.scenes.map(({ title, speech }) => ({ title, paragraphs: speech }));

// Use the WebVTT cue for WebM and the embedded chapter timestamp for the phone movie.
const chapterTimes = [
  { web: 0, phone: 0 },
  { web: 25.078, phone: 25 },
  { web: 60.717, phone: 60.625 },
  { web: 97.520, phone: 97.625 },
  { web: 132.473, phone: 132.500 },
  { web: 193.866, phone: 193.875 },
  { web: 229.533, phone: 229.750 },
  { web: 268.940, phone: 269 },
];

const chapters = chapterTimes.map((times, index) => ({ ...times, title: storyboard.scenes[index].title }));
export const sampleChapters: ReplayChapter[] = chapters.map(({ title, web }) => ({ title, start: web }));
export const samplePhoneChapters: ReplayChapter[] = chapters.map(({ title, phone }) => ({ title, start: phone }));
