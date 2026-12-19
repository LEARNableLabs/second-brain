export const DAILY_NOTE_MARKER = '<!-- second-brain:daily-note -->';

export function isDailyNote(content: string): boolean {
  if (content.includes(DAILY_NOTE_MARKER)) return true;
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? '';
  return /^date:\s+/.test(frontmatter) && /^captures:\s+\d+\s*$/m.test(frontmatter)
    && /^top_domains:/m.test(frontmatter) && /^## Highlights\s*$/m.test(content)
    && /^## Browsing Log\s*$/m.test(content);
}

export function isReplayPage(content: string, date: string, video: boolean): boolean {
  const title = video ? 'Daily Replay video' : 'Daily Replay';
  return content.startsWith('<!doctype html>') && content.includes(`<title>${title} · ${date}</title>`);
}

export function isReplayBundle(content: string, date: string): boolean {
  try {
    const { format, version, date: bundleDate } = JSON.parse(content);
    return format === 'second-brain-replay' && version === 1 && bundleDate === date;
  } catch {
    return false;
  }
}

export const replayMedia = [
  { suffix: '-video', format: 'webm' },
  { suffix: '-mobile-video', format: 'mp4' },
] as const;

export const replayPageSuffixes = ['.html', ...replayMedia.map(media => media.suffix + '.html'), '-standalone.html'];

export const MEDIA_VERSION = /^[0-9a-f]{64}$/;

export function replayStagingPrefix(date: string): string {
  return `.second-brain-video-${date}-`;
}
