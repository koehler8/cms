// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { writeSiteIcons } from '../../scripts/lib/site-icons.mjs';

let siteDir;
let publicDir;

const art = (width, height = width, color = '#336699') => sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: { create: { width: Math.ceil(width / 2), height: Math.ceil(height / 2), channels: 4, background: color } }, gravity: 'centre' }])
  .png().toBuffer();

const ico = (png, size) => {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  head[6] = size % 256; head[7] = size % 256;
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
};

const put = (name, data) => fs.writeFileSync(path.join(siteDir, name), data);
const make = (options = {}) => writeSiteIcons({ siteDir, publicDir, logo: null, ...options });
const pixel = async (file, x, y) => {
  const { data, info } = await sharp(path.join(publicDir, file)).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [info.width, info.channels, ...data.subarray(at, at + 3)];
};

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-icons-'));
  siteDir = path.join(root, 'site');
  publicDir = path.join(root, 'public');
  fs.mkdirSync(siteDir); fs.mkdirSync(publicDir);
});
afterEach(() => fs.rmSync(path.dirname(siteDir), { recursive: true, force: true }));

describe('writeSiteIcons', () => {
  it('makes all three from a square master, the iOS one opaque', async () => {
    put('icon.png', await art(512));
    const { written, missing } = await make();
    expect(written.map((w) => w.file)).toEqual(['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']);
    expect(missing).toEqual([]);
    expect(await pixel('apple-touch-icon.png', 0, 0)).toEqual([180, 3, 255, 255, 255]);
    expect((await pixel('icon-192.png', 0, 0)).slice(0, 2)).toEqual([192, 4]);
    expect((await pixel('icon-512.png', 0, 0))[0]).toBe(512);
  });

  it('never enlarges: the favicon fills the sizes it can', async () => {
    put('favicon.ico', ico(await art(256), 256));
    expect((await make()).missing).toEqual(['icon-512.png']);
  });

  it('goes on to a larger logo when the favicon is small, but not to a wordmark', async () => {
    put('favicon.ico', ico(await art(64), 64));
    const logo = path.join(siteDir, 'logo.png');
    fs.writeFileSync(logo, await art(600));
    expect((await make({ logo })).written.every((w) => w.from === 'the logo')).toBe(true);
    fs.writeFileSync(logo, await art(600, 200));
    fs.writeFileSync(path.join(publicDir, 'icon-512.png'), 'from an earlier run');
    expect((await make({ logo })).written).toEqual([]);
    expect(fs.readdirSync(publicDir)).toEqual([]);
  });

  it('puts white art on a dark ground, or on the colour the site gives', async () => {
    put('icon.png', await art(512, 512, '#ffffff'));
    await make();
    expect((await pixel('apple-touch-icon.png', 0, 0)).slice(2)).toEqual([17, 17, 17]);
    await make({ background: '#0a0e2c' });
    expect((await pixel('apple-touch-icon.png', 0, 0)).slice(2)).toEqual([10, 14, 44]);
  });

  it('copies a finished file as it is and leaves a site’s own manifest icons alone', async () => {
    const own = await art(180);
    put('apple-touch-icon.png', own);
    fs.writeFileSync(path.join(publicDir, 'icon-192.png'), 'the site’s');
    const { written } = await make({ manifestIcons: false });
    expect(written).toEqual([{ file: 'apple-touch-icon.png', from: 'site/apple-touch-icon.png' }]);
    expect(fs.readFileSync(path.join(publicDir, 'apple-touch-icon.png'))).toEqual(own);
    expect(fs.readFileSync(path.join(publicDir, 'icon-192.png'), 'utf8')).toBe('the site’s');
  });
});
