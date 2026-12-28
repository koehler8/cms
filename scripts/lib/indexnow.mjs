// The rules behind `cms-indexnow` (scripts/indexnow.mjs): which addresses a
// build announces, and whether this build may announce anything. Pure.
//
// IndexNow is for telling search engines what CHANGED. Sending a whole site on
// every build is the pattern they discount, so a build is compared with what
// is live: it runs before the new version is deployed, which makes the live
// sitemap the previous version's. An address counts when it is new there or
// its <lastmod> moved. A page that never sets `meta.lastmod` is therefore
// announced once, when it is new.

export const DEFAULT_ENDPOINT = 'https://api.indexnow.org/indexnow';
export const MAX_URLS_PER_NOTICE = 10000; // the protocol's limit
const FALLBACK_DAYS = 3;

const isOn = (value) => /^(1|true|yes)$/i.test(value || '');

function unescapeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function sameHost(url, host) {
  try {
    return new URL(url).host === host;
  } catch {
    return false;
  }
}

/** The key as IndexNow defines it (8-128 letters, digits, dashes), else ''. */
export function normalizeKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9-]{8,128}$/.test(key) ? key : '';
}

/**
 * @param {string} xml   sitemap.xml as the framework writes it
 * @param {string} host  other hosts are ignored
 * @returns {Map<string, { lastmod: string|null, alternates: string[] }>}
 */
export function parseSitemap(xml, host) {
  const entries = new Map();
  for (const [block] of String(xml || '').matchAll(/<url>[\s\S]*?<\/url>/g)) {
    const loc = unescapeXml(block.match(/<loc>([^<]+)<\/loc>/)?.[1] || '').trim();
    if (!loc || !sameHost(loc, host)) continue;
    const lastmod = block.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim() || null;
    const alternates = [...block.matchAll(/<xhtml:link\b[^>]*\bhref="([^"]+)"/g)]
      .map((m) => unescapeXml(m[1]).trim())
      .filter((u) => sameHost(u, host));
    entries.set(loc, { lastmod, alternates });
  }
  return entries;
}

function daysBefore(today, days) {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * @param {object} args
 * @param {Map} args.current        this build's sitemap
 * @param {Map|null} args.previous  the live sitemap, or null if it could not be read
 * @param {string} args.homeUrl     the base locale's home page
 * @param {string} args.today       YYYY-MM-DD (UTC)
 */
export function selectUrls({ current, previous, homeUrl, today }) {
  const added = [];
  const changed = [];
  if (previous) {
    for (const [url, { lastmod }] of current) {
      if (!previous.has(url)) added.push(url);
      else if (lastmod && lastmod !== previous.get(url).lastmod) changed.push(url);
    }
  } else {
    // Without the live sitemap: what carries a recent date, never everything.
    const since = daysBefore(today, FALLBACK_DAYS);
    for (const [url, { lastmod }] of current) {
      if (lastmod && lastmod.slice(0, 10) >= since) changed.push(url);
    }
  }

  const urls = new Set([...added, ...changed]);
  // A home page lists what is new on the site. One without a date of its own
  // goes along with a new page.
  const home = current.get(homeUrl);
  if (added.length && home && !home.lastmod) {
    for (const url of [homeUrl, ...home.alternates]) if (current.has(url)) urls.add(url);
  }
  return { urls: [...urls].sort(), added: added.sort(), changed: changed.sort() };
}

/**
 * Why this build may not send a notice, or '' when it may. Only the build that
 * goes live may: AWS Amplify names its branch and its pull-request previews.
 * Another host says so itself with CMS_INDEXNOW_PRODUCTION=1.
 */
export function whyNotProduction({ env = {}, baseUrl = '', branch = 'main' }) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'site.url is not an address';
  }
  if (url.protocol !== 'https:' || /(^|\.)(localhost|local|test|amplifyapp\.com)$/.test(url.hostname) || /^[\d.]+$|^\[/.test(url.hostname)) {
    return `${baseUrl} is not a public address`;
  }
  if (isOn(env.INDEXNOW_DRY_RUN)) return 'INDEXNOW_DRY_RUN is set';
  if (env.AWS_PULL_REQUEST_ID) return 'this is a pull-request preview';
  if (env.AWS_APP_ID) {
    return env.AWS_BRANCH === branch ? '' : `this is branch "${env.AWS_BRANCH || ''}", not "${branch}"`;
  }
  return isOn(env.CMS_INDEXNOW_PRODUCTION) ? '' : 'this is not a production build';
}
