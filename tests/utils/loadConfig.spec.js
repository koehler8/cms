import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cloneConfig, mergeConfigTrees, createConfigLoader, trimConfigToPage, resolvePageIdForRoute, isSsgBuild } from '../../src/utils/loadConfig.js';

describe('cloneConfig', () => {
  it('deep-clones objects', () => {
    const original = { a: { b: 1 } };
    const cloned = cloneConfig(original);
    expect(cloned).toEqual(original);
    expect(cloned).not.toBe(original);
    expect(cloned.a).not.toBe(original.a);
  });

  it('deep-clones arrays', () => {
    const original = [{ a: 1 }, { b: 2 }];
    const cloned = cloneConfig(original);
    expect(cloned).toEqual(original);
    expect(cloned[0]).not.toBe(original[0]);
  });

  it('returns primitives as-is', () => {
    expect(cloneConfig(42)).toBe(42);
    expect(cloneConfig('hello')).toBe('hello');
    expect(cloneConfig(null)).toBeNull();
    expect(cloneConfig(undefined)).toBeUndefined();
  });
});

describe('trimConfigToPage', () => {
  const full = () => ({
    site: { title: 'X', trimInitialState: true },
    shared: { content: { header: {} } },
    pages: {
      home: { path: '/', content: { a: 1 } },
      about: { path: '/about', content: { b: 2 } },
      contact: { path: '/contact', content: { c: 3 } },
    },
  });

  it('passes site and shared through BY REFERENCE, not by copy', () => {
    // Load-bearing for initialStateTrim: the site trim composes on top of this
    // output, and a well-meaning "deep-clone shared for safety" change here
    // would silently duplicate the whole shared tree once per prerendered
    // route — hundreds to thousands of times per build.
    const source = full();
    const trimmed = trimConfigToPage(source, 'about');
    expect(trimmed.shared).toBe(source.shared);
    expect(trimmed.site).toBe(source.site);
    expect(trimmed).not.toBe(source);
    expect(source.pagesPartial).toBeUndefined();
  });

  it('reduces pages to the named page, preserves site+shared, and marks it partial', () => {
    const trimmed = trimConfigToPage(full(), 'about');
    expect(Object.keys(trimmed.pages)).toEqual(['about']);
    expect(trimmed.pages.about).toEqual({ path: '/about', content: { b: 2 } });
    expect(trimmed.pagesPartial).toBe(true);
    expect(trimmed.site).toEqual({ title: 'X', trimInitialState: true });
    expect(trimmed.shared).toEqual({ content: { header: {} } });
  });

  it('does not mutate the source config', () => {
    const src = full();
    trimConfigToPage(src, 'about');
    expect(Object.keys(src.pages)).toEqual(['home', 'about', 'contact']);
    expect(src.pagesPartial).toBeUndefined();
  });

  it('returns the config untouched when the page id is absent (safe no-op)', () => {
    const src = full();
    expect(trimConfigToPage(src, 'nope')).toBe(src);
    expect(trimConfigToPage(src, '')).toBe(src);
    expect(trimConfigToPage(src, undefined)).toBe(src);
  });

  it('returns non-config / page-less inputs unchanged', () => {
    expect(trimConfigToPage(null, 'home')).toBeNull();
    expect(trimConfigToPage(['a'], 'home')).toEqual(['a']);
    const noPages = { site: {} };
    expect(trimConfigToPage(noPages, 'home')).toBe(noPages);
  });
});

