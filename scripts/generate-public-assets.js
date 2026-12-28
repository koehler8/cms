// scripts/generate-public-assets.js (run at build time)
// Syncs favicon.ico, the PNG icons, logo.png, og-image.jpg and the pages' share
// pictures (assets/img/share/) for the site.
//
// Reads from CMS_SITE_DIR env var (e.g. /path/to/my-site/site/).
// Assets are read from {CMS_SITE_DIR}/assets/, config from
// {CMS_SITE_DIR}/content/{baseLocale}/site.json, output is written to
// {dirname(CMS_SITE_DIR)}/public/.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractIcoFrame } from './lib/ico.mjs';
import { writeSiteIcons } from './lib/site-icons.mjs';
import { inflateFlatConfig } from '../src/utils/inflateFlatConfig.js';

// dotenv is optional — without it, config comes from the process environment.
try {
  await import('dotenv/config');
} catch {
  /* optional dependency not installed */
}

// canvas (native) and png-to-ico are optionalDependencies: npm skips them
// when their platform build fails, so a consumer that never runs this
// command still installs cleanly. This command DOES need them — fail loudly
// with the fix instead of a bare module-not-found stack.
let createCanvas;
let loadImage;
let registerFont;
let pngToIco;
try {
  ({ createCanvas, loadImage, registerFont } = await import('canvas'));
  ({ default: pngToIco } = await import('png-to-ico'));
} catch (err) {
  console.error('❌ cms-generate-public-assets requires the optional dependencies `canvas` and `png-to-ico`.');
  console.error('   They were skipped (or failed to build) during install — canvas is a native module');
  console.error('   and needs system libraries (cairo, pango) on platforms without prebuilds.');
  console.error('   Install them explicitly:  npm install canvas png-to-ico');
  console.error(`   Underlying error: ${err.message}`);
  process.exit(1);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---- Layout resolution ----

const CMS_SITE_DIR = process.env.CMS_SITE_DIR
  ? path.resolve(process.env.CMS_SITE_DIR)
  : null;

if (!CMS_SITE_DIR || !fs.existsSync(CMS_SITE_DIR)) {
  console.error('❌ CMS_SITE_DIR environment variable is required and must point to an existing directory.');
  console.error('   Example: CMS_SITE_DIR=./site npx cms-generate-public-assets');
  process.exit(1);
}

const PUBLIC_DIR = path.join(path.dirname(CMS_SITE_DIR), 'public');

// Must match the primary icon in src/utils/webAppManifest.js.
const MANIFEST_ICON_SIZE = 256;
const MANIFEST_ICON_FILE = `favicon-${MANIFEST_ICON_SIZE}.png`;

function resolveSiteAssetFile(relativePaths = []) {
  for (const rel of relativePaths) {
    if (!rel) continue;
    const candidate = path.join(CMS_SITE_DIR, rel);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveSiteAssetsDir() {
  const assetsDir = path.join(CMS_SITE_DIR, 'assets');
  return fs.existsSync(assetsDir) ? assetsDir : null;
}

function resolveSiteImageDir() {
  const assetsDir = resolveSiteAssetsDir();
  if (!assetsDir) return null;
  const imgDir = path.join(assetsDir, 'img');
  return fs.existsSync(imgDir) ? imgDir : null;
}

function resolveFirstExistingFile(paths = []) {
  for (const candidate of paths) {
    if (!candidate) continue;
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function hexToRgb(h) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h);
  return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) } : { r: 0, g: 0, b: 0 };
}

function rgbToHex({ r, g, b }) {
  const toHex = (v) => v.toString(16).padStart(2, '0');
  return `#${toHex(Math.max(0, Math.min(255, r)))}${toHex(Math.max(0, Math.min(255, g)))}${toHex(Math.max(0, Math.min(255, b)))}`;
}

function adjustLum(hex, amt) {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHex({ r: r + amt, g: g + amt, b: b + amt });
}

function luminance({ r, g, b }) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const FALLBACK_COLOR_PAIRS = [
  ['#ffffff', '#000000'],
  ['#000000', '#ffffff'],
  ['#ff0000', '#ffffff'],
  ['#0000ff', '#ffffff'],
  ['#008000', '#ffffff'],
  ['#ffff00', '#000000'],
  ['#ff00ff', '#000000'],
  ['#00ffff', '#000000'],
  ['#1e90ff', '#ffffff'],
  ['#ff8c00', '#000000'],
  ['#4b0082', '#ffffff'],
  ['#32cd32', '#000000'],
  ['#8b0000', '#ffffff'],
  ['#ffd700', '#000000'],
  ['#ff69b4', '#000000'],
  ['#2f4f4f', '#ffffff']
];

// Deterministic per-site pick: the same title always yields the same pair,
// so generated assets keep their colors across deploys (public/ is rebuilt
// on every build).
function getStableColorPair(seed) {
  const s = String(seed || '');
  let hash = 5381;
  for (let i = 0; i < s.length; i++) {
    hash = ((hash * 33) ^ s.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_COLOR_PAIRS[hash % FALLBACK_COLOR_PAIRS.length];
}

// Try to register a professional-looking font if available
function tryRegisterFonts() {
  const candidates = [
    path.join(process.cwd(), 'public', 'fonts', 'Inter-Bold.ttf'),
    path.join(process.cwd(), 'public', 'fonts', 'Nunito-Black.ttf'),
    path.join(process.cwd(), 'assets', 'fonts', 'Inter-Bold.ttf'),
    path.join(__dirname, 'fonts', 'Inter-Bold.ttf'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        registerFont(p, { family: 'BrandBold' });
        console.log(`ℹ️  Using custom font: ${p}`);
        return 'BrandBold';
      } catch (e) {
        // continue trying others
      }
    }
  }
  return 'Sans';
}
const FONT_FAMILY = tryRegisterFonts();

function renderLetterPng(letter, size, { bg = '#ffffff', fg = '#000000' } = {}) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');

  // 3D coin background (radial gradient + rim + inner shadow + highlight)
  const cx = size / 2;
  const cy = size / 2;
  const rimOuter = Math.max(1, Math.floor(size * 0.06));
  const rimInner = Math.max(1, Math.floor(size * 0.02));
  const margin   = Math.ceil(size * 0.01);
  const r  = size / 2 - rimOuter / 2 - margin;

  const grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.05, cx, cy, r);
  grad.addColorStop(0, adjustLum(bg, +40));
  grad.addColorStop(0.55, bg);
  grad.addColorStop(1, adjustLum(bg, -40));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();

  ctx.lineWidth = rimOuter;
  ctx.strokeStyle = adjustLum(bg, -60);
  ctx.stroke();
  ctx.lineWidth = rimInner;
  ctx.strokeStyle = adjustLum(bg, +60);
  ctx.stroke();

  const inner = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r);
  inner.addColorStop(0, 'rgba(0,0,0,0)');
  inner.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = inner;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();

  const hlr = r * 0.75;
  const hlGrad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.40, r * 0.05, cx - r * 0.35, cy - r * 0.40, hlr);
  hlGrad.addColorStop(0, 'rgba(255,255,255,0.55)');
  hlGrad.addColorStop(0.35, 'rgba(255,255,255,0.20)');
  hlGrad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = hlGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  const pad = Math.max(2, Math.floor(size * 0.14));
  const target = 2 * (r - pad);

  let fontSize = Math.floor(size * 0.9);
  ctx.font = `bold ${fontSize}px ${FONT_FAMILY}`;
  let m = ctx.measureText(letter);
  let height = (m.actualBoundingBoxAscent || fontSize * 0.8) + (m.actualBoundingBoxDescent || fontSize * 0.2);
  let width  = Math.max(1, m.width);
  let scale  = Math.min(target / height, target / width);
  fontSize = Math.floor(fontSize * scale * 0.96);
  ctx.font = `bold ${fontSize}px ${FONT_FAMILY}`;

  m = ctx.measureText(letter);
  const ascent = m.actualBoundingBoxAscent || fontSize * 0.8;
  const descent = m.actualBoundingBoxDescent || fontSize * 0.2;
  let y = cy + (ascent - (ascent + descent) / 2);
  y += size * 0.06;

  ctx.shadowColor = 'rgba(0,0,0,0.22)';
  ctx.shadowBlur = Math.max(1, Math.floor(size * 0.05));
  ctx.shadowOffsetY = Math.floor(size * 0.015);

  const fgRgb = hexToRgb(fg);
  const strokeIsDark = luminance(fgRgb) > 128;
  ctx.lineWidth = Math.max(1, Math.floor(size * 0.045));
  ctx.lineJoin = 'round';
  ctx.strokeStyle = strokeIsDark ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.65)';

  ctx.strokeText(letter, cx, y);
  ctx.fillStyle = fg;
  ctx.fillText(letter, cx, y);

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  return canvas.toBuffer('image/png');
}

