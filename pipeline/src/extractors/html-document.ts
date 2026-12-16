import { findAll, getChildren, getElementsByTagName, isTag, isText } from 'domutils';
import { parse } from 'parse5';
import { adapter } from 'parse5-htmlparser2-tree-adapter';

export function parseHtmlDocument(html: string) {
  return parse(html, { treeAdapter: adapter, scriptingEnabled: true });
}

export function readMeta(document: ReturnType<typeof parseHtmlDocument>, attribute: 'name' | 'property', value: string) {
  const element = getElementsByTagName('meta', document).find(node => node.attribs[attribute] === value);
  return element?.attribs.content?.trim() ?? '';
}

const layout = new Set(['aside', 'button', 'footer', 'form', 'header', 'nav', 'noscript', 'script', 'style', 'svg', 'template']);
const blocks = new Set(['article', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);

function isHidden(attributes: Record<string, string>) {
  return 'hidden' in attributes || attributes['aria-hidden'] === 'true'
    || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/iu.test(attributes.style ?? '');
}

function collectText(node: Parameters<typeof getChildren>[0]): string {
  if (isText(node)) return node.data.replace(/\s+/gu, ' ');
  const tag = isTag(node) ? node.name : '';
  if (layout.has(tag)) return '';
  if (isTag(node) && (isHidden(node.attribs) || ['navigation', 'complementary'].includes(node.attribs.role))) return '';
  const content = getChildren(node).map(collectText).join('');
  return blocks.has(tag) ? `\n${content}\n` : content;
}

export function readableText(node: Parameters<typeof getChildren>[0]): string {
  return collectText(node).split('\n').map(line => line.replace(/\s+/gu, ' ').trim()).filter(Boolean).join('\n');
}

export function readMainText(document: ReturnType<typeof parseHtmlDocument>): string {
  const landmarks = findAll(element => !isHidden(element.attribs)
    && (element.name === 'main' || element.attribs.role === 'main'), getChildren(document));
  if (landmarks.length !== 1 || getElementsByTagName('article', landmarks[0]).length) return '';
  return readableText(landmarks[0]);
}
