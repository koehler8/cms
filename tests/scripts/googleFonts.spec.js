// @vitest-environment node
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGoogleFontsFetcher, inlineGoogleFonts } from '../../scripts/ssg-build/googleFonts.mjs';

const URL_A = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap';
const FACE = '@font-face{font-family:Inter;src:url(https://fonts.gstatic.com/s/inter.woff2)}';

describe('inlineGoogleFonts', () => {
  const fetchCss = async () => FACE;

  it.each([`@import url('${URL_A}');`, `@import "${URL_A}";`, '@import url(https://fonts.googleapis.com/css2?family=Inter);'])(
    'replaces %s with the rules behind it',
    async (statement) => {
      expect((await inlineGoogleFonts(`/* theme */\n${statement}\n.a{b:c}`, fetchCss)).replace(/\s+/g, ' ')).toBe(` ${FACE} /* theme */ .a{b:c}`);
    },
  );

  it('asks for the address as written, semicolons included', async () => {
    const asked = vi.fn(fetchCss);
    await inlineGoogleFonts(`@import url('${URL_A}');`, asked);
    expect(asked).toHaveBeenCalledWith(URL_A);
  });

  it('keeps other @imports in front of the rules', async () => {
    const out = await inlineGoogleFonts(`@import url('${URL_A}');@import './b.css';.a{b:c}`, fetchCss);
    expect(out.indexOf('./b.css')).toBeLessThan(out.indexOf('@font-face'));
  });

  it('changes nothing without an answer, in a comment, or with a condition', async () => {
    expect(await inlineGoogleFonts(`@import url('${URL_A}');.a{b:c}`, async () => null)).toBeNull();
    expect(await inlineGoogleFonts(`/* @import url('${URL_A}'); */.a{b:c}`, fetchCss)).toBeNull();
    expect(await inlineGoogleFonts(`@import url('${URL_A}') print;.a{b:c}`, fetchCss)).toBeNull();
    expect(await inlineGoogleFonts('.a{b:c}', fetchCss)).toBeNull();
  });
});

describe('createGoogleFontsFetcher', () => {
  let cacheDir;
  const answer = (text, ok = true) => ({ ok, status: ok ? 200 : 503, text: async () => text });
  beforeEach(() => { cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-fonts-')); });
  afterEach(() => fs.rmSync(cacheDir, { recursive: true, force: true }));

  it('asks once and remembers across builds', async () => {
    const fetchImpl = vi.fn(async () => answer(`/* latin */\n${FACE}`));
    const first = createGoogleFontsFetcher({ cacheDir, fetchImpl });
    expect(await Promise.all([first(URL_A), first(URL_A)])).toEqual([FACE, FACE]);
    expect(await createGoogleFontsFetcher({ cacheDir, fetchImpl })(URL_A)).toBe(FACE);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('uses an old answer when Google cannot be reached', async () => {
    await createGoogleFontsFetcher({ cacheDir, fetchImpl: async () => answer(FACE) })(URL_A);
    const later = createGoogleFontsFetcher({
      cacheDir, fetchImpl: async () => { throw new Error('offline'); }, now: () => Date.now() + 90 * 86400e3,
    });
    expect(await later(URL_A)).toBe(FACE);
  });

  it('says so and gives nothing when there is no usable answer', async () => {
    const warn = vi.fn();
    expect(await createGoogleFontsFetcher({ cacheDir, warn, fetchImpl: async () => answer('<html>') })(URL_A)).toBeNull();
    expect(await createGoogleFontsFetcher({ cacheDir, warn, fetchImpl: async () => answer('', false) })(URL_A)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