function renderOgImageBuffer(text, { width = 1200, height = 630, bg = '#000000', fg = '#ffffff' } = {}) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  const background = ctx.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, adjustLum(bg, +20));
  background.addColorStop(0.5, bg);
  background.addColorStop(1, adjustLum(bg, -40));
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const highlight = ctx.createLinearGradient(0, 0, 0, height);
  highlight.addColorStop(0, 'rgba(255,255,255,0.12)');
  highlight.addColorStop(0.4, 'rgba(255,255,255,0.05)');
  highlight.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = highlight;
  ctx.fillRect(0, 0, width, height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const maxWidth = width * 0.8;
  let fontSize = Math.floor(height * 0.22);

  const safeText = (text && text.toString().trim()) || '';
  const displayText = safeText || 'Coming Soon';

  const setFont = (size) => {
    ctx.font = `bold ${size}px ${FONT_FAMILY}`;
  };

  setFont(fontSize);
  let metrics = ctx.measureText(displayText);
  while (metrics.width > maxWidth && fontSize > 32) {
    fontSize -= 2;
    setFont(fontSize);
    metrics = ctx.measureText(displayText);
  }

  const textX = width / 2;
  const textY = height / 2;

  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = Math.max(4, Math.floor(height * 0.04));
  ctx.shadowOffsetY = Math.floor(height * 0.015);

  const fgRgb = hexToRgb(fg);
  const strokeIsDark = luminance(fgRgb) > 150;
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(4, Math.floor(height * 0.02));
  ctx.strokeStyle = strokeIsDark ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.6)';
  ctx.strokeText(displayText, textX, textY);
  ctx.fillStyle = fg;
  ctx.fillText(displayText, textX, textY);

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  return canvas.toBuffer('image/jpeg', { quality: 0.9 });
}

