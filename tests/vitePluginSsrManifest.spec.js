// @vitest-environment node
//
// vite-ssg's client build writes .vite/ssr-manifest.json, and every prerender
// shard reads it to add preload links. vite-ssg only ever emits a link for a
// `.js` or `.css` file, so the plugin rewrites the manifest down to those
// after the client build. These tests pin what is kept (exactly the files
// vite-ssg can link, in order), what is dropped, and that no other build's
// output is touched.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cmsPlugin, {
  slimSsrManifest,
  slimSsrManifestFile,
  SSR_MANIFEST_DEFAULT_FILE,
} from '../vite-plugin.js';

const FULL = {
  'node_modules/@koehler8/cms/src/main.js': [
    '/assets/a.jpg',
    '/assets/Hero-abc.js',
    '/assets/a-480.webp',
    '/assets/Hero-abc.css',
    '/assets/font.woff2',
  ],
  'site/assets/img/a.jpg': ['/assets/a.jpg', '/assets/a-480.webp'],
  'site/components/Card.vue': ['/assets/Card-def.js', '/assets/Card-def.css', '/assets/Card-def.js'],
  'virtual:cms-asset-resolver': [],
  'Page.vue': ['/assets/vendor.mjs', '/assets/data.json', '/assets/x.js.map'],
};

describe('slimSsrManifest', () => {
  it('keeps only .js and .css files, in their order, duplicates included', () => {
    expect(slimSsrManifest(FULL)).toEqual({
      'node_modules/@koehler8/cms/src/main.js': ['/assets/Hero-abc.js', '/assets/Hero-abc.css'],
      'site/components/Card.vue': ['/assets/Card-def.js', '/assets/Card-def.css', '/assets/Card-def.js'],
    });
  });

  it('drops modules left with no file, which vite-ssg reads as an empty list', () => {
    const slim = slimSsrManifest(FULL);
    expect(slim).not.toHaveProperty(['site/assets/img/a.jpg']);
    expect(slim).not.toHaveProperty(['virtual:cms-asset-resolver']);
    expect(slim).not.toHaveProperty(['Page.vue']);
  });

  it('keeps the key order of the input', () => {
    const slim = slimSsrManifest({ b: ['/b.js'], a: ['/a.css'], c: ['/c.png'] });
    expect(Object.keys(slim)).toEqual(['b', 'a']);
  });

  it('passes through a value that is not a list', () => {
    expect(slimSsrManifest({ odd: 'x', also: null })).toEqual({ odd: 'x', also: null });
  });

  it('gives the same preload links vite-ssg would render from the full manifest', () => {
    // vite-ssg's renderPreloadLinks + renderPreloadLink, reduced to the hrefs
    // and link kinds they append.
    const render = (modules, manifest) => {
      const files = [];
      for (const id of modules) {
        for (const file of manifest[id] || []) if (!files.includes(file)) files.push(file);
      }
      return files.flatMap((file) => {
        if (file.endsWith('.js')) return [`modulepreload ${file}`];
        if (file.endsWith('.css')) return [`stylesheet ${file}`];
        return [];
      });
    };
    const modules = [...Object.keys(FULL), 'not-in-the-manifest.js'];
    expect(render(modules, slimSsrManifest(FULL))).toEqual(render(modules, FULL));
    expect(render(modules, FULL).length).toBeGreaterThan(0);
  });
});

describe('slimSsrManifestFile', () => {
  let outDir;
  const manifestPath = () => path.join(outDir, SSR_MANIFEST_DEFAULT_FILE);
  const writeManifest = (rel = SSR_MANIFEST_DEFAULT_FILE) => {
    const abs = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(FULL, null, 2));
    return abs;
  };

  beforeEach(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-ssr-manifest-'));
  });
  afterEach(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  it('rewrites the manifest of a client build with ssrManifest on', () => {
    writeManifest();
    expect(slimSsrManifestFile({ ssrManifest: true }, outDir)).toBe(true);
    const written = fs.readFileSync(manifestPath(), 'utf8');
    expect(JSON.parse(written)).toEqual(slimSsrManifest(FULL));
    expect(written).toBe(JSON.stringify(slimSsrManifest(FULL), null, 2));
  });

  it('follows a custom manifest file name', () => {
    const abs = writeManifest('custom/ssr.json');
    expect(slimSsrManifestFile({ ssrManifest: 'custom/ssr.json' }, outDir)).toBe(true);
    expect(JSON.parse(fs.readFileSync(abs, 'utf8'))).toEqual(slimSsrManifest(FULL));
  });

  it('leaves the file alone when the build has no ssrManifest or is the SSR build', () => {
    const before = fs.readFileSync(writeManifest(), 'utf8');
    expect(slimSsrManifestFile({ ssrManifest: false }, outDir)).toBe(false);
    expect(slimSsrManifestFile({}, outDir)).toBe(false);
    expect(slimSsrManifestFile(undefined, outDir)).toBe(false);
    expect(slimSsrManifestFile({ ssrManifest: true, ssr: 'src/main.js' }, outDir)).toBe(false);
    expect(fs.readFileSync(manifestPath(), 'utf8')).toBe(before);
  });

  it('does nothing when no manifest was written', () => {
    expect(slimSsrManifestFile({ ssrManifest: true }, outDir)).toBe(false);
    expect(fs.existsSync(manifestPath())).toBe(false);
  });
});

describe('the plugin writeBundle hook', () => {
  let outDir;
  const core = () => cmsPlugin().find((p) => p.name === '@koehler8/cms');

  beforeEach(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-ssr-manifest-hook-'));
    fs.mkdirSync(path.join(outDir, '.vite'), { recursive: true });
    fs.writeFileSync(path.join(outDir, SSR_MANIFEST_DEFAULT_FILE), JSON.stringify(FULL, null, 2));
  });
  afterEach(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const read = () => JSON.parse(fs.readFileSync(path.join(outDir, SSR_MANIFEST_DEFAULT_FILE), 'utf8'));

  it('slims the manifest using the environment build config', () => {
    const ctx = { environment: { config: { build: { ssrManifest: true } } } };
    core().writeBundle.call(ctx, { dir: outDir }, {});
    expect(read()).toEqual(slimSsrManifest(FULL));
  });

  it('does not touch it for a build without ssrManifest', () => {
    const ctx = { environment: { config: { build: { ssrManifest: false } } } };
    core().writeBundle.call(ctx, { dir: outDir }, {});
    expect(read()).toEqual(FULL);
  });
});
