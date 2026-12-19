import { renderFrontmatter } from './frontmatter.js';
import type { CaptureRow } from '../db/operations.js';
import { createModuleLogger } from '@second-brain/shared/logger';
import { rankReviewSources } from '@second-brain/shared/schemas';
import { DAILY_NOTE_MARKER } from '../privacy/day-files.js';

const logger = createModuleLogger('generators:markdown');

export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_\[\]()#+\-!])/g, '\\$1');
}

export function formatEntry(entry: CaptureRow & { description?: string }): string {
  const url = new URL(entry.url);
  const pathname = url.pathname;

  let prefix = '';
  let suffix = '';

  if (entry.source === 'manual') {
    prefix = '⭐ ';
  }

  if (entry.source === 'backfill') {
    suffix = ' *(from history)*';
  }

  const escapedTitle = escapeMarkdown(entry.title);
  const firstLine = `- ${prefix}[${escapedTitle}](${entry.url}) — ${entry.domain}${pathname}${suffix}`;

  if (entry.description) {
    return `${firstLine}\n  ${entry.description}`;
  }

  return firstLine;
}

export function groupByDomain(entries: CaptureRow[]): Record<string, CaptureRow[]> {
  logger.debug({ count: entries.length }, 'grouping entries by domain');
  const grouped: Record<string, CaptureRow[]> = {};

  for (const entry of entries) {
    if (!grouped[entry.domain]) {
      grouped[entry.domain] = [];
    }
    grouped[entry.domain].push(entry);
  }

  // Sort domain keys alphabetically
  const sortedGrouped: Record<string, CaptureRow[]> = {};
  const sortedDomains = Object.keys(grouped).sort((a, b) => a.localeCompare(b));

  for (const domain of sortedDomains) {
    sortedGrouped[domain] = grouped[domain];
  }

  return sortedGrouped;
}

function browsingSnapshot(entries: CaptureRow[], passages: readonly { url: string }[]): string {
  const savedRank = new Map(passages.map(({ url }, index) => [url, index]));
  const rank = (entry: CaptureRow) => savedRank.get(entry.url) ?? savedRank.size;
  const ranked = rankReviewSources(entries).sort((a, b) => rank(a) - rank(b));
  const domains = new Set<string>();
  const items: string[] = [];
  const label = (text: string, limit: number) => escapeMarkdown(
    Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, limit).join('').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  );
  for (const entry of ranked) {
    const domain = entry.domain.toLowerCase();
    if (domains.has(domain)) continue;
    domains.add(domain);
    items.push(`- ${label(entry.title, 140) || 'Untitled'} · ${label(entry.domain, 60)}`);
    if (items.length === 5) break;
  }
  return items.length > 1 ? `\n## Across the day\n${items.join('\n')}\n` : '';
}

export function generateDailyNote(
  date: string,
  entries: CaptureRow[],
  descriptions?: Map<string, string>,
  aiSummary?: string,
  passages: readonly { url: string }[] = [],
): string {
  logger.info({ date, entryCount: entries.length }, 'generating daily note');
  const frontmatter = renderFrontmatter(date, entries);

  let note = frontmatter + '\n' + DAILY_NOTE_MARKER + '\n' + browsingSnapshot(entries, passages);

  if (aiSummary) {
    // Earlier scheduled notes placed the generated snapshot inside Highlights.
    const summary = aiSummary.replace(
      /^(## Highlights\r?\n<!-- second-brain:curation [0-9a-f]{64} -->\r?\n)\r?\n### Across the day\r?\n(?:- [^\r\n]*\r?\n)+(?=\r?\n### Executive Summary\b)/u,
      '$1',
    );
    note += '\n' + summary + '\n\n';
  } else {
    note += '\n## Highlights\n\n';
    note += '*Highlights will appear after the next successful curation.*\n\n';
  }

  note += '## Browsing Log\n\n';

  const grouped = groupByDomain(entries);

  for (const [domain, domainEntries] of Object.entries(grouped)) {
    note += `### ${domain}\n\n`;

    for (const entry of domainEntries) {
      const description = descriptions?.get(entry.url);
      const entryWithDesc = description ? { ...entry, description } : entry;
      note += formatEntry(entryWithDesc) + '\n';
    }

    note += '\n';
  }

  return note;
}
