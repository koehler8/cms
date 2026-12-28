// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../../scripts/indexnow.mjs';
import { normalizeKey, parseSitemap, selectUrls, whyNotProduction } from '../../scripts/lib/indexnow.mjs';
import { buildSitemap } from '../../src/utils/sitemapGenerator.js';

const KEY = 'abcdef0123456789';
const AMPLIFY = { AWS_APP_ID: 'd1', AWS_BRANCH: 'main' };
const page = (p, lastmod, extra = {}) => ({ path: p, ...(lastmod ? { meta: { lastmod } } : {}), ...extra });
const sitemap = (pages, options) => buildSitemap({ site: { url: 'https://acme.com' }, pages }, options);

describe('selectUrls', () => {
  const parse = (pages, options) => parseSitemap(sitemap(pages, options), 'acme.com');
  const select = (current, previous) => selectUrls({ current, previous, homeUrl: 'https://acme.com/', today: '2026-12-28' }).urls;

  it('takes new pages and pages whose date moved', () => {
    const live = parse({ home: page('/', '2026-01-01'), a: page('/a', '2026-01-01'), b: page('/b', '2026-01-01'), c: page('/c') });
    const now = parse({ home: page('/', '2026-01-01'), a: page('/a', '2026-12-28'), b: page('/b', '2026-01-01'), c: page('/c'), d: page('/d') });
    expect(select(now, live)).toEqual(['https://acme.com/a', 'https://acme.com/d']);
  });

  it('sends an undated home page, in every language, along with a new page only', () => {
    const locales = { availableLocales: ['de', 'en'], baseLocale: 'en' };
    const live = parse({ home: page('/'), a: page('/a', '2026-01-01') }, locales);
    const changed = parse({ home: page('/'), a: page('/a', '2026-12-28') }, locales);
    const added = parse({ home: page('/'), a: page('/a', '2026-01-01'), b: page('/b') }, locales);
    expect(select(changed, live)).toEqual(['https://acme.com/a', 'https://acme.com/de/a']);
    expect(select(added, live)).toEqual(['https://acme.com/', 'https://acme.com/b', 'https://acme.com/de', 'https://acme.com/de/b']);
  });

  it('sends nothing when nothing changed, and only recent pages without the live sitemap', () => {
    const now = parse({ home: page('/'), a: page('/a', '2026-12-27'), b: page('/b', '2026-11-01') });
    expect(select(now, now)).toEqual([]);
    expect(select(now, null)).toEqual(['https://acme.com/a']);
  });
});

describe('whyNotProduction', () => {
  const baseUrl = 'https://acme.com';
  it('allows the live branch on Amplify and a host that says so', () => {
    expect(whyNotProduction({ env: AMPLIFY, baseUrl })).toBe('');
    expect(whyNotProduction({ env: { ...AMPLIFY, AWS_BRANCH: 'live' }, baseUrl, branch: 'live' })).toBe('');
    expect(whyNotProduction({ env: { CMS_INDEXNOW_PRODUCTION: '1' }, baseUrl })).toBe('');
  });
  it.each([
    ['a computer at home', {}, baseUrl],
    ['a preview', { ...AMPLIFY, AWS_PULL_REQUEST_ID: '7' }, baseUrl],
    ['a preview, whatever is claimed', { ...AMPLIFY, AWS_PULL_REQUEST_ID: '7', CMS_INDEXNOW_PRODUCTION: '1' }, baseUrl],
    ['another branch', { ...AMPLIFY, AWS_BRANCH: 'pr-7', CMS_INDEXNOW_PRODUCTION: '1' }, baseUrl],
    ['a forced dry run', { ...AMPLIFY, INDEXNOW_DRY_RUN: '1' }, baseUrl],
    ['an Amplify address', AMPLIFY, 'https://main.d1.amplifyapp.com'],
    ['localhost', AMPLIFY, 'https://localhost:3000'],
    ['http', AMPLIFY, 'http://acme.com'],
    ['no address', AMPLIFY, ''],
  ])('refuses %s', (_, env, url) => {
    expect(whyNotProduction({ env, baseUrl: url })).not.toBe('');
  });
});

it('accepts only a key IndexNow accepts', () => {
  expect(normalizeKey(` ${KEY} `)).toBe(KEY);
  for (const bad of ['', 'short', '../../etc/passwd', 'a b c d e f g h', 12345678, 'x'.repeat(129)]) expect(normalizeKey(bad)).toBe('');
});

