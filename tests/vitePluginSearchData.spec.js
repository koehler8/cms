// @vitest-environment node
//
// What the plugin itself adds for search and sharing: the share picture's size
// in the content JSON, and the Organization data and home-screen icon in the
// generated index.html.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import cmsPlugin from '../vite-plugin.js';
import { findShareImage } from '../scripts/lib/share-image-plugin.mjs';

let root;
const siteDir = () => path.join(root, 'site');

function write(rel, body) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
}
const jpg = (width, height) => sharp({ create: { width, height, channels: 3, background: '#888' } }).jpeg().toBuffer();

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cms-search-')));
  write('site/content/content.config.json', { baseLocale: 'en' });
  write('site/content/en/site.json', { title: 'Acme', url: 'https://acme.com' });
  write('site/content/en/pages/home.json', { path: '/' });
  write('public/og-image.jpg', await jpg(1200, 630));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('share picture sizes', () => {
  const transform = async (rel, json) => {
    write(rel, json);
    const plugin = cmsPlugin({ siteDir: siteDir() }).find((p) => p.name === '@koehler8/cms:share-images');
    const warn = vi.fn();
    const out = await plugin.transform.call({ warn }, JSON.stringify(json), path.join(root, rel));
    return { json: out && JSON.parse(out.code), warn };
  };
  const page = 'site/content/en/pages/a.json';

  it('reads the default and a named picture of the site', async () => {
    const site = 'site/content/en/site.json';
    const size = { imageWidth: 1200, imageHeight: 630 };
    expect((await transform(site, { title: 'A' })).json).toMatchObject(size);
    expect((await transform(site, { ogImage: 'https://acme.com/og-image.jpg', url: 'https://acme.com' })).json).toMatchObject(size);
  });

  it('gives a translation a size only with a picture of its own', async () => {
    expect((await transform('site/content/de/site.json', { title: 'A' })).json).toBeNull();
    write('public/de.jpg', await jpg(800, 400));
    expect((await transform('site/content/de/site.json', { image: '/de.jpg' })).json).toMatchObject({ imageWidth: 800 });
  });

  it('reads a page’s picture, in flat and nested files, from public/ or its source', async () => {
    write('site/assets/img/share/a.jpg', await jpg(1200, 600));
    expect((await transform(page, { 'meta.image': 'img/share/a.jpg' })).json)
      .toEqual({ 'meta.image': 'img/share/a.jpg', 'meta.imageWidth': 1200, 'meta.imageHeight': 600 });
    write('public/img/share/a.jpg', await jpg(1000, 500));
    expect((await transform(page, { meta: { image: '/img/share/a.jpg' } })).json.meta).toMatchObject({ imageWidth: 1000 });
  });

  it('keeps what the author wrote and leaves everything else alone', async () => {
    for (const json of [
      { path: '/a' },
      { 'meta.image': 'https://cdn.example.com/a.jpg' },
      { 'meta.image': 'https://cdn.example.com/a.jpg', 'meta.imageWidth': 5, 'meta.imageHeight': 5 },
    ]) {
      const { json: out, warn } = await transform(page, json);
      expect(out).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    }
    expect((await transform('site/content/en/shared.json', { image: '/og-image.jpg' })).json).toBeNull();
    expect((await transform('site/data/pages/x.json', { 'meta.image': '/og-image.jpg' })).json).toBeNull();
  });

  it('warns about a picture that is not there', async () => {
    const { json, warn } = await transform(page, { 'meta.image': 'img/share/none.jpg' });
    expect(json).toBeNull();
    expect(warn.mock.calls[0][0]).toContain('img/share/none.jpg');
  });

  it('never looks outside the site', () => {
    write('secret.jpg', 'x');
    for (const image of ['../secret.jpg', '/%2e%2e/secret.jpg', '//acme.com/og-image.jpg']) {
      expect(findShareImage(image, { siteDir: siteDir(), siteUrl: 'https://acme.com' })).toBeNull();
    }
  });
});

describe('index.html', () => {
  const html = async (site = {}) => {
    write('site/content/en/site.json', { title: 'Acme | Tools', url: 'https://acme.com', ...site });
    const core = cmsPlugin({ siteDir: siteDir() }).find((p) => p.name === '@koehler8/cms');
    await core.config({}, { command: 'build', mode: 'production' });
    core.configResolved({});
    return fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  };
  const organization = (page) => JSON.parse(page.match(/ld\+json">([\s\S]*?)<\/script>/)[1]);

  it('describes the organization without an empty list', async () => {
    expect(organization(await html())).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Acme | Tools',
      url: 'https://acme.com',
      logo: 'https://acme.com/logo.png',
    });
    expect(organization(await html({ name: 'Acme', 'sameAs[0]': 'https://x.com/acme' })))
      .toMatchObject({ name: 'Acme', sameAs: ['https://x.com/acme'] });
  });

  it('leaves the organization out when the site says so', async () => {
    expect(await html({ organization: false })).not.toContain('ld+json');
  });

  it('links the home-screen icon only when it is there', async () => {
    expect(await html()).not.toContain('apple-touch-icon');
    write('public/apple-touch-icon.png', 'x');
    const page = await html();
    expect(page).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    expect(page).not.toContain('<%');
  });
});
