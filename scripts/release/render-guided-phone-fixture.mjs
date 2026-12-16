import { focusReplay } from '@second-brain/shared/schemas';
import { sampleReplay } from '@second-brain/shared/sample-replay';
import { buildReplayStoryboard } from '../../pipeline/src/replay/storyboard.ts';
import { renderStandalonePhoneReplay } from '../../pipeline/src/replay/video.ts';

const replay = focusReplay({ ...sampleReplay, date: '2026-11-04' }, sampleReplay.captures[0].url);
const { video } = await renderStandalonePhoneReplay(buildReplayStoryboard(replay), replay);
process.stdout.write(video);