describe('resolvePageIdForRoute', () => {
  const config = {
    pages: {
      home: { path: '/' },
      about: { path: '/about' },
      contact: { path: '/contact' },
      guide: { path: '/resources/guide' },
    },
  };

  it('matches a base-locale content path (incl. nested)', () => {
    expect(resolvePageIdForRoute(config, '/about')).toBe('about');
    expect(resolvePageIdForRoute(config, '/resources/guide')).toBe('guide');
  });

  it('matches the home route', () => {
    expect(resolvePageIdForRoute(config, '/')).toBe('home');
  });

  it('normalizes trailing / duplicate slashes', () => {
    expect(resolvePageIdForRoute(config, '/about/')).toBe('about');
    expect(resolvePageIdForRoute(config, '//about')).toBe('about');
  });

  it('strips a non-base locale prefix before matching', () => {
    expect(resolvePageIdForRoute(config, '/es/about', 'es')).toBe('about');
    expect(resolvePageIdForRoute(config, '/es', 'es')).toBe('home'); // locale root → home
    expect(resolvePageIdForRoute(config, '/es/resources/guide', 'es')).toBe('guide');
  });

  it('returns null for unknown / 404 / admin routes (keep full config)', () => {
    expect(resolvePageIdForRoute(config, '/nope')).toBeNull();
    expect(resolvePageIdForRoute(config, '/admin')).toBeNull();
    expect(resolvePageIdForRoute(config, '')).toBeNull();
    expect(resolvePageIdForRoute(config, null)).toBeNull();
  });

  it('returns null when ambiguous (multiple path-less pages both default to "/")', () => {
    const ambiguous = { pages: { home: {}, splash: {} } };
    expect(resolvePageIdForRoute(ambiguous, '/')).toBeNull();
  });

  it('treats a single path-less page as the "/" match', () => {
    const cfg = { pages: { home: {}, about: { path: '/about' } } };
    expect(resolvePageIdForRoute(cfg, '/')).toBe('home');
  });

  it('does not let a custom path-less 404 page collide with home at "/"', () => {
    // A site shipping pages/404.json (path-less) must still trim its home page:
    // the 404 is served at /404, never /, so "/" resolves unambiguously to home.
    const cfg = { pages: { home: { path: '/' }, '404': {}, about: { path: '/about' } } };
    expect(resolvePageIdForRoute(cfg, '/')).toBe('home');
  });

  it('maps the SSG /404 route to a custom path-less 404 page (incl. locale prefix)', () => {
    const cfg = { pages: { home: { path: '/' }, '404': {}, about: { path: '/about' } } };
    expect(resolvePageIdForRoute(cfg, '/404')).toBe('404');
    expect(resolvePageIdForRoute(cfg, '/404/')).toBe('404');
    expect(resolvePageIdForRoute(cfg, '/es/404', 'es')).toBe('404');
  });

  it('leaves /404 unmatched when the site has no custom 404 page (safe no-op)', () => {
    const cfg = { pages: { home: { path: '/' }, about: { path: '/about' } } };
    expect(resolvePageIdForRoute(cfg, '/404')).toBeNull();
  });
});

describe('mergeConfigTrees', () => {
  it('deep-merges nested objects', () => {
    const target = { a: { b: 1, c: 2 } };
    const source = { a: { c: 3, d: 4 } };
    const result = mergeConfigTrees(target, source);
    expect(result).toEqual({ a: { b: 1, c: 3, d: 4 } });
  });

  it('merges arrays by index', () => {
    const target = [{ a: 1 }, { b: 2 }];
    const source = [{ a: 10 }];
    const result = mergeConfigTrees(target, source);
    expect(result[0]).toEqual({ a: 10 });
    expect(result[1]).toEqual({ b: 2 });
  });

  it('skips empty values with skipEmpty: true (default)', () => {
    const target = { a: 'original', b: 'keep' };
    const source = { a: '', b: null };
    const result = mergeConfigTrees(target, source);
    expect(result.a).toBe('original');
    expect(result.b).toBe('keep');
  });

  it('preserves empty values with skipEmpty: false', () => {
    const target = { a: 'original' };
    const source = { a: '' };
    const result = mergeConfigTrees(target, source, { skipEmpty: false });
    expect(result.a).toBe('');
  });

  it('skips empty arrays when skipEmpty is true', () => {
    const target = { items: ['a', 'b'] };
    const source = { items: [] };
    const result = mergeConfigTrees(target, source);
    expect(result.items).toEqual(['a', 'b']);
  });

  it('skips empty objects when skipEmpty is true', () => {
    const target = { meta: { title: 'Hello' } };
    const source = { meta: {} };
    const result = mergeConfigTrees(target, source);
    expect(result.meta).toEqual({ title: 'Hello' });
  });

  it('clones target when cloneTarget is true', () => {
    const target = { a: { b: 1 } };
    const source = { a: { c: 2 } };
    const result = mergeConfigTrees(target, source, { cloneTarget: true });
    expect(result.a).toEqual({ b: 1, c: 2 });
    expect(target.a).toEqual({ b: 1 }); // original unchanged
  });

  it('source overwrites target on type mismatch', () => {
    const target = { a: 'string' };
    const source = { a: { nested: true } };
    const result = mergeConfigTrees(target, source);
    expect(result.a).toEqual({ nested: true });
  });

  it('handles source being a primitive (replaces target)', () => {
    const result = mergeConfigTrees({ a: 1 }, 'replaced');
    expect(result).toBe('replaced');
  });

  it('adds new keys from source', () => {
    const result = mergeConfigTrees({ a: 1 }, { b: 2 });
    expect(result).toEqual({ a: 1, b: 2 });
  });
});

