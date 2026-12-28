// The PNG icons a phone puts on its home screen, made from the site's own art:
//   /apple-touch-icon.png (180)  iOS; opaque, because iOS shows transparent
//                                pixels as black
//   /icon-192.png, /icon-512.png Android and desktop installs (manifest.json)
//
// Sources, best first: a finished file of that name in site/, a square master
// site/icon.png, the largest frame of site/favicon.ico, a (nearly) square
// site/assets/img/logo.png. Nothing is ever upscaled: a size no source can
// fill is left out, and neither the manifest nor the page names it.

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { decodeIcoBmp, readIcoFrames } from './ico.mjs';

export const APPLE_ICON = { file: 'apple-touch-icon.png', size: 180, opaque: true };
export const MANIFEST_ICONS = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
];

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };
// Room around art with a transparent ground, so the rounded mask of the home
// screen does not touch it.
const APPLE_ART_SHARE = 0.84;

async function fromFile(file, label) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const { width, height } = await sharp(file).metadata();
    const [short, long] = [Math.min(width, height), Math.max(width, height)];
    // A wordmark in a square is an unreadable stripe.
    if (!short || short / long < 0.9) return null;
    return { label, size: long, open: () => sharp(file) };
  } catch {
    return null;
  }
}

function fromFavicon(file) {
  if (!file || !fs.existsSync(file)) return null;
  const frames = readIcoFrames(fs.readFileSync(file))
    .filter((f) => f.width === f.height)
    .sort((a, b) => b.width - a.width);
  for (const frame of frames) {
    if (frame.format === 'png') {
      return { label: `favicon.ico (${frame.width}px)`, size: frame.width, open: () => sharp(frame.data) };
    }
    const bmp = decodeIcoBmp(frame.data);
    if (bmp) {
      const raw = { width: bmp.width, height: bmp.height, channels: 4 };
      return { label: `favicon.ico (${bmp.width}px)`, size: bmp.width, open: () => sharp(Buffer.from(bmp.rgba), { raw }) };
    }
  }
  return null;
}

/** Mean brightness (0-255) of the visible pixels, and whether any are see-through. */
async function look(image) {
  const { data } = await image.clone().resize(48, 48, { fit: 'contain', background: TRANSPARENT })
    .ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  let sum = 0; let weight = 0; let clear = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * a;
    weight += a;
    if (a < 0.5) clear += 1;
  }
  return { brightness: weight ? sum / weight : 0, seeThrough: clear > 0 };
}

async function render(source, { size, opaque }, background) {
  const art = source.open();
  if (!opaque) {
    return art.resize(size, size, { fit: 'contain', background: TRANSPARENT }).png().toBuffer();
  }
  const { brightness, seeThrough } = await look(art);
  // White art on the default white ground would be an empty tile.
  const ground = background || (brightness > 200 ? '#111111' : '#ffffff');
  const inner = seeThrough ? Math.round(size * APPLE_ART_SHARE) : size;
  const placed = await art.resize(inner, inner, { fit: 'contain', background: TRANSPARENT }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: ground } })
    .composite([{ input: placed, gravity: 'centre' }]).removeAlpha().png().toBuffer();
}

/**
 * Write the icons into `publicDir`. An icon that cannot be made is removed
 * there, so a copy of an earlier run is never announced.
 *
 * @param {object} o
 * @param {string} o.siteDir
 * @param {string} o.publicDir
 * @param {string|null} [o.logo]     the site's logo file
 * @param {string} [o.background]    ground of the opaque icon (manifest.backgroundColor)
 * @param {boolean} [o.manifestIcons=true]  false: the site lists its own icons in
 *   `manifest.icons` and keeps their files itself
 * @param {(size: number) => Buffer} [o.drawn]  makes an icon for a site without art
 * @returns {Promise<{ written: {file: string, from: string}[], missing: string[] }>}
 */
export async function writeSiteIcons({ siteDir, publicDir, logo, background, manifestIcons = true, drawn }) {
  const sources = [
    await fromFile(path.join(siteDir, 'icon.png'), 'icon.png'),
    fromFavicon(path.join(siteDir, 'favicon.ico')),
    await fromFile(logo, 'the logo'),
  ].filter(Boolean);

  const written = [];
  const missing = [];
  for (const icon of [APPLE_ICON, ...(manifestIcons ? MANIFEST_ICONS : [])]) {
    const target = path.join(publicDir, icon.file);
    const finished = path.join(siteDir, icon.file);
    if (fs.existsSync(finished)) {
      fs.copyFileSync(finished, target);
      written.push({ file: icon.file, from: `site/${icon.file}` });
      continue;
    }
    const source = drawn
      ? { label: 'the letter icon', open: () => sharp(drawn(icon.size)) }
      : sources.find((s) => s.size >= icon.size);
    try {
      if (source) {
        fs.writeFileSync(target, await render(source, icon, background));
        written.push({ file: icon.file, from: source.label });
        continue;
      }
    } catch (err) {
      console.warn(`⚠️  Could not make ${icon.file} from ${source.label}: ${err.message}`);
    }
    fs.rmSync(target, { force: true });
    missing.push(icon.file);
  }
  return { written, missing };
}
