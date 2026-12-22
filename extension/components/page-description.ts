import browser from 'webextension-polyfill';

export const DESCRIPTION_LIMIT = 400;

/** Runs inside the saved page, so it cannot use anything outside this function. */
export function describePage(limit: number): { url: string; text: string } {
  const meta = (selector: string) => document.querySelector<HTMLMetaElement>(selector)?.content ?? '';
  const clean = (value: string) => value.replace(/\s+/gu, ' ').trim();
  let text = clean(meta('meta[property="og:description"]') || meta('meta[name="description"]'));
  if (text.length < 40) {
    const paragraphs = document.querySelectorAll('article p, main p, [role="main"] p, p');
    for (const paragraph of Array.from(paragraphs).slice(0, 60)) {
      const candidate = clean(paragraph.textContent ?? '');
      if (candidate.length >= 80) { text = candidate; break; }
    }
  }
  if (text.length > limit) text = text.slice(0, limit - 1).replace(/\s+\S*$/u, '') + '…';
  return { url: location.href, text };
}

/** Chrome only allows this on the tab where the user just chose to save. */
export async function readPageDescription(tabId: number | undefined, url: string): Promise<string | undefined> {
  if (tabId === undefined) return;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId }, func: describePage, args: [DESCRIPTION_LIMIT],
    });
    const result = injection?.result as ReturnType<typeof describePage> | undefined;
    // The tab can move to another page between the click and the read.
    if (result?.url === url && result.text) return result.text;
  } catch {
    // Some pages, such as the Chrome Web Store, never allow this. The title and address still save.
  }
}
