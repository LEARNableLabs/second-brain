import { getElementsByTagName, textContent } from 'domutils';
import type { ExtractedContent } from '@second-brain/shared';
import { parseHtmlDocument, readMeta } from './html-document.js';

const MAX_PARAGRAPHS = 10;
const USER_AGENT = 'SecondBrain/1.0 (Knowledge Capture)';

export async function fetchHtml(url: string): Promise<{ html: string; url: string }> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    headers: { 'User-Agent': USER_AGENT },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const bytes = await response.arrayBuffer();
  const header = response.headers.get('content-type')?.match(/\bcharset\s*=\s*["']?([\w-]+)/i)?.[1];
  const head = new TextDecoder().decode(bytes.slice(0, 1024));
  const charset = header ?? head.match(/<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i)?.[1] ?? 'utf-8';
  let decoder: TextDecoder;
  try { decoder = new TextDecoder(charset); }
  catch { decoder = new TextDecoder(); }
  return { html: decoder.decode(bytes), url: response.url || url };
}

export function extract(document: ReturnType<typeof parseHtmlDocument>): ExtractedContent {
  const title =
    readMeta(document, 'property', 'og:title') ||
    textContent(getElementsByTagName('title', document)).trim();

  const description = readMeta(document, 'property', 'og:description') || readMeta(document, 'name', 'description');

  // Grab first N paragraphs of body text
  const paragraphs: string[] = [];
  for (const element of getElementsByTagName('p', document)) {
    if (paragraphs.length >= MAX_PARAGRAPHS) break;
    const text = textContent(element).trim();
    if (text.length > 30) {
      paragraphs.push(text);
    }
  }

  const parts = [description, ...paragraphs].filter(Boolean);
  const body = parts.join('\n\n');

  return {
    title,
    body,
    contentType: 'general',
    wordCount: body.split(/\s+/).length,
    extractedAt: Date.now(),
  };
}
