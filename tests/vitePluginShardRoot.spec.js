// @vitest-environment node
//
// cms-ssg-build's parallel mode gives each shard its own Vite root through
// CMS_SSG_ROOT. These tests run the plugin's config hooks against a fixture
// site and pin what that changes (only the root, where the generated files go,
// and the .env directory) and what it must leave alone (everything else stays
// on the site, and with CMS_SSG_ROOT unset nothing changes at all).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cmsPlugin from '../vite-plugin.js';

let tmp;
let siteRoot;
let saved;

function write(rel, body) {
  const abs = path.join(siteRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof body === 'string' ? body : JSON.stringify(body));
}

async function runConfigHooks() {
  const core = cmsPlugin({
    siteDir: path.join(siteRoot, 'site'),
    initialStateTrims: ['./site/trim.js'],
  }).find((p) => p.name === '@koehler8/cms');
  const config = await core.config({}, { command: 'build', mode: 'production' });
  core.configResolved({});
  return { core, config };
}

beforeEach(() => {
  saved = { root: process.env.CMS_SSG_ROOT, out: process.env.CMS_SSG_OUTDIR };
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cms-shard-root-')));
  siteRoot = path.join(tmp, 'project');
  write('site/content/content.config.json', { baseLocale: 'en' });
  write('site/content/en/site.json', { 'site.title': 'Fixture', 'site.url': 'https://fixture.test' });
  write('site/content/en/pages/home.json', { 'components[0]': 'Header', path: '/' });
  write('site/trim.js', 'export default (state) => state;\n');
});

afterEach(() => {
  for (const [key, value] of [['CMS_SSG_ROOT', saved.root], ['CMS_SSG_OUTDIR', saved.out]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('plugin without CMS_SSG_ROOT', () => {
  it('uses the site root as Vite root and writes the generated files there', async () => {
    delete process.env.CMS_SSG_ROOT;
    const { config } = await runConfigHooks();
    expect(config.root).toBe(siteRoot);
    expect(config).not.toHaveProperty('envDir');
    expect(fs.existsSync(path.join(siteRoot, 'index.html'))).toBe(true);
    const entry = fs.readFileSync(path.join(siteRoot, '.cms-entry.js'), 'utf8');
    expect(entry).toContain("from './site/trim.js'");
  });
});

describe('plugin with CMS_SSG_ROOT (a parallel shard)', () => {
  it('builds from the shard root and keeps the generated files out of the site root', async () => {
    const shardRoot = path.join(siteRoot, '.cms-ssg', 'root-3');
    fs.mkdirSync(shardRoot, { recursive: true });
    process.env.CMS_SSG_ROOT = shardRoot;
    const { config } = await runConfigHooks();

    expect(config.root).toBe(shardRoot);
    expect(fs.existsSync(path.join(shardRoot, 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(shardRoot, '.cms-entry.js'))).toBe(true);
    expect(fs.existsSync(path.join(siteRoot, 'index.html'))).toBe(false);
    expect(fs.existsSync(path.join(siteRoot, '.cms-entry.js'))).toBe(false);
  });

  it('keeps public/, .env and the trim hook on the site', async () => {
    const shardRoot = path.join(siteRoot, '.cms-ssg', 'root-0');
    fs.mkdirSync(shardRoot, { recursive: true });
    process.env.CMS_SSG_ROOT = shardRoot;
    const { config } = await runConfigHooks();

    expect(config.publicDir).toBe(path.join(siteRoot, 'public'));
    expect(config.envDir).toBe(siteRoot);
    // The entry imports the hook relative to where it is written.
    const entry = fs.readFileSync(path.join(shardRoot, '.cms-entry.js'), 'utf8');
    expect(entry).toContain("from '../../site/trim.js'");
    expect(path.resolve(shardRoot, '../../site/trim.js')).toBe(path.join(siteRoot, 'site', 'trim.js'));
  });

  it('writes the client build to the site-relative outDir, not one under the shard root', async () => {
    const shardRoot = path.join(siteRoot, '.cms-ssg', 'root-1');
    fs.mkdirSync(shardRoot, { recursive: true });
    process.env.CMS_SSG_ROOT = shardRoot;
    process.env.CMS_SSG_OUTDIR = path.join('.cms-ssg', 'dist-1');
    const { config } = await runConfigHooks();
    expect(config.build.outDir).toBe(path.join(siteRoot, '.cms-ssg', 'dist-1'));
  });
});
