// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createHead, renderSSRHead } from '@unhead/vue/server';
import {
  buildWebSite,
  defaultWebSitePlugin,
  DEFAULT_WEBSITE_KEY,
  isWebSiteBlock,
} from '../../src/utils/webSiteJsonLd.js';

const script = (value, key) => ({ type: 'application/ld+json', innerHTML: JSON.stringify(value), ...(key ? { key } : {}) });
const ours = buildWebSite({ site: { title: 'Acme' }, homeUrl: 'https://acme.com/' });

async function render(...entries) {
  const head = createHead();
  head.use(defaultWebSitePlugin);
  head.push({ script: [script(ours, DEFAULT_WEBSITE_KEY)] });
  for (const entry of entries) head.push({ script: [script(entry)] });
  const { headTags } = await renderSSRHead(head);
  return [...headTags.matchAll(/ld\+json"[^>]*>([^<]*)</g)].map((m) => JSON.parse(m[1]));
}

describe('buildWebSite', () => {
  it('names the site and its address', () => {
    expect(ours).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      '@id': 'https://acme.com/#website',
      name: 'Acme',
      url: 'https://acme.com/',
    });
  });

  it('takes site.name and one or several alternate names', () => {
    const site = { name: 'Acme', title: 'Acme | Tools', alternateName: 'ACME Inc.' };
    expect(buildWebSite({ site, homeUrl: 'https://acme.com/' })).toMatchObject({ name: 'Acme', alternateName: 'ACME Inc.' });
    site.alternateName = ['ACME Inc.', ' ', 'acme.com'];
    expect(buildWebSite({ site, homeUrl: 'https://acme.com/' }).alternateName).toEqual(['ACME Inc.', 'acme.com']);
  });

  it('says nothing without a name or an address', () => {
    expect(buildWebSite({ site: {}, homeUrl: 'https://acme.com/' })).toBeNull();
    expect(buildWebSite({ site: { title: 'Acme' }, homeUrl: '' })).toBeNull();
  });
});

describe('a site with WebSite data of its own', () => {
  it('keeps the default when there is no other', async () => {
    expect(await render({ '@type': 'Person', name: 'A' })).toHaveLength(2);
  });

  it.each([
    ['a block', { '@type': 'WebSite', name: 'Mine' }],
    ['a graph', { '@graph': [{ '@type': 'Person' }, { '@type': ['WebSite', 'CreativeWork'], name: 'Mine' }] }],
  ])('drops the default for %s from a component', async (_, own) => {
    const blocks = await render(own);
    expect(blocks).toEqual([own]);
  });

  it('is not fooled by a reference to the site', () => {
    expect(isWebSiteBlock(JSON.stringify({ '@type': 'WebPage', isPartOf: { '@type': 'WebSite' } }))).toBe(false);
    expect(isWebSiteBlock('WebSite {')).toBe(false);
  });
});