function loadSite() {
  const contentDir = path.join(CMS_SITE_DIR, 'content');
  const contentConfigPath = path.join(contentDir, 'content.config.json');
  let baseLocale = 'en';
  try {
    if (fs.existsSync(contentConfigPath)) {
      const cc = JSON.parse(fs.readFileSync(contentConfigPath, 'utf-8'));
      baseLocale = cc.baseLocale || 'en';
    }
  } catch { /* use default */ }

  const configPath = path.join(contentDir, baseLocale, 'site.json');
  if (!fs.existsSync(configPath)) return {};
  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = inflateFlatConfig(JSON.parse(raw));
    // Flat format: key is "title"; older files nest everything under "site".
    if (parsed && typeof parsed === 'object') {
      return parsed.title || !parsed.site ? parsed : { ...parsed, ...parsed.site };
    }
  } catch (err) {
    console.warn(`⚠️  Could not read site config: ${configPath}`, err);
  }
  return {};
}

// A page names its share picture as `meta.image: "img/share/<page>.jpg"`.
// Bundled assets get a hashed address, and one that changes is no address for
// a card someone else's app loads later, so these are published under the name
// the page gives them.
function publishSharePictures(publicDir) {
  const source = path.join(CMS_SITE_DIR, 'assets', 'img', 'share');
  if (!fs.existsSync(source)) return;
  const target = path.join(publicDir, 'img', 'share');
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, {
    recursive: true,
    filter: (file) => fs.statSync(file).isDirectory() || /\.(jpe?g|png|webp)$/i.test(file),
  });
  console.log(`📸 Copied the share pictures from ${source} to ${target}`);
}