describe('createConfigLoader', () => {
  function makeModules(files) {
    const modules = {};
    for (const [path, data] of Object.entries(files)) {
      modules[path] = () => Promise.resolve({ default: data });
    }
    return modules;
  }

  it('loads site.json and shared.json from content/en/', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test Site' },
      '/site/content/en/shared.json': { 'footer.text': 'Footer' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData();
    expect(config.site).toEqual({ title: 'Test Site' });
    expect(config.shared).toEqual({ footer: { text: 'Footer' } });
  });

  it('loads page configs from content/en/pages/', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/en/pages/home.json': { title: 'Home', components: [] },
      '/site/content/en/pages/about.json': { title: 'About', components: [] },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData();
    expect(config.pages.home).toEqual({ title: 'Home', components: [] });
    expect(config.pages.about).toEqual({ title: 'About', components: [] });
  });

  it('defaults shared to empty object when missing', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData();
    expect(config.shared).toEqual({});
  });

  it('throws when site.json is not found', async () => {
    const loader = createConfigLoader({});
    await expect(loader.loadConfigData()).rejects.toThrow('Config file not found');
  });

  it('merges locale overrides from split locale directory', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'English Site' },
      '/site/content/es/site.json': { title: 'Sitio Español' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData({ locale: 'es' });
    expect(config.site.title).toBe('Sitio Español');
  });

  it('falls back to base locale for keys not overridden', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'English Site', url: 'https://example.com' },
      '/site/content/en/shared.json': { 'footer.text': 'English footer' },
      '/site/content/de/site.json': { title: 'Deutsche Seite' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData({ locale: 'de' });
    expect(config.site.title).toBe('Deutsche Seite');
    expect(config.site.url).toBe('https://example.com');
    expect(config.shared).toEqual({ footer: { text: 'English footer' } });
  });

  it('normalizes locale to lowercase', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/fr/site.json': { title: 'Test FR' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData({ locale: 'FR' });
    expect(config.site.title).toBe('Test FR');
  });

  it('inflates flat dot-notation keys in content files', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/en/pages/home.json': {
        'content.hero.title': 'Welcome',
        'content.hero.subtitle': 'Hello world',
        'components[0].name': 'Hero',
      },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData();
    expect(config.pages.home.content.hero.title).toBe('Welcome');
    expect(config.pages.home.content.hero.subtitle).toBe('Hello world');
    expect(config.pages.home.components[0].name).toBe('Hero');
  });

  it('normalizes component entries (enabled defaults, trimming)', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/en/pages/home.json': {
        'components[0].name': ' Hero ',
        'components[0].configKey': ' hero ',
        'components[0].source': ' ext ',
        'components[1].name': 'Footer',
        'components[1].enabled': false,
      },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData({ locale: 'en' });
    const components = config.pages.home.components;
    expect(components[0].name).toBe('Hero');
    expect(components[0].configKey).toBe('hero');
    expect(components[0].source).toBe('ext');
    expect(components[0].enabled).toBe(true);
    expect(components[1].enabled).toBe(false);
  });

  it('accepts locale as a string shorthand', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/de/site.json': { title: 'Test DE' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData('de');
    expect(config.site.title).toBe('Test DE');
  });

  it('accepts locale as an array (takes first valid)', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/ja/site.json': { title: 'Test JA' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData([null, '', 'ja']);
    expect(config.site.title).toBe('Test JA');
  });

  it('defaults baseLocale to en when content.config.json is missing', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': {},
      '/site/content/en/site.json': { title: 'Default Base' },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData();
    expect(config.site.title).toBe('Default Base');
  });

  it('merges locale page overrides on top of base pages', async () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/en/pages/home.json': {
        'content.hero.title': 'Welcome',
        'content.hero.cta': 'Sign Up',
      },
      '/site/content/fr/pages/home.json': {
        'content.hero.title': 'Bienvenue',
      },
    });
    const loader = createConfigLoader(modules);
    const config = await loader.loadConfigData({ locale: 'fr' });
    expect(config.pages.home.content.hero.title).toBe('Bienvenue');
    expect(config.pages.home.content.hero.cta).toBe('Sign Up');
  });

  it('discovers available locales from allModules keys', () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
      '/site/content/en/pages/home.json': { 'content.title': 'Home' },
      '/site/content/de/site.json': { title: 'Test DE' },
      '/site/content/ja/pages/home.json': { 'content.title': 'ホーム' },
    });
    const loader = createConfigLoader(modules);
    expect(loader.availableLocales).toEqual(['de', 'en', 'ja']);
  });

  it('returns only en for English-only sites', () => {
    const modules = makeModules({
      '/site/content/content.config.json': { baseLocale: 'en' },
      '/site/content/en/site.json': { title: 'Test' },
    });
    const loader = createConfigLoader(modules);
    expect(loader.availableLocales).toEqual(['en']);
  });
});

