import { extractFromHtml } from '@extractus/article-extractor';
import type { ExtractedContent } from '@second-brain/shared';
import { parseHtmlDocument, readMainText, readableText } from './html-document.js';

const MAX_WORDS = 5000;
function truncate(text: string, maxWords: number): string {
  const words = text.matchAll(/\S+/gu);
  for (let index = 0; index < maxWords; index++) if (words.next().done) return text;
  const next = words.next();
  return next.done ? text : text.slice(0, next.value.index).trimEnd() + '...';
}

export async function extract(html: string, url: string, document: ReturnType<typeof parseHtmlDocument>): Promise<ExtractedContent | null> {
  const article = await extractFromHtml(html, url);
  if (!article?.content) return null;
  const articleText = readableText(parseHtmlDocument(article.content));
  const mainText = readMainText(document);
  const body = truncate(mainText.length > articleText.length ? mainText : articleText, MAX_WORDS);

  return {
    title: article.title || '',
    body,
    contentType: 'article',
    wordCount: body.split(/\s+/).length,
    extractedAt: Date.now(),
  };
}