describe('cms-indexnow', () => {
  let cwd;
  let server;
  let received;
  let answer;
  let live;
  const quiet = { log: vi.fn(), warn: vi.fn() };
  const write = (rel, body) => {
    const file = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  };
  const site = (extra = {}) => write('site/content/en/site.json', { title: 'Acme', url: 'https://acme.com', 'indexNow.key': KEY, ...extra });
  // The live site is played by a function; the search engine by a real server
  // on this computer. Any other address fails the test.
  const fetchFn = (url, init) => {
    if (url === 'https://acme.com/sitemap.xml') return Promise.resolve(live());
    if (String(url).startsWith('http://127.0.0.1:')) return fetch(url, init);
    throw new Error(`unexpected address ${url}`);
  };
  const go = (env = AMPLIFY, argv = []) => run({
    argv,
    cwd,
    env: { INDEXNOW_ENDPOINT: `http://127.0.0.1:${server.address().port}/indexnow`, ...env },
    fetchFn,
    now: new Date('2026-12-28T12:00:00Z'),
    log: quiet,
  });

  beforeEach(async () => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-indexnow-'));
    received = [];
    answer = 202;
    live = () => new Response(sitemap({ home: page('/') }));
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(answer); res.end('no'); });
    });
    await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
    write('site/content/content.config.json', { baseLocale: 'en' });
    site();
    write('dist/sitemap.xml', sitemap({ home: page('/'), a: page('/a'), wip: page('/wip', '', { draft: true }) }));
  });
  afterEach(async () => {
    await new Promise((ok) => { server.close(ok); });
    fs.rmSync(cwd, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  const keyFile = () => path.join(cwd, 'dist', `${KEY}.txt`);

  it('sends the new pages of a production build, never a draft, and writes the key file', async () => {
    expect((await go()).status).toBe('sent');
    expect(received).toEqual([{
      host: 'acme.com',
      key: KEY,
      keyLocation: `https://acme.com/${KEY}.txt`,
      urlList: ['https://acme.com/', 'https://acme.com/a'],
    }]);
    expect(fs.readFileSync(keyFile(), 'utf8')).toBe(KEY);
  });

  it('keeps serving the key and sends nothing when nothing changed', async () => {
    live = () => new Response(fs.readFileSync(path.join(cwd, 'dist/sitemap.xml'), 'utf8'));
    expect((await go()).status).toBe('unchanged');
    expect(received).toEqual([]);
    expect(fs.existsSync(keyFile())).toBe(true);
  });

  it('sends everything once when asked to', async () => {
    live = () => { throw new Error('not read'); };
    expect((await go({ ...AMPLIFY, INDEXNOW_SUBMIT_ALL: '1' })).urls).toHaveLength(2);
  });

  it('sends nothing at home, from a preview or as a dry run', async () => {
    expect((await go({})).status).toBe('not-production');
    expect((await go({ ...AMPLIFY, AWS_PULL_REQUEST_ID: '3' })).status).toBe('not-production');
    expect(await go({}, ['--dry-run'])).toEqual({ status: 'dry-run', urls: ['https://acme.com/', 'https://acme.com/a'] });
    expect(received).toEqual([]);
  });

  it.each([
    ['no key', { 'indexNow.key': undefined }, 'off'],
    ['a key that is none', { 'indexNow.key': '../x' }, 'bad-key'],
    ['a site that is a draft', { draft: true }, 'draft'],
  ])('does nothing with %s', async (_, extra, status) => {
    site(extra);
    expect((await go()).status).toBe(status);
    expect(received).toEqual([]);
    expect(fs.readdirSync(path.join(cwd, 'dist'))).toEqual(['sitemap.xml']);
  });

  it('survives a live site that answers with a page, and a refusal', async () => {
    live = () => new Response('<html>Page not found</html>');
    write('dist/sitemap.xml', sitemap({ a: page('/a', '2026-12-28'), b: page('/b', '2026-01-01') }));
    answer = 403;
    expect(await go()).toEqual({ status: 'refused', urls: ['https://acme.com/a'] });
    expect(quiet.warn).toHaveBeenCalledOnce();
  });

  it('never fails the build, whatever breaks', () => {
    const bin = fileURLToPath(new URL('../../bin/cms-indexnow.js', import.meta.url));
    const env = { ...process.env, ...AMPLIFY, INDEXNOW_DRY_RUN: '', INDEXNOW_SUBMIT_ALL: '1', INDEXNOW_ENDPOINT: 'http://127.0.0.1:1/', AWS_PULL_REQUEST_ID: '' };
    const unreachable = spawnSync(process.execPath, [bin], { cwd, env, encoding: 'utf8' });
    expect([unreachable.status, unreachable.stderr]).toEqual([0, expect.stringContaining('The build goes on')]);
    const noSite = spawnSync(process.execPath, [bin, '--site-dir', './nowhere'], { cwd, env, encoding: 'utf8' });
    expect([noSite.status, noSite.stderr]).toEqual([0, expect.stringContaining('The build goes on')]);
  });
});
