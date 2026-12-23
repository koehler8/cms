import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as mirror from '../../scripts/ssg-build/viteSsgMirror.mjs';
import { buildOncePreflight, findPackageDir } from '../../scripts/ssg-build/buildOncePreflight.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT_DIR = path.join(ROOT, 'scripts', 'ssg-build');
const VITE_SSG_DIR = findPackageDir('vite-ssg', ROOT);
const viteSsgVersion = JSON.parse(fs.readFileSync(path.join(VITE_SSG_DIR, 'package.json'), 'utf8')).version;
// Loaded here, not in the test: the first load after `npm ci` can outlast the
// 5 s test timeout. Resolved from vite-ssg, so it is the jsdom vite-ssg uses.
const { JSDOM } = createRequire(path.join(VITE_SSG_DIR, 'package.json'))('jsdom');

const dirs = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

// vite-ssg's own copy of a top-level function, evaluated on its own, so the
// mirror can be run against it.
function original(name, { deps = [] } = {}) {
  const parts = mirror.viteSsgSourceParts(VITE_SSG_DIR);
  const src = `${parts.build}\n${parts.state}`;
  const grab = (fn) => {
    const start = src.search(new RegExp(`(^|\\n)(async )?function ${fn}\\(`));
    if (start < 0) throw new Error(`vite-ssg has no function ${fn}`);
    const rest = src.slice(start + 1);
    const end = rest.search(/\n(async )?function |\nconst [A-Z_]+ = /);
    return end < 0 ? rest : rest.slice(0, end);
  };
  const consts = src.match(/const UNSAFE_CHARS_REGEXP[\s\S]*?\n};\n/)?.[0] ?? '';
  const body = [consts, ...deps.map(grab), grab(name), `return ${name};`].join('\n');
  // eslint-disable-next-line no-new-func
  return new Function(body)();
}

