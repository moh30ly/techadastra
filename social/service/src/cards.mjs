// Renders the square Instagram image card for a post as a JPEG (Instagram only accepts JPEG).
// Text is converted to vector outlines with the site's font (Inter), so no fonts need to be installed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { MEDIA_DIR } from './config.mjs';

const require = createRequire(import.meta.url);
const font = (w, subset) =>
  opentype.parse(toArrayBuffer(fs.readFileSync(require.resolve(`@fontsource/inter/files/inter-${subset}-${w}-normal.woff`))));
const toArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

// Each weight comes in two files: basic Latin, and Latin Extended (ş, ğ, ı, İ, ü …).
const FONTS = {};
const getFonts = (w) => (FONTS[w] ||= [font(w, 'latin'), font(w, 'latin-ext')]);

function pick(fonts, ch) {
  for (const f of fonts) if (f.charToGlyphIndex(ch) > 0) return f;
  return fonts[0];
}

/** Lays out one line of text as SVG path data; returns { d, width }. */
function line(text, x, y, size, weight, tracking = 0) {
  const fonts = getFonts(weight);
  let cx = x, d = '';
  const chars = [...text];
  chars.forEach((ch, i) => {
    const f = pick(fonts, ch);
    const g = f.charToGlyph(ch);
    d += g.getPath(cx, y, size).toPathData(2);
    let adv = g.advanceWidth * (size / f.unitsPerEm);
    const next = chars[i + 1];
    if (next && pick(fonts, next) === f) adv += f.getKerningValue(g, f.charToGlyph(next)) * (size / f.unitsPerEm);
    cx += adv + tracking * size;
  });
  return { d, width: cx - x };
}
const measure = (text, size, weight, tracking = 0) => line(text, 0, 0, size, weight, tracking).width;

function wrap(text, size, weight, maxW) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (!cur || measure(t, size, weight) <= maxW) cur = t;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

const STYLES = {
  navy: { bg: '<rect width="1080" height="1080" fill="#0b2545"/>', ink: '#ffffff', sub: '#d8b65e', muted: 'rgba(255,255,255,0.62)', mark: ['#ffffff', '#0b2545'] },
  white: { bg: '<rect width="1080" height="1080" fill="#ffffff"/>', ink: '#0b2545', sub: '#1b4fd1', muted: '#4a5670', mark: ['#0b2545', '#ffffff'] },
  gold: {
    bg: '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6ead0"/><stop offset="1" stop-color="#e9d3a0"/></linearGradient></defs><rect width="1080" height="1080" fill="url(#g)"/>',
    ink: '#0b2545', sub: '#0b2545', muted: 'rgba(11,37,69,0.65)', mark: ['#0b2545', '#ffffff'],
  },
};

const mark = (x, y, s, [bg, fg]) => `<g transform="translate(${x} ${y}) scale(${s / 40})">
  <rect width="40" height="40" rx="11" fill="${bg}"/>
  <path d="M11 30 20 10l9 20" fill="none" stroke="${fg}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M13.6 23.5c4.6-2.2 10.6-2.6 15.6-1" fill="none" stroke="${fg}" stroke-width="2.2" stroke-linecap="round"/>
  <path d="M30 6.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z" fill="#d8b65e"/></g>`;

export function cardSvg(card) {
  const st = STYLES[card.style] || STYLES.navy;
  const M = 96, W = 1080 - 2 * M;
  // Largest title size (84 → 52px) that fits in five lines.
  let size = 84, lines;
  for (; size >= 52; size -= 4) { lines = wrap(card.title, size, 800, W); if (lines.length <= 5) break; }
  const lh = size * 1.12;
  const subSize = 36;
  const subLines = card.sub ? wrap(card.sub, subSize, 600, W).slice(0, 2) : [];
  const blockH = lines.length * lh + (subLines.length ? 28 + subLines.length * subSize * 1.3 : 0);
  let y = Math.max(300, (1080 - blockH) / 2 + size * 0.8);
  let paths = '';
  for (const l of lines) { paths += `<path fill="${st.ink}" d="${line(l, M, y, size, 800, -0.02).d}"/>`; y += lh; }
  y += 28 - lh + subSize * 1.3;
  for (const l of subLines) { paths += `<path fill="${st.sub}" d="${line(l, M, y, subSize, 600).d}"/>`; y += subSize * 1.3; }
  const brand = line('adastra', M + 84, M + 50, 44, 700, -0.02);
  const site = 'techadastra.com';
  const siteW = measure(site, 28, 600);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">
${st.bg}
${mark(M, M, 64, st.mark)}
<path fill="${st.ink}" d="${brand.d}"/>
${paths}
<path fill="${st.muted}" d="${line(site, 1080 - M - siteW, 1080 - M + 10, 28, 600).d}"/>
</svg>`;
}

export async function renderCard(card) {
  return sharp(Buffer.from(cardSvg(card))).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
}

/** Writes the card to MEDIA_DIR and returns its file name (content-hashed, so edits get a new URL). */
export async function saveCard(postId, card) {
  const jpg = await renderCard(card);
  const name = `${postId}-${crypto.createHash('sha1').update(jpg).digest('hex').slice(0, 10)}.jpg`;
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEDIA_DIR, name), jpg);
  return name;
}
