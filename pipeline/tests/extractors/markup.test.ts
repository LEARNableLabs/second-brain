import { afterEach, expect, it, vi } from 'vitest';
import { extract as extractArxiv } from '../../src/extractors/arxiv.js';
import { extract as extractGeneral, fetchHtml } from '../../src/extractors/general.js';
import { parseHtmlDocument } from '../../src/extractors/html-document.js';
import { extractContent } from '../../src/extractors/strategy.js';

afterEach(() => vi.unstubAllGlobals());

it('uses HTML document parsing for fallback titles, entities, and malformed paragraphs', async () => {
  const paragraphs = Array.from({ length: 11 }, (_, index) =>
    `<p>Reading ${index + 1} recorded an air temperature near the &amp; sign with <strong>one sensor</strong>.`);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(`<!doctype html>
    <title>Shade &amp; surface</title>
    <meta property="og:description" content="  ">
    <meta name="description" content="Temperature &amp; time of day">
    <body><p>Skip short text.${paragraphs.join('')}`)));

  const { html } = await fetchHtml('https://example.org/walk');
  const result = extractGeneral(parseHtmlDocument(html));
  expect(result.title).toBe('Shade & surface');
  expect(result.body.split('\n\n')).toEqual([
    'Temperature & time of day',
    ...Array.from({ length: 10 }, (_, index) =>
      `Reading ${index + 1} recorded an air temperature near the & sign with one sensor.`),
  ]);
});

it('keeps the instructions and examples in a second section of a single main landmark', async () => {
  const explanation = 'A drainage test measures how water moves through the ground under the conditions present at the site. ';
  const fetch = vi.fn(async () => new Response(`<!doctype html>
    <html><head><title>Drainage guide</title></head><body><div role="main">
    <div class="layout"><p>${explanation.repeat(5)}</p><p>${explanation.repeat(5)}</p></div>
    <div class="layout"><h2>Calculate the rate</h2><ul>
      <li>To calculate drainage, divide the drop by the elapsed time.</li>
      <li>For example, divide 6 inches by 3 hours to get 2 inches per hour.</li>
    </ul></div>
    <div hidden>Hidden promotional material.</div><div style="display:none">Hidden by a display rule.</div>
    <nav>Unrelated navigation.</nav></div></body></html>`));
  vi.stubGlobal('fetch', fetch);
  const result = await extractContent('https://example.org/drainage');
  expect(fetch).toHaveBeenCalledOnce();
  expect(result.body).toContain('Calculate the rate\nTo calculate drainage, divide the drop by the elapsed time.\nFor example, divide 6 inches by 3 hours');
  expect(result.body).not.toContain('Hidden promotional material');
  expect(result.body).not.toContain('Hidden by a display rule');
  expect(result.body).not.toContain('Unrelated navigation');
});

it('reads the first Atom entry, including escaped text, multiple authors and category attributes', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(`<?xml version="1.0"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <title>arXiv query</title>
      <entry>
        <title>Surface &amp;
          air</title><summary><![CDATA[Measure both at the same hour.]]></summary>
        <author><name>Ada</name></author><author><name>Grace</name></author>
        <published> 2026-10-02 </published>
        <category term="physics.ao-ph"/><category label="Missing term"/><category term="cs.CY"/>
      </entry>
      <entry><title>Another result</title><author><name>Lin</name></author></entry>
    </feed>`)));

  const result = await extractArxiv('https://arxiv.org/abs/2610.00020');
  expect(result.title).toBe('Surface & air');
  expect(result.body).toBe('Authors: Ada, Grace\nPublished: 2026-10-02\nCategories: physics.ao-ph, cs.CY\n\nMeasure both at the same hour.');
});