// The Web App Manifest names /favicon-256.png as its primary icon
// (src/utils/webAppManifest.js). When the site ships its own favicon, build
// that file from the site's own art: a square master site/icon.png first, then
// the favicon's 256px frame (the designed icon, no resampling), else a square logo scaled to fit. A
// wordmark is never squashed into a square and a small favicon is never
// upscaled. With neither, any stale copy is removed — the plugin lists only
// icons that exist in public/, so the manifest falls back to favicon.ico.
async function writeManifestIconFromSiteArt({ icoBuffer, logoSource, iconPath }) {
  const master = resolveSiteAssetFile(['icon.png']);
  const frame = extractIcoFrame(icoBuffer, MANIFEST_ICON_SIZE);
  if (!master && frame?.format === 'png') {
    fs.writeFileSync(iconPath, frame.data);
    console.log(`✅ Wrote ${iconPath} from the favicon's ${MANIFEST_ICON_SIZE}px frame`);
    return;
  }
  if (!master && frame?.format === 'rgba') {
    const canvas = createCanvas(frame.width, frame.height);
    const ctx = canvas.getContext('2d');
    const imageData = ctx.createImageData(frame.width, frame.height);
    imageData.data.set(frame.rgba);
    ctx.putImageData(imageData, 0, 0);
    fs.writeFileSync(iconPath, canvas.toBuffer('image/png'));
    console.log(`✅ Wrote ${iconPath} from the favicon's ${MANIFEST_ICON_SIZE}px frame`);
    return;
  }

  const art = master || logoSource;
  if (art) {
    try {
      const logo = await loadImage(art);
      if (logo.width === logo.height) {
        const canvas = createCanvas(MANIFEST_ICON_SIZE, MANIFEST_ICON_SIZE);
        const ctx = canvas.getContext('2d');
        ctx.quality = 'best';
        ctx.drawImage(logo, 0, 0, MANIFEST_ICON_SIZE, MANIFEST_ICON_SIZE);
        fs.writeFileSync(iconPath, canvas.toBuffer('image/png'));
        console.log(`✅ Wrote ${iconPath} from the ${logo.width}px square ${master ? 'icon.png' : 'logo'}`);
        return;
      }
      console.log(`   ${path.basename(art)} is ${logo.width}x${logo.height}, not square — not used as the manifest icon`);
    } catch (err) {
      console.warn(`⚠️  Could not read ${art} for the manifest icon`, err);
    }
  }

  fs.rmSync(iconPath, { force: true });
  console.warn(
    `⚠️  No ${MANIFEST_ICON_SIZE}px manifest icon: favicon.ico has no ${MANIFEST_ICON_SIZE}px frame and there is no square logo.`
    + ` manifest.json will list favicon.ico only. Add a ${MANIFEST_ICON_SIZE}px frame to site/favicon.ico`
    + ', a square site/icon.png or a square site/assets/img/logo.png to give installs a sharp icon.',
  );
}

