// @vitest-environment node
//
// What a visitor's browser has to fetch before and after the first picture:
// the content of the other pages as one file per locale, and styles that come
// with the page. Runs the plugin's own hooks, with a real Vite build for the
// content modules.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import cmsPlugin, { createSheetReader, groupContentFiles, listContentFiles } from '../vite-plugin.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let siteRoot;
let savedHandoff;

function write(rel, body) {
  const abs = path.join(siteRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof body === 'string' ? body : JSON.stringify(body));
}

async function plugin(userConfig = {}, command = 'build') {
  const core = cmsPlugin({ siteDir: path.join(siteRoot, 'site') }).find((p) => p.name === '@koehler8/cms');
  const config = await core.config(userConfig, { command, mode: 'production' });
  core.configResolved({ root: config.root, base: '/', build: { outDir: 'dist' } });
  return { core, config };
}

beforeEach(() => {
  savedHandoff = process.env.CMS_SSG_BUILD_ONCE_HANDOFF;
  delete process.env.CMS_SSG_BUILD_ONCE_HANDOFF;
  siteRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cms-delivery-')));
  write('site/content/content.config.json', { baseLocale: 'en' });
  write('site/content/en/site.json', { title: 'Fixture', url: 'https://fixture.test', draftPassword: 'open sesame' });
  write('site/content/en/shared.json', { 'content.footer.text': 'Bye' });
  write('site/content/en/pages/home.json', { 'components[0]': 'Hero', 'content.hero.title': 'Home', path: '/' });
  write('site/content/en/pages/about.json', { 'components[0]': 'About', path: '/about', 'odd-key': 1, default: 'word' });
  write('site/content/de/pages/home.json', { 'content.hero.title': 'Start' });
});

afterEach(() => {
  if (savedHandoff !== undefined) process.env.CMS_SSG_BUILD_ONCE_HANDOFF = savedHandoff;
  else delete process.env.CMS_SSG_BUILD_ONCE_HANDOFF;
  fs.rmSync(siteRoot, { recursive: true, force: true });
});

describe('content of the browser build', () => {
  it('groups files by locale, content.config.json with the base locale', () => {
    const files = listContentFiles(path.join(siteRoot, 'site/content'));
    expect([...groupContentFiles(files, 'en')]).toEqual([
      ['en', ['content.config.json', 'en/pages/about.json', 'en/pages/home.json', 'en/shared.json', 'en/site.json']],
      ['de', ['de/pages/home.json']],
    ]);
  });

  it('is one file per locale, and assembles to the same config', async () => {
    const { core } = await plugin();
    write('entry.js', "export { loadConfigData, availableLocales } from 'virtual:cms-config-loader';");
    const outDir = path.join(siteRoot, 'out');
    const result = await build({
      root: siteRoot,
      configFile: false,
      logLevel: 'silent',
      resolve: {
        alias: {
          '@cms-site': path.join(siteRoot, 'site'),
          '@koehler8/cms/utils/loadConfig': path.join(repoRoot, 'src/utils/loadConfig.js'),
        },
      },
      plugins: [{ name: 'under-test', enforce: 'pre', resolveId: core.resolveId, load: core.load, transform: core.transform }],
      build: {
        outDir, modulePreload: false, rollupOptions: { input: path.join(siteRoot, 'entry.js'), preserveEntrySignatures: 'strict', output: { entryFileNames: 'entry.mjs', chunkFileNames: '[name].mjs' } },
      },
    });
    const chunks = [result].flat()[0].output.filter((o) => o.type === 'chunk').map((c) => c.fileName).sort();
    expect(chunks).toEqual(['de.mjs', 'en.mjs', 'entry.mjs']);
    expect(fs.readFileSync(path.join(outDir, 'en.mjs'), 'utf8')).not.toContain('open sesame');

    const { loadConfigData, availableLocales } = await import(pathToFileURL(path.join(outDir, 'entry.mjs')).href);
    expect(availableLocales).toEqual(['de', 'en']);
    const base = await loadConfigData();
    expect(Object.keys(base.pages).sort()).toEqual(['about', 'home']);
    expect(base.site.title).toBe('Fixture');
    expect(base.shared.content.footer.text).toBe('Bye');
    expect(base.pages.about['odd-key']).toBe(1);
    const german = await loadConfigData({ locale: 'de' });
    expect(german.pages.home.content.hero.title).toBe('Start');
    expect(german.pages.about.path).toBe('/about');
  });

  it('is still read file by file by the dev server and the server build', async () => {
    const id = '\0virtual:cms-config-loader';
    const { core } = await plugin();
    expect(await core.load(id, { ssr: true })).toContain("import.meta.glob('@cms-site/content/**/*.json')");
    expect(await core.load(id, {})).not.toContain('import.meta.glob');
    const { core: dev } = await plugin({}, 'serve');
    expect(await dev.load(id, {})).toContain('import.meta.glob');
  });
});

describe('onPageRendered', () => {
  const html = '<html><head><link rel="stylesheet" href="/assets/a.css"></head><body><p class="x">1</p></body></html>';

  it('gives a page the styles of the client build', async () => {
    write('dist/assets/a.css', '.x{color:red}.y{color:blue}');
    const { config } = await plugin();
    const page = await config.ssgOptions.onPageRendered('/', html, {});
    expect(page).toContain('.x{color:red}</style>');
    expect(page).toContain('media="print"');
  });

  it('finds the client build of a --build-once render', async () => {
    write('.cms-ssg/client/assets/a.css', '.x{color:green}');
    write('handoff.json', { clientOut: path.join(siteRoot, '.cms-ssg/client') });
    process.env.CMS_SSG_BUILD_ONCE_HANDOFF = path.join(siteRoot, 'handoff.json');
    const { config } = await plugin();
    expect(await config.ssgOptions.onPageRendered('/', html, {})).toContain('.x{color:green}</style>');
  });

  it("runs the site's own hook first", async () => {
    write('dist/assets/a.css', '.x{color:red}.y{color:blue}');
    const { config } = await plugin({ ssgOptions: { onPageRendered: (route, page) => page.replace('class="x"', 'class="y"') } });
    expect(await config.ssgOptions.onPageRendered('/', html, {})).toContain('.y{color:blue}</style>');
  });

  it('leaves the page alone with site.inlineStyles: false', async () => {
    write('site/content/en/site.json', { title: 'Fixture', inlineStyles: false });
    write('dist/assets/a.css', '.x{color:red}');
    const { config } = await plugin();
    expect(await config.ssgOptions.onPageRendered('/', html, {})).toBe(html);
  });
});

describe('createSheetReader', () => {
  it('reads below the public base only', () => {
    write('dist/assets/a.css', '.x{color:red}');
    const read = createSheetReader(path.join(siteRoot, 'dist'), '/sub/');
    expect(read('/sub/assets/a.css')).toBeTruthy();
    expect(read('/assets/a.css')).toBeNull();
    expect(read('/sub/assets/missing.css')).toBeNull();
    expect(createSheetReader(path.join(siteRoot, 'dist'))('//x.test/assets/a.css')).toBeNull();
  });
});