describe('the vite-ssg build() that --build-once copies', () => {
  it(`is the installed vite-ssg's (mirrors ${mirror.MIRRORED_VITE_SSG_VERSION})`, () => {
    // Fails when vite-ssg's build(), render loop, helpers, state serializer or
    // CLI options change. Re-read them in the new vite-ssg, bring
    // viteSsgMirror.mjs and buildOnceChild.mjs in step, then update
    // MIRRORED_VITE_SSG_VERSION and MIRRORED_VITE_SSG_FINGERPRINT. Until then
    // sites on that vite-ssg fall back to the per-shard path.
    expect(
      mirror.viteSsgFingerprint(VITE_SSG_DIR),
      `vite-ssg ${viteSsgVersion} changed what viteSsgMirror.mjs copies from ${mirror.MIRRORED_VITE_SSG_VERSION}`,
    ).toBe(mirror.MIRRORED_VITE_SSG_FINGERPRINT);
  });

  it('declares the functions the mirror copies, and no others', () => {
    const { build } = mirror.viteSsgSourceParts(VITE_SSG_DIR);
    const declared = [...build.matchAll(/(?:^|\n)(?:async )?function (\w+)\(/g)].map((m) => m[1]).sort();
    expect(declared).toEqual([
      'DefaultIncludedRoutes', 'appendLink', 'build', 'buildLog', 'createLink', 'detectEntry',
      'formatHtml', 'getBeasties', 'getSize', 'prepareHtmlFileName', 'readFiles', 'renderHTML',
      'renderPreloadLink', 'renderPreloadLinks', 'resolveAlias', 'rewriteScripts', 'routesToPaths',
      'setAttrs',
    ].sort());
  });

  it('routesToPaths and DefaultIncludedRoutes match vite-ssg', () => {
    const routes = [
      { path: '/' },
      { path: '/about', children: [{ path: '' }, { path: 'team' }, { path: '/abs' }] },
      { path: '/:slug' },
      { path: '/:pathMatch(.*)*' },
      { children: [{ path: 'orphan' }] },
    ];
    const theirs = original('routesToPaths');
    expect(mirror.routesToPaths(routes)).toEqual(theirs(routes));
    expect(mirror.routesToPaths(undefined)).toEqual(theirs(undefined));
    const paths = theirs(routes);
    expect(mirror.DefaultIncludedRoutes(paths)).toEqual(original('DefaultIncludedRoutes')(paths));
  });

  it('rewriteScripts, renderHTML, serializeState and prepareHtmlFileName match vite-ssg', async () => {
    const html = '<html><head><script type="module" src="/a.js"></script></head><body><div id="app"></div></body></html>';
    for (const mode of [undefined, 'sync', 'async', 'defer', 'async defer']) {
      expect(mirror.rewriteScripts(html, mode)).toBe(original('rewriteScripts')(html, mode));
    }
    for (const initialState of [null, '"{\\"a\\":1}"']) {
      const args = { rootContainerId: 'app', indexHTML: html, appHTML: '<p>$& $1 hi</p>', initialState };
      expect(await mirror.renderHTML(args)).toBe(await original('renderHTML')(args));
    }
    for (const state of [null, {}, { a: '</script><script>', b: '\u2028' }]) {
      expect(mirror.serializeState(state)).toBe(original('serializeState', { deps: ['escapeUnsafeChars'] })(state));
    }
    for (const [file, fn] of [['a\\b\\index.html', undefined], ['x/index.html', (f) => f.replace('index', 'i')], ['y.html', () => '']]) {
      expect(await mirror.prepareHtmlFileName(file, fn)).toBe(await original('prepareHtmlFileName')(file, fn));
    }
    expect(mirror.getSize('x'.repeat(3000))).toBe(original('getSize')('x'.repeat(3000)));
  });

  it('renderPreloadLinks writes the same tags as vite-ssg', async () => {
    const manifest = {
      'a.vue': ['/assets/a.js', '/assets/a.css', '/assets/img.webp'],
      'b.vue': ['/assets/a.js', '/assets/b.js'],
      'c.vue': [],
    };
    const modules = new Set(['b.vue', 'a.vue', 'c.vue', 'missing.vue']);
    const ours = new JSDOM('<html><head></head><body></body></html>');
    const theirs = new JSDOM('<html><head></head><body></body></html>');
    mirror.renderPreloadLinks(ours.window.document, modules, manifest);
    original('renderPreloadLinks', { deps: ['renderPreloadLink', 'createLink', 'setAttrs', 'appendLink'] })(
      theirs.window.document, modules, manifest,
    );
    expect(ours.serialize()).toBe(theirs.serialize());
    expect(ours.serialize()).toContain('rel="modulepreload"');
  });
});

describe('parseViteSsgArgs', () => {
  it('takes the options vite-ssg build takes', () => {
    expect(mirror.parseViteSsgArgs([])).toEqual({ ssgOptions: {}, viteConfig: { configFile: undefined } });
    expect(mirror.parseViteSsgArgs(['--mode', 'staging', '--script=async', '--mock', '-b', '/x/', '-c', 'v.config.js'])).toEqual({
      ssgOptions: { mode: 'staging', script: 'async', mock: true, base: '/x/' },
      viteConfig: { configFile: 'v.config.js' },
    });
  });

  it('refuses what vite-ssg would refuse', () => {
    expect(() => mirror.parseViteSsgArgs(['--script', 'eager'])).toThrow(/Invalid script/);
    expect(() => mirror.parseViteSsgArgs(['--formatting', 'minify'])).toThrow(/unknown option/);
    expect(() => mirror.parseViteSsgArgs(['--mode'])).toThrow(/needs a value/);
  });
});

describe('buildOncePreflight', () => {
  it('passes for the vite-ssg the mirror was taken from', () => {
    expect(buildOncePreflight([], { cwd: ROOT, scriptDir: SCRIPT_DIR })).toEqual({ ok: true, viteSsgDir: VITE_SSG_DIR });
  });

  it('refuses a site without vite-ssg', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cms-build-once-'));
    dirs.push(dir);
    const r = buildOncePreflight([], { cwd: dir, scriptDir: SCRIPT_DIR });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/not installed/);
  });

  it('refuses a vite-ssg whose build() differs', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cms-build-once-'));
    dirs.push(dir);
    const copy = path.join(dir, 'node_modules', 'vite-ssg');
    await fsp.cp(VITE_SSG_DIR, copy, { recursive: true });
    const shared = path.join(copy, 'dist', 'shared');
    for (const f of await fsp.readdir(shared)) {
      const p = path.join(shared, f);
      const src = await fsp.readFile(p, 'utf8');
      if (src.includes('async function build(ssgOptions')) {
        await fsp.writeFile(p, src.replace('concurrency = 20', 'concurrency = 10'));
      }
    }
    const r = buildOncePreflight([], { cwd: dir, scriptDir: SCRIPT_DIR });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/is not the build\(\) it copies/);
  });

  it('refuses a vite-ssg that resolves other copies of its imports', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cms-build-once-'));
    dirs.push(dir);
    await fsp.cp(VITE_SSG_DIR, path.join(dir, 'node_modules', 'vite-ssg'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'node_modules', 'vite-ssg', 'node_modules', 'jsdom'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'node_modules', 'vite-ssg', 'node_modules', 'jsdom', 'package.json'), '{}');
    const r = buildOncePreflight([], { cwd: dir, scriptDir: SCRIPT_DIR });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/^jsdom resolves/);
  });

  it('refuses an option it does not copy', () => {
    const r = buildOncePreflight(['--formatting', 'minify'], { cwd: ROOT, scriptDir: SCRIPT_DIR });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/not supported/);
  });
});
