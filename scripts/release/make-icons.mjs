// Cut the extension icons from the main logo: node scripts/release/make-icons.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sharp = createRequire(path.join(root, 'extension/package.json'))('sharp');

// The artwork sits above the wordmark. Everything outside the navy outline is background.
const crop = { left: 320, top: 195, width: 900, height: 930 };
const { data, info } = await sharp(path.join(root, 'assets/second_brain_logo.png'))
  .extract(crop).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width, height } = info;
const size = width * height;
const isArt = index => {
  const [r, g, b] = data.subarray(index * 3, index * 3 + 3);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128 || r - b > 110;
};
// Keep the two brains and drop the separate rays and sparkles.
const art = new Uint8Array(size);
const seen = new Uint8Array(size);
for (let start = 0; start < size; start++) {
  if (seen[start] || !isArt(start)) continue;
  const part = [start];
  seen[start] = 1;
  for (let next = 0; next < part.length; next++) {
    const index = part[next];
    const x = index % width;
    for (const neighbour of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
      if (neighbour < 0 || neighbour >= size || seen[neighbour] || !isArt(neighbour)) continue;
      seen[neighbour] = 1;
      part.push(neighbour);
    }
  }
  if (part.length > 8000) for (const index of part) art[index] = 1;
}

// Grow a mask by a square radius, one axis at a time.
function grow(mask, radius) {
  const spread = (source, length, lines, step, stride) => {
    const result = new Uint8Array(size);
    for (let line = 0; line < lines; line++) {
      let last = -Infinity;
      const at = position => line * stride + position * step;
      for (let position = 0; position < length; position++) {
        if (source[at(position)]) last = position;
        if (position - last <= radius) result[at(position)] = 1;
      }
      last = Infinity;
      for (let position = length - 1; position >= 0; position--) {
        if (source[at(position)]) last = position;
        if (last - position <= radius) result[at(position)] = 1;
      }
    }
    return result;
  };
  return spread(spread(mask, width, height, 1, width), height, width, width, 1);
}

// The glow breaks the outline where the two brains meet. Seal those gaps, fill from the edges, then undo the growth.
const seal = 24;
const wall = grow(art, seal);
const reached = new Uint8Array(size);
const queue = [];
const visit = index => {
  if (!reached[index] && !wall[index]) { reached[index] = 1; queue.push(index); }
};
for (let x = 0; x < width; x++) { visit(x); visit(size - width + x); }
for (let y = 0; y < height; y++) { visit(y * width); visit(y * width + width - 1); }
while (queue.length) {
  const index = queue.pop();
  const x = index % width;
  if (x > 0) visit(index - 1);
  if (x < width - 1) visit(index + 1);
  if (index >= width) visit(index - width);
  if (index < size - width) visit(index + width);
}
const outside = grow(reached, seal);
const rgba = Buffer.alloc(size * 4);
for (let index = 0; index < size; index++) {
  data.copy(rgba, index * 4, index * 3, index * 3 + 3);
  rgba[index * 4 + 3] = outside[index] ? 0 : 255;
}
const mark = await sharp(rgba, { raw: { width, height, channels: 4 } }).trim().png().toBuffer();

async function icon(file, canvas, inset, { saturation = 1.1, brightness = 1.04, sharpen = false } = {}) {
  let art = sharp(mark).resize(canvas - inset * 2, canvas - inset * 2, {
    fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3',
  }).modulate({ saturation, brightness });
  if (sharpen) art = art.sharpen({ sigma: 0.6 });
  await art.extend({ top: inset, bottom: inset, left: inset, right: inset, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 }).toFile(path.join(root, file));
}

const small = { saturation: 1.35, brightness: 1.25, sharpen: true };
await icon('extension/public/icon-16.png', 16, 0, small);
await icon('extension/public/icon-32.png', 32, 0, small);
await icon('extension/public/icon-48.png', 48, 1, { saturation: 1.2, brightness: 1.12 });
await icon('extension/public/icon-128.png', 128, 2);
// The Chrome Web Store asks for 96 pixels of artwork inside a 128-pixel canvas.
await icon('extension/public/icon-store-128.png', 128, 14);
await icon('extension/public/logo.png', 256, 2);
