/**
 * The `WebSite` data of a site's home page: name, address and alternate name.
 * Search engines take the site name they show above a result from it, and read
 * it on the home page of the domain only.
 *
 * A site that describes itself keeps its own block. It may come from
 * `jsonld` in site.json or a page, or from a component's useHead(), which is
 * why the check is a head plugin: it sees every tag of the page, whoever made it.
 */
import { siteName } from './siteName.js';

export const DEFAULT_WEBSITE_KEY = 'jsonld-default-WebSite';

function names(value) {
  const list = (Array.isArray(value) ? value : [value])
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  return list.length > 1 ? list : list[0];
}

export function buildWebSite({ site, homeUrl } = {}) {
  const name = siteName(site);
  if (!name || !homeUrl) return null;
  const alternateName = names(site.alternateName);
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${homeUrl}#website`,
    name,
    ...(alternateName ? { alternateName } : {}),
    url: homeUrl,
  };
}

function describesWebSite(node) {
  if (Array.isArray(node)) return node.some(describesWebSite);
  if (!node || typeof node !== 'object') return false;
  // Only what the block is about: an Article's `isPartOf: WebSite` is a reference.
  return [].concat(node['@type'] || []).includes('WebSite') || describesWebSite(node['@graph']);
}

export function isWebSiteBlock(json) {
  if (typeof json !== 'string' || !json.includes('WebSite')) return false;
  try {
    return describesWebSite(JSON.parse(json));
  } catch {
    return false;
  }
}

/** Head plugin: drop the framework's block when the page carries another. */
export const defaultWebSitePlugin = {
  key: 'cms-default-website',
  hooks: {
    'tags:afterResolve': (ctx) => {
      const isDefault = (tag) => tag.key === DEFAULT_WEBSITE_KEY;
      if (!ctx.tags.some(isDefault)) return;
      if (ctx.tags.some((tag) => !isDefault(tag) && tag.tag === 'script' && isWebSiteBlock(tag.innerHTML))) {
        ctx.tags = ctx.tags.filter((tag) => !isDefault(tag));
      }
    },
  },
};
