// cms-indexnow: tell the search engines behind IndexNow (Bing, Yandex, Seznam
// and others) which pages a build adds or changes. Runs after the build:
//
//   "build:ssg": "vite-ssg build && cms-indexnow"
//
// Switched on by `"indexNow.key"` in site.json; without it the command does
// nothing. It writes <dist>/<key>.txt, which proves that the notice comes from
// the site's owner, on every build: engines read it on their own schedule, so
// a later deploy without changes has to keep serving it. Then it sends the
// addresses lib/indexnow.mjs picks, from a production build only.
//
// Only addresses in the site's own sitemap are ever sent, which leaves out
// every draft and the not-found page. Whatever goes wrong is a warning and
// exit code 0: a notice is a courtesy, a deployment is not.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateFlatConfig } from '../src/utils/inflateFlatConfig.js';
import { buildCanonicalUrl } from '../src/utils/canonicalUrl.js';
import {
  DEFAULT_ENDPOINT,
  MAX_URLS_PER_NOTICE,
  normalizeKey,
  parseSitemap,
  selectUrls,
  whyNotProduction,
} from './lib/indexnow.mjs';

const TAG = '[cms-indexnow]';
const TIMEOUT_MS = 15000;

function parseArgs(argv) {
  const opts = { siteDir: './site', dist: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--site-dir') opts.siteDir = argv[++i] || opts.siteDir;
    else if (argv[i] === '--dist') opts.dist = argv[++i] || '';
    else if (argv[i] === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

function readSite(siteDir) {
  const contentDir = path.join(siteDir, 'content');
  const configFile = path.join(contentDir, 'content.config.json');
  const baseLocale = (fs.existsSync(configFile)
    && JSON.parse(fs.readFileSync(configFile, 'utf-8')).baseLocale) || 'en';
  const site = inflateFlatConfig(JSON.parse(fs.readFileSync(path.join(contentDir, baseLocale, 'site.json'), 'utf-8')));
  return { site, baseLocale };
}

async function readLiveSitemap(baseUrl, host, fetchFn) {
  try {
    const res = await fetchFn(`${baseUrl}/sitemap.xml`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { previous: null, why: `the live sitemap answered ${res.status}` };
    const previous = parseSitemap(await res.text(), host);
    // A host may answer a missing file with a page of its own.
    return previous.size ? { previous } : { previous: null, why: 'the live sitemap names no page' };
  } catch (err) {
    return { previous: null, why: `the live sitemap could not be read (${err?.message || err})` };
  }
}

/** @returns {Promise<{ status: string, urls: string[] }>} what was done, for tests */
export async function run({
  argv = [], cwd = process.cwd(), env = process.env, fetchFn = fetch, now = new Date(), log = console,
} = {}) {
  const opts = parseArgs(argv);
  const siteDir = path.resolve(cwd, opts.siteDir);
  const distDir = opts.dist ? path.resolve(cwd, opts.dist) : path.join(path.dirname(siteDir), 'dist');
  const { site, baseLocale } = readSite(siteDir);

  if (!site?.indexNow?.key) {
    log.log(`${TAG} off (no "indexNow.key" in site.json).`);
    return { status: 'off', urls: [] };
  }
  const key = normalizeKey(site.indexNow.key);
  if (!key) {
    log.warn(`${TAG} "indexNow.key" has to be 8 to 128 letters, digits or dashes. Nothing sent.`);
    return { status: 'bad-key', urls: [] };
  }
  if (site.draft === true) {
    log.log(`${TAG} the whole site is a draft. Nothing sent.`);
    return { status: 'draft', urls: [] };
  }
  if (!fs.existsSync(distDir)) {
    log.warn(`${TAG} ${distDir} does not exist. This runs after the build. Nothing sent.`);
    return { status: 'no-build', urls: [] };
  }
  fs.writeFileSync(path.join(distDir, `${key}.txt`), key);

  const sitemapFile = path.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(sitemapFile)) {
    log.warn(`${TAG} the build has no sitemap.xml. Nothing sent.`);
    return { status: 'no-sitemap', urls: [] };
  }

  const baseUrl = String(site.url || '').trim().replace(/\/+$/, '');
  const branch = typeof site.indexNow.branch === 'string' && site.indexNow.branch.trim() ? site.indexNow.branch.trim() : 'main';
  const blocked = opts.dryRun ? 'dry run' : whyNotProduction({ env, baseUrl, branch });
  if (blocked && !opts.dryRun) {
    log.log(`${TAG} nothing sent: ${blocked}.`);
    return { status: 'not-production', urls: [] };
  }

  const { host } = new URL(baseUrl);
  const current = parseSitemap(fs.readFileSync(sitemapFile, 'utf-8'), host);
  let urls;
  if (/^(1|true|yes)$/i.test(env.INDEXNOW_SUBMIT_ALL || '')) {
    urls = [...current.keys()].sort();
    log.log(`${TAG} INDEXNOW_SUBMIT_ALL is set: all ${urls.length} addresses.`);
  } else {
    const { previous, why } = await readLiveSitemap(baseUrl, host, fetchFn);
    const picked = selectUrls({
      current,
      previous,
      homeUrl: buildCanonicalUrl({ siteUrl: baseUrl, locale: baseLocale, baseLocale, path: '/' }),
      today: now.toISOString().slice(0, 10),
    });
    urls = picked.urls;
    log.log(previous
      ? `${TAG} ${picked.added.length} new and ${picked.changed.length} changed of ${current.size}.`
      : `${TAG} ${why}; taking only pages dated in the last days: ${urls.length} of ${current.size}.`);
  }

  for (const url of urls.slice(0, 20)) log.log(`${TAG}   ${url}`);
  if (urls.length > 20) log.log(`${TAG}   and ${urls.length - 20} more`);
  if (opts.dryRun) {
    log.log(`${TAG} dry run: nothing sent.`);
    return { status: 'dry-run', urls };
  }
  if (!urls.length) {
    log.log(`${TAG} nothing new or changed. Nothing sent.`);
    return { status: 'unchanged', urls };
  }

  const endpoint = (env.INDEXNOW_ENDPOINT || DEFAULT_ENDPOINT).trim();
  let status = 'sent';
  for (let i = 0; i < urls.length; i += MAX_URLS_PER_NOTICE) {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host,
        key,
        keyLocation: `${baseUrl}/${key}.txt`,
        urlList: urls.slice(i, i + MAX_URLS_PER_NOTICE),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      log.log(`${TAG} sent (${res.status}).`);
    } else {
      status = 'refused';
      log.warn(`${TAG} the notice was refused (${res.status}). The build goes on. ${(await res.text().catch(() => '')).slice(0, 300)}`);
    }
  }
  return { status, urls };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    await run({ argv });
  } catch (err) {
    console.warn(`${TAG} failed (${err?.message || err}). The build goes on.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
