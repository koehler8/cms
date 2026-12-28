import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';

// Mock @unhead/vue. We capture the head factory so tests can read what it
// would emit (title + meta array) without an active unhead context.
let lastHeadFactory = null;
vi.mock('@unhead/vue', () => ({
  injectHead: vi.fn(() => undefined),
  useHead: vi.fn((arg) => {
    lastHeadFactory = typeof arg === 'function' ? arg : () => arg;
  }),
}));

// Mock the loadConfig singletons so tests can vary availableLocales /
// baseLocale per-case. The mock returns getters that read from mutable
// module-level state so changes between tests are picked up.
const mockState = {
  availableLocales: [],
  baseLocale: '',
};
vi.mock('../../src/utils/loadConfig.js', () => ({
  get availableLocales() { return mockState.availableLocales; },
  get baseLocale() { return mockState.baseLocale; },
}));

import { usePageMeta } from '../../src/composables/usePageMeta.js';

function readHead() {
  if (!lastHeadFactory) return { title: '', meta: [], link: [] };
  return lastHeadFactory();
}

describe('usePageMeta', () => {
  function setup(siteOverrides = {}, pageOverrides = {}, options = {}) {
    lastHeadFactory = null;
    mockState.availableLocales = options.availableLocales ?? [];
    mockState.baseLocale = options.baseLocale ?? '';
    const siteData = ref({
      site: { title: 'My Site', description: 'Site description', ...siteOverrides },
    });
    const currentPage = ref(pageOverrides);
    return usePageMeta({ siteData, currentPage, locale: () => options.locale ?? '' });
  }

  beforeEach(() => {
    mockState.availableLocales = [];
    mockState.baseLocale = '';
  });

  describe('pageMetaTitle', () => {
    it('returns site title for home page', () => {
      const { pageMetaTitle } = setup({}, { id: 'home', path: '/' });
      expect(pageMetaTitle.value).toBe('My Site');
    });

    it('returns explicit meta title when set', () => {
      const { pageMetaTitle } = setup({}, { meta: { title: 'Custom Title' } });
      expect(pageMetaTitle.value).toBe('Custom Title');
    });

    it('generates title from path for dynamic pages', () => {
      const { pageMetaTitle } = setup({}, { path: '/about-us' });
      expect(pageMetaTitle.value).toBe('About Us — My Site');
    });

    it('uses special labels for known page IDs', () => {
      const { pageMetaTitle } = setup({}, { id: 'terms' });
      expect(pageMetaTitle.value).toBe('Terms of Service — My Site');
    });

    it('uses special labels for privacy page', () => {
      const { pageMetaTitle } = setup({}, { id: 'privacy' });
      expect(pageMetaTitle.value).toBe('Privacy Policy — My Site');
    });

    it('uses special labels for cookies page', () => {
      const { pageMetaTitle } = setup({}, { id: 'cookies' });
      expect(pageMetaTitle.value).toBe('Cookie Policy — My Site');
    });

    it('converts kebab-case paths to title case', () => {
      const { pageMetaTitle } = setup({}, { path: '/my-awesome-page' });
      expect(pageMetaTitle.value).toBe('My Awesome Page — My Site');
    });

    it('handles nested paths', () => {
      const { pageMetaTitle } = setup({}, { path: '/docs/getting-started' });
      expect(pageMetaTitle.value).toBe('Docs / Getting Started — My Site');
    });
  });

  describe('pageMetaDescription', () => {
    it('returns site description by default', () => {
      const { pageMetaDescription } = setup();
      expect(pageMetaDescription.value).toBe('Site description');
    });

    it('uses explicit page description when set', () => {
      const { pageMetaDescription } = setup({}, { meta: { description: 'Page desc' } });
      expect(pageMetaDescription.value).toBe('Page desc');
    });

    it('ignores whitespace-only descriptions', () => {
      const { pageMetaDescription } = setup({}, { meta: { description: '   ' } });
      expect(pageMetaDescription.value).toBe('Site description');
    });
  });

  describe('draft / noindex meta', () => {
    it('does not emit robots meta for non-draft pages', () => {
      setup({}, { id: 'home', path: '/' });
      const head = readHead();
      const robots = head.meta.find((m) => m.name === 'robots');
      expect(robots).toBeUndefined();
    });

    it('emits noindex,nofollow for site-wide draft', () => {
      setup({ draft: true }, { id: 'home', path: '/' });
      const head = readHead();
      const robots = head.meta.find((m) => m.name === 'robots');
      expect(robots).toBeDefined();
      expect(robots.content).toBe('noindex, nofollow');
    });

    it('emits noindex for page with draft:true', () => {
      setup({}, { id: 'wip', path: '/wip', draft: true });
      const head = readHead();
      const robots = head.meta.find((m) => m.name === 'robots');
      expect(robots).toBeDefined();
    });

    it('emits noindex for page under a draftPaths prefix', () => {
      setup({ draftPaths: ['/blog/2026'] }, { id: 'post', path: '/blog/2026/post-1' });
      const head = readHead();
      const robots = head.meta.find((m) => m.name === 'robots');
      expect(robots).toBeDefined();
    });

    it('page-level draft:false override suppresses noindex', () => {
      setup({ draft: true }, { id: 'public-page', path: '/public', draft: false });
      const head = readHead();
      const robots = head.meta.find((m) => m.name === 'robots');
      expect(robots).toBeUndefined();
    });

    it('exposes isDraft computed', () => {
      const { isDraft } = setup({ draft: true }, { id: 'home', path: '/' });
      expect(isDraft.value).toBe(true);
    });

    it('emits generic title for draft pages so the slug does not leak', () => {
      const { pageMetaTitle } = setup({}, { id: 'wip', path: '/wip', draft: true });
      expect(pageMetaTitle.value).toBe('Draft — My Site');
    });

    it('generic title even when page has explicit meta.title', () => {
      const { pageMetaTitle } = setup(
        {},
        { id: 'wip', path: '/wip', draft: true, meta: { title: 'Top Secret Plan' } },
      );
      expect(pageMetaTitle.value).toBe('Draft — My Site');
      expect(pageMetaTitle.value).not.toContain('Top Secret');
    });

    it('falls back to "Draft" alone when site has no title', () => {
      const { pageMetaTitle } = setup({ title: '' }, { id: 'wip', path: '/wip', draft: true });
      expect(pageMetaTitle.value).toBe('Draft');
    });

    it('suppresses page description on draft pages', () => {
      const { pageMetaDescription } = setup(
        {},
        { id: 'wip', path: '/wip', draft: true, meta: { description: 'Confidential.' } },
      );
      expect(pageMetaDescription.value).toBe('');
    });
  });

  describe('canonical link', () => {
    it('emits <link rel="canonical"> for non-draft pages with site.url', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical).toBeDefined();
      expect(canonical.href).toBe('https://example.com/about');
    });

    it('does NOT emit canonical for draft pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'wip', path: '/wip', draft: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical).toBeUndefined();
    });

    it('claims no URL, and no noindex, for a page whose config failed to load', () => {
      setup(
        { url: 'https://example.com' },
        { id: '', path: '/', meta: {}, loadFailed: true },
        { availableLocales: ['en', 'de'], baseLocale: 'en', locale: 'de' },
      );

      const head = readHead();
      expect(head.link).toEqual([]);
      expect(head.meta.find((m) => m.property === 'og:url')).toBeUndefined();
      expect(head.meta.find((m) => m.name === 'robots')).toBeUndefined();
    });

    it('does NOT emit canonical when site.url is missing', () => {
      setup(
        {},
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical).toBeUndefined();
    });

    it('non-base locale produces /{locale}/path canonical', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en', 'de'], baseLocale: 'en', locale: 'de' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical.href).toBe('https://example.com/de/about');
    });

    it('base locale on home page emits root canonical', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'home', path: '/' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical.href).toBe('https://example.com/');
    });

    it('emits a trailing-slash canonical when site.trailingSlash is true', () => {
      setup(
        { url: 'https://example.com', trailingSlash: true },
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical.href).toBe('https://example.com/about/');
    });
  });

  describe('hreflang alternates', () => {
    it('does NOT emit hreflang for single-locale sites', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const hreflangs = head.link.filter((l) => l.rel === 'alternate');
      expect(hreflangs).toEqual([]);
    });

    it('emits one hreflang per available locale + x-default for multi-locale', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en', 'de', 'fr'], baseLocale: 'en' },
      );
      const head = readHead();
      const hreflangs = head.link.filter((l) => l.rel === 'alternate');
      const codes = hreflangs.map((h) => h.hreflang).sort();
      expect(codes).toEqual(['de', 'en', 'fr', 'x-default']);
      const en = hreflangs.find((h) => h.hreflang === 'en');
      const de = hreflangs.find((h) => h.hreflang === 'de');
      const xdef = hreflangs.find((h) => h.hreflang === 'x-default');
      expect(en.href).toBe('https://example.com/about');
      expect(de.href).toBe('https://example.com/de/about');
      expect(xdef.href).toBe('https://example.com/about');
    });

    it('does NOT emit hreflang for draft pages even on multi-locale sites', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'wip', path: '/wip', draft: true },
        { availableLocales: ['en', 'de'], baseLocale: 'en' },
      );
      const head = readHead();
      const hreflangs = head.link.filter((l) => l.rel === 'alternate');
      expect(hreflangs).toEqual([]);
    });

    it('does NOT emit hreflang when site.url is missing', () => {
      setup(
        {},
        { id: 'about', path: '/about' },
        { availableLocales: ['en', 'de'], baseLocale: 'en' },
      );
      const head = readHead();
      const hreflangs = head.link.filter((l) => l.rel === 'alternate');
      expect(hreflangs).toEqual([]);
    });
  });

  describe('Open Graph + Twitter Card meta', () => {
    it('emits og:title + twitter:title + og:description + twitter:description for non-draft pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.property === 'og:title')).toBeDefined();
      expect(head.meta.find((m) => m.property === 'og:description')).toBeDefined();
      expect(head.meta.find((m) => m.name === 'twitter:title')).toBeDefined();
      expect(head.meta.find((m) => m.name === 'twitter:description')).toBeDefined();
      expect(head.meta.find((m) => m.name === 'twitter:card').content).toBe('summary_large_image');
    });

    it('emits og:url matching the canonical URL', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const ogUrl = head.meta.find((m) => m.property === 'og:url');
      expect(ogUrl.content).toBe('https://example.com/about');
    });

    it('emits og:site_name from site title', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'home', path: '/' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const ogSite = head.meta.find((m) => m.property === 'og:site_name');
      expect(ogSite.content).toBe('My Site');
    });

    it('falls back to /og-image.jpg absolutized via siteUrl', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'home', path: '/' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const ogImage = head.meta.find((m) => m.property === 'og:image');
      expect(ogImage.content).toBe('https://example.com/og-image.jpg');
    });

    it('uses page.meta.image when set (highest priority)', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about', meta: { image: '/img/about-card.jpg' } },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const ogImage = head.meta.find((m) => m.property === 'og:image');
      expect(ogImage.content).toBe('https://example.com/img/about-card.jpg');
    });

    it('does NOT emit OG/Twitter meta for draft pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'wip', path: '/wip', draft: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.property === 'og:title')).toBeUndefined();
      expect(head.meta.find((m) => m.name === 'twitter:title')).toBeUndefined();
      expect(head.meta.find((m) => m.property === 'og:url')).toBeUndefined();
    });

    it('respects per-page ogType (e.g. article)', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'post', path: '/blog/post-1', meta: { ogType: 'article' } },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const ogType = head.meta.find((m) => m.property === 'og:type');
      expect(ogType.content).toBe('article');
    });
  });

  describe('WebSite data', () => {
    const LOCALES = { availableLocales: ['de', 'en'], baseLocale: 'en' };
    const webSite = (site, page, options = LOCALES) => {
      setup({ url: 'https://example.com', ...site }, page, options);
      const found = readHead().script.map((s) => JSON.parse(s.innerHTML)).filter((b) => b['@type'] === 'WebSite');
      expect(found.length).toBeLessThan(2);
      return found[0];
    };

    it('is on the home page of the base locale', () => {
      expect(webSite({}, { id: 'home', path: '/' })).toMatchObject({ name: 'My Site', url: 'https://example.com/' });
      expect(webSite({ alternateName: 'MS' }, { id: 'home', path: '/' }, { ...LOCALES, locale: 'en' }).alternateName).toBe('MS');
    });

    it('is nowhere else', () => {
      expect(webSite({}, { id: 'about', path: '/about' })).toBeUndefined();
      expect(webSite({}, { id: 'home', path: '/' }, { ...LOCALES, locale: 'de' })).toBeUndefined();
      expect(webSite({}, { id: 'home', path: '/', draft: true })).toBeUndefined();
      expect(webSite({}, { id: 'x', path: '/', isNotFound: true })).toBeUndefined();
      expect(webSite({}, { id: 'home', path: '/', loadFailed: true })).toBeUndefined();
      expect(webSite({ url: '' }, { id: 'home', path: '/' })).toBeUndefined();
    });
  });

  describe('404 / NotFound handling', () => {
    it('emits "Page not found — {site}" title for not-found pages', () => {
      const { pageMetaTitle } = setup(
        {},
        { id: '__not_found__', path: '/missing', isNotFound: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      expect(pageMetaTitle.value).toBe('Page not found — My Site');
    });

    it('falls back to "Page not found" alone when site has no title', () => {
      const { pageMetaTitle } = setup(
        { title: '' },
        { id: '__not_found__', path: '/missing', isNotFound: true },
      );
      expect(pageMetaTitle.value).toBe('Page not found');
    });

    it('suppresses meta description on 404 pages', () => {
      const { pageMetaDescription } = setup(
        {},
        { id: '__not_found__', path: '/missing', isNotFound: true },
      );
      expect(pageMetaDescription.value).toBe('');
    });

    it('emits noindex on 404 pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: '__not_found__', path: '/missing', isNotFound: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const robots = head.meta.find((m) => m.name === 'robots');
      expect(robots).toBeDefined();
      expect(robots.content).toBe('noindex, nofollow');
    });

    it('does NOT emit canonical for 404 pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: '__not_found__', path: '/missing', isNotFound: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const canonical = head.link.find((l) => l.rel === 'canonical');
      expect(canonical).toBeUndefined();
    });

    it('does NOT emit hreflang for 404 pages even on multi-locale sites', () => {
      setup(
        { url: 'https://example.com' },
        { id: '__not_found__', path: '/missing', isNotFound: true },
        { availableLocales: ['en', 'de'], baseLocale: 'en' },
      );
      const head = readHead();
      const hreflangs = head.link.filter((l) => l.rel === 'alternate');
      expect(hreflangs).toEqual([]);
    });

    it('does NOT emit OG/Twitter meta for 404 pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: '__not_found__', path: '/missing', isNotFound: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.property === 'og:title')).toBeUndefined();
      expect(head.meta.find((m) => m.name === 'twitter:title')).toBeUndefined();
    });

    it('exposes isNotFound computed', () => {
      const { isNotFound } = setup(
        {},
        { id: '__not_found__', path: '/missing', isNotFound: true },
      );
      expect(isNotFound.value).toBe(true);
    });
  });

  describe('JSON-LD structured data', () => {
    it('emits a <script> for a page-level jsonld block', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about', jsonld: { '@type': 'AboutPage', name: 'About Us' } },
      );
      const head = readHead();
      const authored = head.script.filter((s) => {
        try { return JSON.parse(s.innerHTML)['@type'] !== 'BreadcrumbList'; } catch { return true; }
      });
      expect(authored).toHaveLength(1);
      expect(authored[0].type).toBe('application/ld+json');
      const parsed = JSON.parse(authored[0].innerHTML);
      expect(parsed['@type']).toBe('AboutPage');
      expect(parsed['@context']).toBe('https://schema.org');
    });

    it('emits site + page jsonld blocks (page after site)', () => {
      setup(
        { url: 'https://example.com', jsonld: { '@type': 'WebSite' } },
        { id: 'about', path: '/about', jsonld: { '@type': 'AboutPage' } },
      );
      const head = readHead();
      const authored = head.script.filter((s) => {
        try { return JSON.parse(s.innerHTML)['@type'] !== 'BreadcrumbList'; } catch { return true; }
      });
      expect(authored).toHaveLength(2);
      expect(JSON.parse(authored[0].innerHTML)['@type']).toBe('WebSite');
      expect(JSON.parse(authored[1].innerHTML)['@type']).toBe('AboutPage');
    });

    it('emits no JSON-LD on draft pages', () => {
      setup(
        { url: 'https://example.com', jsonld: { '@type': 'WebSite' } },
        { id: 'wip', path: '/wip', draft: true, jsonld: { '@type': 'Article' } },
      );
      const head = readHead();
      expect(head.script).toEqual([]);
    });

    it('emits no JSON-LD on 404 pages', () => {
      setup(
        { url: 'https://example.com', jsonld: { '@type': 'WebSite' } },
        { id: '__not_found__', path: '/missing', isNotFound: true },
      );
      const head = readHead();
      expect(head.script).toEqual([]);
    });
  });

  describe('auto-generated breadcrumb JSON-LD', () => {
    function findBreadcrumb(head) {
      return head.script.find((s) => {
        try {
          return JSON.parse(s.innerHTML)['@type'] === 'BreadcrumbList';
        } catch {
          return false;
        }
      });
    }

    it('emits a BreadcrumbList for non-home, non-draft pages with site.url', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const bc = findBreadcrumb(readHead());
      expect(bc).toBeDefined();
      const list = JSON.parse(bc.innerHTML);
      expect(list.itemListElement).toHaveLength(2);
      expect(list.itemListElement[0].name).toBe('Home');
      expect(list.itemListElement[1].name).toBe('About');
    });

    it('does NOT emit breadcrumbs on the home page', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'home', path: '/' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      expect(findBreadcrumb(readHead())).toBeUndefined();
    });

    it('does NOT emit breadcrumbs on draft pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'wip', path: '/wip', draft: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      expect(findBreadcrumb(readHead())).toBeUndefined();
    });

    it('does NOT emit breadcrumbs on 404 pages', () => {
      setup(
        { url: 'https://example.com' },
        { id: '__not_found__', path: '/missing', isNotFound: true },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      expect(findBreadcrumb(readHead())).toBeUndefined();
    });

    it('does NOT emit breadcrumbs when site.url is missing', () => {
      setup(
        {},
        { id: 'about', path: '/about' },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      expect(findBreadcrumb(readHead())).toBeUndefined();
    });

    it('respects per-page meta.breadcrumbs:false opt-out', () => {
      setup(
        { url: 'https://example.com' },
        { id: 'about', path: '/about', meta: { breadcrumbs: false } },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      expect(findBreadcrumb(readHead())).toBeUndefined();
    });

    it('appends breadcrumb AFTER author-supplied jsonld blocks', () => {
      setup(
        { url: 'https://example.com', jsonld: { '@type': 'WebSite' } },
        {
          id: 'about',
          path: '/about',
          jsonld: { '@type': 'AboutPage' },
        },
        { availableLocales: ['en'], baseLocale: 'en' },
      );
      const head = readHead();
      const types = head.script.map((s) => JSON.parse(s.innerHTML)['@type']);
      expect(types).toEqual(['WebSite', 'AboutPage', 'BreadcrumbList']);
    });
  });

  describe('site-verification meta tags', () => {
    it('emits google-site-verification when set', () => {
      setup(
        { siteVerification: { google: 'abc123token' } },
        { id: 'home', path: '/' },
      );
      const head = readHead();
      const tag = head.meta.find((m) => m.name === 'google-site-verification');
      expect(tag).toBeDefined();
      expect(tag.content).toBe('abc123token');
    });

    it('emits multiple platform tags simultaneously', () => {
      setup(
        {
          siteVerification: {
            google: 'g-token',
            bing: 'b-token',
            pinterest: 'p-token',
          },
        },
        { id: 'home', path: '/' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.name === 'google-site-verification').content).toBe('g-token');
      expect(head.meta.find((m) => m.name === 'msvalidate.01').content).toBe('b-token');
      expect(head.meta.find((m) => m.name === 'p:domain_verify').content).toBe('p-token');
    });

    it('ignores unknown platforms', () => {
      setup(
        { siteVerification: { madeUpService: 'token' } },
        { id: 'home', path: '/' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.name === 'madeUpService')).toBeUndefined();
    });

    it('skips empty / whitespace-only tokens', () => {
      setup(
        { siteVerification: { google: '   ', bing: '' } },
        { id: 'home', path: '/' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.name === 'google-site-verification')).toBeUndefined();
      expect(head.meta.find((m) => m.name === 'msvalidate.01')).toBeUndefined();
    });

    it('ignores non-string token values', () => {
      setup(
        { siteVerification: { google: 42, bing: null } },
        { id: 'home', path: '/' },
      );
      const head = readHead();
      expect(head.meta.find((m) => m.name === 'google-site-verification')).toBeUndefined();
      expect(head.meta.find((m) => m.name === 'msvalidate.01')).toBeUndefined();
    });
  });
});
