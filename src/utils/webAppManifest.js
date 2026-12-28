/**
 * Build a Web App Manifest (manifest.json) from the inflated site config.
 *
 * Returns the manifest object — the plugin JSON-stringifies and writes it
 * to `siteRoot/public/manifest.json`. Browsers consume the file when the
 * page emits `<link rel="manifest" href="/manifest.json">`.
 *
 * Authoring conventions in `site.json`:
 *
 *   "manifest.name": "...",          // overrides site.name / site.title
 *   "manifest.shortName": "...",     // overrides the whole words of it that fit
 *   "manifest.themeColor": "#...",   // mobile chrome / splash bar color
 *   "manifest.backgroundColor": "#...",  // splash background
 *   "manifest.startUrl": "/",        // landing path on launch
 *   "manifest.display": "standalone",// browser, standalone, fullscreen, minimal-ui
 *   "manifest.icons[0].src": "...",  // override default icon set
 *   "manifest.icons[0].sizes": "256x256",
 *   "manifest.icons[0].type": "image/png"
 *
 * Defaults are derived from existing site config and the icons that
 * cms-generate-public-assets writes (PNG icons + favicon.ico). Pass
 * `iconExists` to drop default icons whose file isn't there: the script
 * can't always produce a PNG at every size (it never upscales a small
 * favicon or logo), and a listed icon that 404s is worse
 * than an unlisted one. Author-supplied `manifest.icons` are never filtered.
 */

import { siteName } from './siteName.js';

const DEFAULT_DISPLAY = 'standalone';
const DEFAULT_BG = '#ffffff';
const DEFAULT_THEME = '#ffffff';
const DEFAULT_START = '/';

function trim(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const t = value.trim();
  return t || fallback;
}

// Launchers show about this many characters under an icon.
const SHORT_NAME_MAX = 12;

/**
 * The part of a name that fits under an icon, never cut inside a word. A
 * tagline after a separator goes first ("Acme | Fine tools" → "Acme"), then
 * whole words from the end, and with them a linking word left hanging
 * ("Real Estate of Mind" → "Real Estate"). A first word that is longer than
 * the limit stays whole: the launcher shortens it itself, with an ellipsis.
 */
export function shortenName(name) {
  const full = trim(name);
  if (full.length <= SHORT_NAME_MAX) return full;
  const head = full.split(/\s+[|–—·•-]\s+|:\s+/)[0].trim() || full;
  if (head.length <= SHORT_NAME_MAX) return head;
  const words = head.split(/\s+/);
  const kept = [words.shift()];
  while (words.length && [...kept, words[0]].join(' ').length <= SHORT_NAME_MAX) kept.push(words.shift());
  while (kept.length > 1 && /^(a|an|and|at|by|for|from|in|of|on|or|the|to|with|&|\+)$/i.test(kept[kept.length - 1])) kept.pop();
  return kept.join(' ').replace(/[,;]+$/, '');
}

function defaultIcons() {
  // Mirrors what cms-generate-public-assets writes into public/.
  // Browsers pick the best size; Android asks for 192 and 512, and the
  // .ico is the legacy fallback for older ones.
  return [
    // purpose 'any' only: the default icon isn't padded for the maskable
    // safe zone, and claiming 'maskable' gets it cropped (Lighthouse flags
    // the combined 'any maskable' for exactly this).
    { src: '/favicon-256.png', sizes: '256x256', type: 'image/png', purpose: 'any' },
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/favicon.ico', sizes: '64x64 32x32 16x16', type: 'image/x-icon' },
  ];
}

export function buildWebAppManifest(siteConfig, { iconExists } = {}) {
  const site = (siteConfig && siteConfig.site) || {};
  const m = (site.manifest && typeof site.manifest === 'object') ? site.manifest : {};

  const name = trim(m.name, siteName(site)) || 'Site';
  const shortName = trim(m.shortName, shortenName(name));

  const description = trim(m.description, trim(site.description));

  const themeColor = trim(m.themeColor, DEFAULT_THEME);
  const backgroundColor = trim(m.backgroundColor, DEFAULT_BG);
  const startUrl = trim(m.startUrl, DEFAULT_START);
  const display = trim(m.display, DEFAULT_DISPLAY);
  const lang = trim(m.lang);

  const customIcons = Array.isArray(m.icons)
    ? m.icons
        .filter((icon) => icon && typeof icon === 'object' && typeof icon.src === 'string')
        .map((icon) => ({ ...icon }))
    : null;
  const icons = customIcons && customIcons.length
    ? customIcons
    : defaultIcons().filter((icon) => typeof iconExists !== 'function' || iconExists(icon.src));

  const manifest = {
    name,
    short_name: shortName,
    start_url: startUrl,
    display,
    theme_color: themeColor,
    background_color: backgroundColor,
    icons,
  };

  if (description) manifest.description = description;
  if (lang) manifest.lang = lang;

  return manifest;
}