describe('createConfigLoader memoisation (SSG builds only)', () => {
  function countingModules(files) {
    const calls = { count: 0 };
    const modules = {};
    for (const [path, data] of Object.entries(files)) {
      modules[path] = () => {
        calls.count += 1;
        return Promise.resolve({ default: data });
      };
    }
    return { modules, calls };
  }

  const FILES = {
    '/site/content/content.config.json': { baseLocale: 'en' },
    '/site/content/en/site.json': { title: 'English', 'nav[0].label': 'Home' },
    '/site/content/en/shared.json': { 'footer.text': 'Footer', 'pieces[0].slug': 'a', 'pieces[0].title': 'A' },
    '/site/content/en/pages/home.json': { 'components[0]': 'Hero', 'content.hero.title': 'Hi' },
    '/site/content/en/pages/about.json': { path: '/about', 'components[0].name': ' Text ' },
    '/site/content/de/site.json': { title: 'Deutsch' },
    '/site/content/de/shared.json': { 'pieces[0].title': 'A (de)' },
    '/site/content/de/pages/home.json': { 'content.hero.title': 'Hallo' },
  };

  const REQUESTS = [undefined, 'en', 'de', 'DE', { locale: 'de' }, ['', 'de'], 'fr'];

  it('returns exactly what the uncached loader returns, for every kind of request', async () => {
    const plain = createConfigLoader(countingModules(FILES).modules, { memoize: false });
    const cached = createConfigLoader(countingModules(FILES).modules, { memoize: true });
    for (const request of REQUESTS) {
      const expected = await plain.loadConfigData(request);
      // twice: a miss, then a hit
      expect(await cached.loadConfigData(request)).toEqual(expected);
      expect(await cached.loadConfigData(request)).toEqual(expected);
    }
  });

  it('keeps no locale apart from the base locale named explicitly', async () => {
    const cached = createConfigLoader(countingModules(FILES).modules, { memoize: true });
    const unnamed = await cached.loadConfigData();
    const named = await cached.loadConfigData('en');
    // only the explicit base locale gets component normalisation
    expect(unnamed.pages.home.components).toEqual(['Hero']);
    expect(named.pages.about.components).toEqual([{ name: 'Text', enabled: true }]);
    expect(unnamed.pages.about.components).toEqual([{ name: ' Text ' }]);
  });

  it('assembles each locale once, however many pages ask', async () => {
    const { modules, calls } = countingModules(FILES);
    const cached = createConfigLoader(modules, { memoize: true });
    await cached.loadConfigData('de');
    const afterFirst = calls.count;
    await Promise.all(Array.from({ length: 5 }, () => cached.loadConfigData('de')));
    expect(calls.count).toBe(afterFirst);
  });

  it('hands every caller its own copy: mutating one result does not reach the next', async () => {
    const cached = createConfigLoader(countingModules(FILES).modules, { memoize: true });
    for (const request of [undefined, 'en', 'de']) {
      const first = await cached.loadConfigData(request);
      const pristine = cloneConfig(first);
      first.site.title = 'mutated';
      first.shared.pieces[0].title = 'mutated';
      first.shared.pieces.push({ slug: 'extra' });
      delete first.pages.home;
      first.pages.about.components.length = 0;
      const second = await cached.loadConfigData(request);
      expect(second).toEqual(pristine);
      expect(second).not.toBe(first);
    }
  });

  it('does not keep a failed load', async () => {
    let fail = true;
    const modules = {
      '/site/content/content.config.json': () => Promise.resolve({ default: { baseLocale: 'en' } }),
      '/site/content/en/site.json': () => (fail
        ? Promise.reject(new Error('boom'))
        : Promise.resolve({ default: { title: 'Back' } })),
    };
    const cached = createConfigLoader(modules, { memoize: true });
    await expect(cached.loadConfigData()).rejects.toThrow('boom');
    fail = false;
    expect((await cached.loadConfigData()).site.title).toBe('Back');
  });

  it('re-reads content on every call when not memoising', async () => {
    const { modules, calls } = countingModules(FILES);
    const plain = createConfigLoader(modules, { memoize: false });
    await plain.loadConfigData('de');
    const perCall = calls.count;
    await plain.loadConfigData('de');
    expect(calls.count).toBe(perCall * 2);
  });

  describe('default: memoise only inside vite-ssg build', () => {
    const savedFlag = process.env.VITE_SSG;
    const restore = () => {
      vi.unstubAllEnvs();
      if (savedFlag === undefined) delete process.env.VITE_SSG;
      else process.env.VITE_SSG = savedFlag;
    };

    it('does not cache in the browser bundle or in tests', async () => {
      try {
        delete process.env.VITE_SSG;
        vi.stubEnv('SSR', false);
        expect(isSsgBuild()).toBe(false);
        process.env.VITE_SSG = 'true';
        // the client bundle never caches, even if the flag leaks into it
        expect(isSsgBuild()).toBe(false);
        const { modules, calls } = countingModules(FILES);
        const loader = createConfigLoader(modules);
        await loader.loadConfigData('de');
        const perCall = calls.count;
        await loader.loadConfigData('de');
        expect(calls.count).toBe(perCall * 2);
      } finally {
        restore();
      }
    });

    it('does not cache in vite dev SSR (no VITE_SSG flag)', async () => {
      try {
        delete process.env.VITE_SSG;
        vi.stubEnv('SSR', true);
        expect(isSsgBuild()).toBe(false);
        const { modules, calls } = countingModules(FILES);
        const loader = createConfigLoader(modules);
        await loader.loadConfigData('de');
        const perCall = calls.count;
        await loader.loadConfigData('de');
        expect(calls.count).toBe(perCall * 2);
      } finally {
        restore();
      }
    });

    it('caches in the server bundle during vite-ssg build', async () => {
      try {
        process.env.VITE_SSG = 'true';
        vi.stubEnv('SSR', true);
        expect(isSsgBuild()).toBe(true);
        const { modules, calls } = countingModules(FILES);
        const loader = createConfigLoader(modules);
        await loader.loadConfigData('de');
        const perCall = calls.count;
        await loader.loadConfigData('de');
        expect(calls.count).toBe(perCall);
      } finally {
        restore();
      }
    });
  });
});
