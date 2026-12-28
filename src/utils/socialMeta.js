/**
 * Build per-page Open Graph + Twitter Card meta entries.
 *
 * Returns an array of @unhead/vue meta descriptors ready to be spread into
 * useHead's `meta:` array. Returns [] for drafts and 404 pages — drafts
 * shouldn't be advertised socially, and 404 cards would mislead.
 *
 * Title and description are passed in pre-resolved (the caller — usually
 * usePageMeta — already computes them with the site-wide fallback chain).
 *
 * og:image priority:
 *   1. page.meta.image (per-page override; e.g. an article hero)
 *   2. site.image / site.ogImage (site-wide override authored in site.json)
 *   3. /og-image.jpg (the static asset cms-generate-public-assets writes)
 *
 * Its size comes from `imageWidth` / `imageHeight` beside the image setting.
 * The Vite plugin reads them from the file at build
 * (scripts/lib/share-image-plugin.mjs), so an author writes them only for a
 * picture on another host. Its text comes from `meta.imageAlt`, or from
 * `site.imageAlt` when the page shows the site's picture: a site's text never
 * describes a page's own picture.
 *
 * Relative image paths get an absolute URL built from site.url. If
 * site.url is missing, the relative path is emitted as-is — most social
 * scrapers won't follow it, but that's better than emitting nothing.
 */

import { siteName } from './siteName.js';

export const STATIC_OG_IMAGE = '/og-image.jpg';

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const pixels = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? String(n) : '';
};

/**
 * The page's language as Open Graph writes it. `site.locale` ("en_US") adds
 * the territory the framework's bare locale codes lack. It is used only where
 * its language is the page's: a translation inherits the base locale's
 * site.json, and a German page must not call itself en_US.
 */
export function resolveOgLocale(siteLocale, pageLocale) {
  const page = text(pageLocale);
  const [language, territory] = text(siteLocale).split(/[-_]/);
  if (!language || !territory) return page;
  if (page && page.toLowerCase().split(/[-_]/)[0] !== language.toLowerCase()) return page;
  return `${language.toLowerCase()}_${territory.toUpperCase()}`;
}

function absolutize(siteUrl, pathOrUrl) {
  if (!pathOrUrl) return '';
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  if (!siteUrl) return pathOrUrl;
  const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${siteUrl}${path}`;
}

export function buildSocialMeta({
  siteData,
  currentPage,
  pageTitle,
  pageDescription,
  canonicalHref,
  isDraft,
  isNotFound,
  locale,
  availableLocales,
} = {}) {
  if (isDraft || isNotFound) return [];

  const site = (siteData && siteData.site) || {};
  const page = currentPage || {};
  const pageMeta = page.meta || {};

  const siteUrl = (typeof site.url === 'string' ? site.url : '').trim().replace(/\/+$/, '');
  const siteTitle = siteName(site);

  const rawImage =
    pageMeta.image ||
    site.image ||
    site.ogImage ||
    STATIC_OG_IMAGE;
  const ogImage = absolutize(siteUrl, rawImage);
  // The size and text have to belong to the picture that is named.
  const imageOwner = pageMeta.image ? pageMeta : site;
  const imageWidth = pixels(imageOwner.imageWidth);
  const imageHeight = pixels(imageOwner.imageHeight);
  const imageAlt = text(pageMeta.imageAlt) || text(imageOwner.imageAlt);

  const ogType = pageMeta.ogType || 'website';
  const twitterCard = pageMeta.twitterCard || 'summary_large_image';

  const meta = [];

  if (pageTitle) {
    meta.push({ property: 'og:title', content: pageTitle, key: 'og:title' });
    meta.push({ name: 'twitter:title', content: pageTitle, key: 'twitter:title' });
  }
  if (pageDescription) {
    meta.push({ property: 'og:description', content: pageDescription, key: 'og:description' });
    meta.push({ name: 'twitter:description', content: pageDescription, key: 'twitter:description' });
  }
  if (canonicalHref) {
    meta.push({ property: 'og:url', content: canonicalHref, key: 'og:url' });
  }
  meta.push({ property: 'og:type', content: ogType, key: 'og:type' });
  if (siteTitle) {
    meta.push({ property: 'og:site_name', content: siteTitle, key: 'og:site_name' });
  }
  if (ogImage) {
    meta.push({ property: 'og:image', content: ogImage, key: 'og:image' });
    if (imageWidth && imageHeight) {
      meta.push({ property: 'og:image:width', content: imageWidth, key: 'og:image:width' });
      meta.push({ property: 'og:image:height', content: imageHeight, key: 'og:image:height' });
    }
    if (imageAlt) {
      meta.push({ property: 'og:image:alt', content: imageAlt, key: 'og:image:alt' });
    }
    meta.push({ name: 'twitter:image', content: ogImage, key: 'twitter:image' });
    if (imageAlt) {
      meta.push({ name: 'twitter:image:alt', content: imageAlt, key: 'twitter:image:alt' });
    }
  }
  meta.push({ name: 'twitter:card', content: twitterCard, key: 'twitter:card' });

  // og:locale mirrors the page's rendered language; alternates list the other
  // locales the framework actually pre-renders (same set as hreflang). Bare
  // language codes are emitted as-is unless `site.locale` names the territory.
  const currentLocale = typeof locale === 'string' ? locale.trim() : '';
  const ogLocale = resolveOgLocale(site.locale, currentLocale);
  if (ogLocale) {
    meta.push({ property: 'og:locale', content: ogLocale, key: 'og:locale' });
    const others = (Array.isArray(availableLocales) ? availableLocales : [])
      .map((l) => (typeof l === 'string' ? l.trim() : ''))
      .filter((l) => l && l !== currentLocale);
    others.forEach((l) => {
      meta.push({ property: 'og:locale:alternate', content: l, key: `og:locale:alternate:${l}` });
    });
  }

  return meta;
}
