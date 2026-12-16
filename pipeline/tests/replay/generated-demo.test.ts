import { expect, it } from 'vitest';
import { recapCommand } from '../../src/commands/recap.js';
import { renderDemoRecap } from '../../src/generators/recap.js';

it('embeds the generated movie, chapter times, and escaped transcript in the offline demo', () => {
  const movie = Buffer.from('test video');
  const chapters = [{ title: 'First & next', start: 0 }, { title: 'Recall', start: 44.125 }];
  const transcript = [
    { title: 'First & next', paragraphs: ['Review A & B.'] },
    { title: 'Recall', paragraphs: ['Try the question.'] },
    { title: 'Open <source>', paragraphs: ['Read more.'] },
  ];
  const html = renderDemoRecap(movie, chapters, transcript);
  expect(html).toContain(`data:video/mp4;base64,${movie.toString('base64')}`);
  expect(html).toContain('<option value="0">First &amp; next</option>');
  expect(html).toContain('<option value="44.125">Recall</option>');
  expect(html).toContain('<h3>Open &lt;source&gt;</h3>');
  expect(html).toContain('<p>Review A &amp; B.</p>');
  expect(html).toContain('data-chapter-start="0" aria-label="Jump to First &amp; next at 0:00"');
  expect(html).toContain('data-chapter-start="44.125" aria-label="Jump to Recall at 0:44"');
  expect(html.match(/data-chapter-start="/g)).toHaveLength(2);
  const textDemo = renderDemoRecap(undefined, chapters, transcript);
  expect(textDemo).not.toContain('data-chapter-start="');
  expect(textDemo).not.toContain('id="download-mp4"');
  expect(html).toContain('id="download-mp4" type="button">Download MP4');
  expect(html.match(/data:video\/mp4;base64,/g)).toHaveLength(1);
  expect(html).toContain('id="recall-from-video"');
  expect(html).toContain('id="download-reflection" type="button" disabled>Download reflection');
  expect(html).toContain('id="slides-from-cover"');
  expect(html).toContain('id="browse-captures" type="button">Browse 9 captured items');
  expect(html).toContain('<small>epa.gov · Saved · Deep-dive source</small>');
  expect(html.match(/<small>[^<]*Deep-dive source/g)).toHaveLength(1);
  expect(html).toContain('data-review-visit aria-label="Review Europa Clipper"');
  expect(html).toContain('id="return-to-lesson" type="button">Back to the video');
  expect(html).not.toContain('A fifteen-degree gap');
});

it('requires the fictional demo before rendering a generated shareable video', async () => {
  await expect(recapCommand({ generated: true })).rejects.toThrow('--generated requires --demo');
});
