// Google Fonts without the chain.
//
// A theme that starts with `@import url('https://fonts.googleapis.com/…')`
// makes the browser fetch the theme, then Google's stylesheet, and only then
// learn which font files it wants; the page stays blank until the first two are
// there. A production build puts the answer of that request, a list of
// @font-face rules, in the place of the @import. The font files still come from
// Google. When the answer cannot be had, the @import stays and the site works as
// before, only later: that sheet goes on holding the first paint back.
//
// Answers are kept in node_modules/.cache, so shards of one build agree and a
// build without network can use the last one.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const IMPORT = /@import\s+(?:url\(\s*)?(?:"(https:\/\/fonts\.googleapis\.com\/[^"]+)"|'(https:\/\/fonts\.googleapis\.com\/[^']+)'|(https:\/\/fonts\.googleapis\.com\/[^\s)"']+))\s*\)?\s*;/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;

// Google answers by browser. Any current one gets woff2 with unicode ranges,
// which every browser that runs a Vite build of today can read.
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

const looksRight = (css) => typeof css === 'string'
  && css.includes('@font-face') && css.includes('https://fonts.gstatic.com/') && !/@import/i.test(css);

export function createGoogleFontsFetcher({ cacheDir, fetchImpl = globalThis.fetch, now = Date.now, warn = () => {} } = {}) {
  const asked = new Map();

  async function ask(url) {
    const file = cacheDir && path.join(cacheDir, `${createHash('sha256').update(url).digest('hex').slice(0, 16)}.css`);
    let kept = null;
    try {
      const css = fs.readFileSync(file, 'utf8');
      if (looksRight(css)) kept = { css, age: now() - fs.statSync(file).mtimeMs };
    } catch { /* not asked yet */ }
    if (kept && kept.age < FRESH_MS) return kept.css;

    let problem;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetchImpl(url, {
          headers: { 'user-agent': USER_AGENT },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const css = (await response.text()).replace(COMMENT, '').trim();
        if (!looksRight(css)) throw new Error('unexpected answer');
        if (file) {
          try {
            fs.mkdirSync(cacheDir, { recursive: true });
            const partial = `${file}.${process.pid}`;
            fs.writeFileSync(partial, css);
            fs.renameSync(partial, file);
          } catch { /* the cache is a convenience */ }
        }
        return css;
      } catch (error) {
        problem = error;
      }
    }
    if (kept) return kept.css;
    warn(`Google Fonts could not be read at build time (${problem?.message}); the theme keeps its @import and its first paint waits for it: ${url}`);
    return null;
  }

  return (url) => {
    if (!asked.has(url)) asked.set(url, ask(url));
    return asked.get(url);
  };
}

/**
 * Replace the Google Fonts @imports of a stylesheet's source with the rules
 * behind them. Returns null when there is nothing to change.
 */
export async function inlineGoogleFonts(source, fetchCss) {
  if (!source.includes('fonts.googleapis.com')) return null;
  // The same characters with the comments blanked, so an @import that is
  // commented out is not found.
  const bare = source.replace(COMMENT, (comment) => ' '.repeat(comment.length));
  const found = [...bare.matchAll(IMPORT)];
  if (!found.length) return null;
  const answers = await Promise.all(found.map((m) => fetchCss((m[1] || m[2] || m[3]).replace(/&amp;/g, '&'))));
  // All or nothing: a rule may not stand before an @import that stays.
  if (answers.some((css) => !css)) return null;
  // Any other @import has to stay in front of the rules as well.
  let out = source;
  for (const m of [...found].reverse()) out = out.slice(0, m.index) + out.slice(m.index + m[0].length);
  const rest = out.replace(COMMENT, (comment) => ' '.repeat(comment.length));
  let at = 0;
  for (const m of rest.matchAll(/@(?:import|charset|layer)\s+(?:"[^"]*"|'[^']*'|url\([^)]*\)|[^;{"'])*;/g)) at = m.index + m[0].length;
  return `${out.slice(0, at)}\n${answers.join('\n')}\n${out.slice(at)}`;
}