async function generateFavicon() {
  const site = loadSite();
  const siteTitle = (typeof site.title === 'string' && site.title.trim()) || 'X';
  const letter = siteTitle.charAt(0).toUpperCase();

  const publicDir = PUBLIC_DIR;
  fs.mkdirSync(publicDir, { recursive: true });
  const icoPath = path.join(publicDir, 'favicon.ico');

  console.log(`📁 Reading site from ${CMS_SITE_DIR}`);
  console.log(`   Writing to ${publicDir}`);

  const assetSearchDir = resolveSiteImageDir();
  if (!assetSearchDir) {
    const assetsDir = resolveSiteAssetsDir();
    const expectedImageDir = assetsDir ? path.join(assetsDir, 'img') : path.join(CMS_SITE_DIR, 'assets', 'img');
    console.warn(`⚠️  Expected asset folder not found at ${expectedImageDir}; will fall back to generated assets.`);
  }

  const logoSource = assetSearchDir
    ? resolveFirstExistingFile([
        path.join(assetSearchDir, 'logo.png'),
        path.join(assetSearchDir, 'logo.jpg'),
        path.join(assetSearchDir, 'logo.jpeg'),
      ])
    : null;
  const logoDest = path.join(publicDir, 'logo.png');
  if (logoSource) {
    try {
      fs.copyFileSync(logoSource, logoDest);
      console.log(`🔁 Copied brand logo from ${logoSource} to ${logoDest}`);
    } catch (err) {
      console.warn(`⚠️  Failed to copy brand logo from ${logoSource}`, err);
    }
  }

  publishSharePictures(publicDir);

  const ogSource = resolveSiteAssetFile(['og-image.jpg', 'og-image.jpeg']);
  const ogDest = path.join(publicDir, 'og-image.jpg');
  let shouldGenerateOg = false;
  if (ogSource) {
    try {
      fs.copyFileSync(ogSource, ogDest);
      console.log(`📸 Copied OpenGraph image from ${ogSource} to ${ogDest}`);
    } catch (err) {
      console.warn(`⚠️  Failed to copy OpenGraph image from ${ogSource}`, err);
      shouldGenerateOg = true;
    }
  } else {
    shouldGenerateOg = true;
  }

  let bg = process.env.FAVICON_BG;
  let fg = process.env.FAVICON_FG;

  if (!bg || !fg) {
    [bg, fg] = getStableColorPair(siteTitle);
  }

  // The fallback og-image must generate before the provided-favicon early
  // return: socialMeta emits og:image → /og-image.jpg on every page, so a
  // site that ships its own favicon.ico but no og-image still needs one.
  if (shouldGenerateOg) {
    try {
      const ogBuffer = renderOgImageBuffer(siteTitle, { width: 1200, height: 630, bg, fg });
      fs.writeFileSync(ogDest, ogBuffer);
      console.log(`🖼️  Generated fallback OpenGraph image at ${ogDest}`);
    } catch (err) {
      console.error(`❌ Failed to generate fallback OpenGraph image`, err);
    }
  }

  const iconPath = path.join(publicDir, MANIFEST_ICON_FILE);

  const providedFavicon = resolveSiteAssetFile(['favicon.ico']);
  const icons = await writeSiteIcons({
    siteDir: CMS_SITE_DIR,
    publicDir,
    logo: logoSource,
    background: typeof site.manifest?.backgroundColor === 'string' ? site.manifest.backgroundColor.trim() : '',
    manifestIcons: !(Array.isArray(site.manifest?.icons) && site.manifest.icons.length),
    // Without a favicon the tab shows the letter; the home screen shows the same.
    drawn: providedFavicon || resolveSiteAssetFile(['icon.png']) ? undefined : (size) => renderLetterPng(letter, size, { bg, fg }),
  });
  for (const { file, from } of icons.written) console.log(`✅ Wrote ${path.join(publicDir, file)} from ${from}`);
  if (icons.missing.length) {
    console.warn(
      `⚠️  Not made, because no icon of the site is large enough: ${icons.missing.join(', ')}.`
      + ' Add a square site/icon.png of 512px or more.',
    );
  }

  if (providedFavicon) {
    fs.copyFileSync(providedFavicon, icoPath);
    console.log(`✅ Found existing favicon; copied from ${providedFavicon}`);
    await writeManifestIconFromSiteArt({ icoBuffer: fs.readFileSync(providedFavicon), logoSource, iconPath });
    return;
  }

  console.log(`Generating favicon.ico using letter "${letter}" from site "${siteTitle}"`);

  const sizes = [MANIFEST_ICON_SIZE, 128, 64, 48, 32, 16];
  const pngBuffers = sizes.map((s) => renderLetterPng(letter, s, { bg, fg }));

  // The 256px glyph doubles as the manifest's primary icon, so it stays.
  fs.writeFileSync(iconPath, pngBuffers[0]);

  const ico = await pngToIco(pngBuffers);
  fs.writeFileSync(icoPath, ico);

  console.log(`✅ Created favicon.ico using letter "${letter}" from site "${siteTitle}"`);
  console.log(`   Colors bg=${bg} fg=${fg}`);
  console.log(`   Wrote: ${icoPath}`);
  console.log(`   Wrote: ${iconPath}`);
}

generateFavicon().catch((err) => {
  console.error('❌ Failed to generate favicon.ico');
  console.error(err);
  process.exit(1);
});
