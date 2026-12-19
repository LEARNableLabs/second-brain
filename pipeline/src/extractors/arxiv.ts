import { getElementsByTagName, textContent } from 'domutils';
import { parseDocument } from 'htmlparser2';
import type { ExtractedContent } from '@second-brain/shared';

const ARXIV_API = 'http://export.arxiv.org/api/query';
const USER_AGENT = 'SecondBrain/1.0 (Knowledge Capture)';

function parseArxivId(url: string): string | null {
  // Matches: arxiv.org/abs/2103.00020, arxiv.org/pdf/2103.00020
  const match = url.match(/arxiv\.org\/(?:abs|pdf)\/([^\/?#]+)/);
  return match?.[1] ?? null;
}

export function canHandle(domain: string): boolean {
  return domain === 'arxiv.org' || domain.endsWith('.arxiv.org');
}

export async function extract(url: string): Promise<ExtractedContent> {
  const arxivId = parseArxivId(url);
  if (!arxivId) {
    throw new Error(`Cannot parse arXiv ID from ${url}`);
  }

  const apiUrl = `${ARXIV_API}?id_list=${arxivId}`;
  const response = await fetch(apiUrl, {
    signal: AbortSignal.timeout(10_000),
    headers: { 'User-Agent': USER_AGENT },
  });

  if (!response.ok) {
    throw new Error(`ArXiv API HTTP ${response.status}`);
  }

  const document = parseDocument(await response.text(), { xmlMode: true });
  const [entry] = getElementsByTagName('entry', document, true, 1);
  if (!entry) {
    throw new Error(`No entry found for arXiv ID ${arxivId}`);
  }

  const title = textContent(getElementsByTagName('title', entry.children)).replace(/\s+/g, ' ').trim();
  const abstract = textContent(getElementsByTagName('summary', entry.children)).replace(/\s+/g, ' ').trim();
  const authorNames = new Set(getElementsByTagName('author', entry.children)
    .flatMap(author => getElementsByTagName('name', author.children)));
  const authors = [...authorNames].map(name => textContent(name));
  const categories = getElementsByTagName('category', entry.children)
    .map(element => element.attribs.term).filter(term => term !== undefined);
  const published = textContent(getElementsByTagName('published', entry.children)).trim();

  const body = [
    `Authors: ${authors.join(', ')}`,
    `Published: ${published}`,
    `Categories: ${categories.join(', ')}`,
    '',
    abstract,
  ].join('\n');

  return {
    title,
    body,
    contentType: 'paper',
    wordCount: body.split(/\s+/).length,
    extractedAt: Date.now(),
  };
}
