import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';

import { usePageConfig } from '../../src/composables/usePageConfig.js';
import {
  setConfigLoader,
  primeConfigSync,
  peekConfigSync,
} from '../../src/utils/loadConfig.js';

// A minimal object shaped like loadConfigData's output.
function makeConfig(componentNames, { headline = 'Hello' } = {}) {
  return {
    site: {},
    shared: { content: {} },
    pages: {
      home: {
        path: '/',
        components: componentNames.map((name) => ({ name, enabled: true })),
        content: { hero: { headline } },
        meta: {},
      },
    },
  };
}

// Mount a tiny component that runs usePageConfig and exposes its refs on vm.
function mountPage(props = {}) {
  const Harness = defineComponent({
    props: {
      pagePath: { type: String, default: '/' },
      locale: { type: String, default: null },
    },
    setup(p) {
      const api = usePageConfig({
        pagePath: () => p.pagePath,
        locale: () => p.locale,
      });
      return { ...api };
    },
    render() {
      return h('div');
    },
  });
  return mount(Harness, { props });
}

describe('usePageConfig — synchronous first render (white-flash fix)', () => {
  let loaderSpy;

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* no-op */ }
    loaderSpy = vi.fn();
    // setConfigLoader also clears the sync cache between tests.
    setConfigLoader({ loadConfigData: loaderSpy, availableLocales: ['en'], baseLocale: 'en' });
  });

  afterEach(() => {
    try { localStorage.clear(); } catch { /* no-op */ }
  });

  it('renders content synchronously from a primed cache without awaiting the loader', () => {
    primeConfigSync(undefined, makeConfig(['Hero', 'Footer']));

    const wrapper = mountPage();

    // Populated on the very first (synchronous) render — no flush, no await.
    // This is the fix: the first client render reproduces the prerendered DOM
    // instead of an empty <main>, so there is no paint -> blank -> paint flash.
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero', 'Footer']);
    expect(wrapper.vm.pageContent.hero.headline).toBe('Hello');
    // The async loader must not be touched on a cache hit.
    expect(loaderSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('primes under a NON-DEFAULT locale key, not just the base locale', () => {
    // The gap that let the client-route bug ship. Every existing case here primes
    // with `undefined` (the base locale), where the cache key is 'default' and
    // happens to match what a route-blind client computes. On a locale-prefixed
    // route the SSG stamps the real locale, the client computed 'default', the two
    // never matched, and the embedded payload was discarded in favour of a
    // full config re-fetch on the critical path — silently, because nothing here
    // exercised a non-default key.
    setConfigLoader({ loadConfigData: loaderSpy, availableLocales: ['en', 'th'], baseLocale: 'en' });
    primeConfigSync('th', makeConfig(['Hero', 'Footer'], { headline: 'สวัสดี' }));

    const wrapper = mountPage({ locale: 'th' });

    // Synchronous, from the payload — never a blank first render.
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero', 'Footer']);
    expect(wrapper.vm.pageContent.hero.headline).toBe('สวัสดี');
    expect(loaderSpy).not.toHaveBeenCalled();
    expect(peekConfigSync('th')).toBeTruthy();

    wrapper.unmount();
  });

  it('falls back to the async loader (empty first render) on a cache miss', async () => {
    loaderSpy.mockResolvedValue(makeConfig(['Hero']));

    const wrapper = mountPage();

    // Previous behavior is preserved as the fallback: first render is empty
    // until the async load resolves.
    expect(wrapper.vm.componentKeys).toEqual([]);
    expect(loaderSpy).toHaveBeenCalledTimes(1);

    await flushPromises();
    await nextTick();

    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);

    wrapper.unmount();
  });

  it('preserves a saved-locale switch via a soft post-render reconcile (no blank-out)', async () => {
    // The server rendered the base locale (no localStorage on the server).
    primeConfigSync(undefined, makeConfig(['Hero'], { headline: 'Hello' }));
    // A returning visitor previously chose "de".
    localStorage.setItem('cms_locale', 'de');
    loaderSpy.mockResolvedValue(makeConfig(['Hero', 'LocaleBanner'], { headline: 'Hallo' }));

    const wrapper = mountPage();

    // First paint still matches the server (base, non-empty — never blanks).
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);

    // The saved locale is reconciled after the first render.
    await flushPromises();
    await nextTick();
    expect(loaderSpy).toHaveBeenCalled();
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero', 'LocaleBanner']);
    expect(wrapper.vm.pageContent.hero.headline).toBe('Hallo');

    wrapper.unmount();
  });

  it('does not reconcile when no locale is stored (pure synchronous render)', async () => {
    primeConfigSync(undefined, makeConfig(['Hero']));

    const wrapper = mountPage();
    await flushPromises();

    // No stored locale → no soft reload; the loader is never called.
    expect(loaderSpy).not.toHaveBeenCalled();
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);

    wrapper.unmount();
  });
});

describe('usePageConfig — trimmed (partial) embedded config', () => {
  let loaderSpy;

  const fullTwoPage = () => ({
    site: {},
    shared: { content: {} },
    pages: {
      home: { path: '/', components: [{ name: 'Hero', enabled: true }], content: {}, meta: {} },
      about: { path: '/about', components: [{ name: 'AboutBody', enabled: true }], content: {}, meta: {} },
    },
  });

  // What the server embeds when site.trimInitialState is on for the home route:
  // site + shared + only the home page, flagged partial.
  const partialHome = () => {
    const cfg = fullTwoPage();
    return { site: cfg.site, shared: cfg.shared, pages: { home: cfg.pages.home }, pagesPartial: true };
  };

  // The partial-embed reload is deferred to requestIdleCallback, so a test that
  // relies on jsdom's real timer firing inside flushPromises() is a race — it
  // passes or fails depending on scheduling. Replace idle with an explicit
  // queue the tests drain themselves.
  let idleQueue;
  let realRIC;
  let realCIC;

  const runIdle = async () => {
    const queued = idleQueue;
    idleQueue = [];
    for (const fn of queued) if (typeof fn === 'function') fn();
    await flushPromises();
    await nextTick();
  };

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* no-op */ }
    loaderSpy = vi.fn();
    setConfigLoader({ loadConfigData: loaderSpy, availableLocales: ['en'], baseLocale: 'en' });
    idleQueue = [];
    realRIC = window.requestIdleCallback;
    realCIC = window.cancelIdleCallback;
    window.requestIdleCallback = (fn) => idleQueue.push(fn);
    window.cancelIdleCallback = (handle) => { idleQueue[handle - 1] = null; };
  });

  afterEach(() => {
    try { localStorage.clear(); } catch { /* no-op */ }
    window.requestIdleCallback = realRIC;
    window.cancelIdleCallback = realCIC;
  });

  it('paints the current page synchronously, then background-loads the full config so nav resolves other pages', async () => {
    primeConfigSync(undefined, partialHome());
    loaderSpy.mockResolvedValue(fullTwoPage());

    const wrapper = mountPage({ pagePath: '/' });

    // First paint: home renders synchronously from the partial embed (no flash).
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);

    // The reload is deferred: nothing has been fetched on the critical path.
    await flushPromises();
    await nextTick();
    expect(loaderSpy).not.toHaveBeenCalled();

    // It lands when the browser goes idle — one soft reload of the full config.
    await runIdle();
    expect(loaderSpy).toHaveBeenCalledTimes(1);

    // In-SPA navigation now resolves another page — it would fall through to the
    // NotFound sentinel if the trimmed config were still the navigation source.
    await wrapper.setProps({ pagePath: '/about' });
    await flushPromises();
    await nextTick();
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['AboutBody']);

    wrapper.unmount();
  });

  it('waits for the page to finish loading before it waits for idle', async () => {
    const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    primeConfigSync(undefined, partialHome());
    loaderSpy.mockResolvedValue(fullTwoPage());
    const wrapper = mountPage({ pagePath: '/' });
    expect(idleQueue).toHaveLength(0);
    window.dispatchEvent(new Event('load'));
    state.mockRestore();
    expect(idleQueue).toHaveLength(1);
    await runIdle();
    expect(loaderSpy).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('starts at once when the visitor reaches for a link to another page', async () => {
    primeConfigSync(undefined, partialHome());
    loaderSpy.mockResolvedValue(fullTwoPage());
    const wrapper = mountPage({ pagePath: '/' });
    const reachFor = (href) => {
      const link = document.createElement('a');
      link.href = href;
      link.innerHTML = '<span>go</span>';
      document.body.append(link);
      link.firstChild.dispatchEvent(new Event('pointerover', { bubbles: true }));
      link.remove();
    };
    reachFor('https://elsewhere.test/about');
    reachFor(`${window.location.pathname}#here`);
    expect(loaderSpy).not.toHaveBeenCalled();
    reachFor('/about');
    expect(loaderSpy).toHaveBeenCalledTimes(1);
    // Once: neither a second link nor the idle turn asks again.
    reachFor('/about');
    await runIdle();
    expect(loaderSpy).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('reloads on sharedPartial alone, when pagesPartial is absent', async () => {
    // The site trim fires even on a route whose page id is ambiguous, and such
    // a route gets no pagesPartial at all. Without its own clause here the
    // payload would stay permanently short with nothing to repair it.
    const cfg = fullTwoPage();
    primeConfigSync(undefined, { ...cfg, sharedPartial: true });
    loaderSpy.mockResolvedValue(fullTwoPage());

    const wrapper = mountPage({ pagePath: '/' });
    await runIdle();

    expect(loaderSpy).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('reloads ONCE when both partial markers are set', async () => {
    const cfg = fullTwoPage();
    primeConfigSync(undefined, {
      site: cfg.site, shared: cfg.shared, pages: { home: cfg.pages.home },
      pagesPartial: true, sharedPartial: true,
    });
    loaderSpy.mockResolvedValue(fullTwoPage());

    const wrapper = mountPage({ pagePath: '/' });
    await runIdle();

    expect(loaderSpy).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('DEFERS the partial-embed reload to idle, but keeps a locale switch eager', async () => {
    // The two triggers are not equivalent. A saved-locale switch is
    // user-visible — the reader is looking at the wrong language until it
    // resolves — so it must not wait. A partial embed is not: the page has
    // already rendered identically, and the full config only matters once the
    // reader navigates. Stub idle so it never fires, and the difference shows.
    // Partial embed: deferred, so idle never running means nothing is fetched.
    primeConfigSync(undefined, partialHome());
    loaderSpy.mockResolvedValue(fullTwoPage());

    const wrapper = mountPage({ pagePath: '/' });
    await flushPromises();
    await nextTick();
    expect(loaderSpy).not.toHaveBeenCalled();
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);

    // A navigation arriving before idle self-heals: hydrateFromSyncCache
    // cleared lastLocaleKey eagerly, so the route watcher's own syncPage does
    // the full load itself.
    await wrapper.setProps({ pagePath: '/about' });
    await flushPromises();
    await nextTick();
    expect(loaderSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['AboutBody']);
    wrapper.unmount();

    // A saved-locale switch, by contrast, is user-visible and stays EAGER —
    // it resolves without idle ever running.
    loaderSpy.mockClear();
    localStorage.setItem('cms_locale', 'de');
    primeConfigSync(undefined, partialHome());
    const localeWrapper = mountPage({ pagePath: '/' });
    await flushPromises();
    await nextTick();
    expect(loaderSpy).toHaveBeenCalledTimes(1);
    localeWrapper.unmount();
  });

  it('does not background-reload when the embed is full (both markers absent)', async () => {
    primeConfigSync(undefined, fullTwoPage());

    const wrapper = mountPage({ pagePath: '/' });
    await flushPromises();

    expect(loaderSpy).not.toHaveBeenCalled();
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);

    wrapper.unmount();
  });
});

// A background load fails for ordinary reasons: a deploy removed the hashed
// file this page's build points at, the connection dropped, or a crawler
// skipped the request. The page on screen is complete and correct either way.
describe('usePageConfig — a config load that fails', () => {
  let loaderSpy;
  let reloadSpy;
  let navigationType;
  let documentAge;
  let idleQueue;
  let realRIC;
  let realCIC;

  const site = { title: 'My Site', url: 'https://example.com' };
  const fullTwoPage = () => ({
    site,
    shared: { content: {} },
    pages: {
      home: { path: '/', components: [{ name: 'Hero', enabled: true }], content: {}, meta: {} },
      about: { path: '/about', components: [{ name: 'AboutBody', enabled: true }], content: {}, meta: {} },
    },
  });
  // What the server embeds on /about.
  const partialAbout = () => {
    const cfg = fullTwoPage();
    return { site: cfg.site, shared: cfg.shared, pages: { about: cfg.pages.about }, pagesPartial: true };
  };
  const chunkError = () => new TypeError('Failed to fetch dynamically imported module');

  const settle = async () => {
    await flushPromises();
    await nextTick();
  };
  const runIdle = async () => {
    const queued = idleQueue;
    idleQueue = [];
    for (const fn of queued) if (typeof fn === 'function') fn();
    await settle();
  };

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* no-op */ }
    loaderSpy = vi.fn();
    setConfigLoader({ loadConfigData: loaderSpy, availableLocales: ['en', 'de'], baseLocale: 'en' });
    idleQueue = [];
    realRIC = window.requestIdleCallback;
    realCIC = window.cancelIdleCallback;
    window.requestIdleCallback = (fn) => idleQueue.push(fn);
    window.cancelIdleCallback = (handle) => { idleQueue[handle - 1] = null; };

    reloadSpy = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    navigationType = 'navigate';
    documentAge = 60_000;
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) => (
      type === 'navigation' ? [{ type: navigationType }] : []
    ));
    vi.spyOn(performance, 'now').mockImplementation(() => documentAge);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try { localStorage.clear(); } catch { /* no-op */ }
    window.requestIdleCallback = realRIC;
    window.cancelIdleCallback = realCIC;
  });

  it('keeps the rendered page when the background load fails', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValue(chunkError());

    const wrapper = mountPage({ pagePath: '/about' });
    await runIdle();

    expect(loaderSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['AboutBody']);
    // usePageMeta builds the canonical from this path: resetting it to '/'
    // told search engines that every such page was a copy of the homepage.
    expect(wrapper.vm.currentPage.id).toBe('about');
    expect(wrapper.vm.currentPage.path).toBe('/about');
    expect(wrapper.vm.isLoading).toBe(false);
    expect(wrapper.vm.loadError).toBe(null);
    expect(reloadSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('keeps the rendered language when switching to the saved one fails', async () => {
    primeConfigSync(undefined, partialAbout());
    localStorage.setItem('cms_locale', 'de');
    loaderSpy.mockRejectedValue(chunkError());

    const wrapper = mountPage({ pagePath: '/about' });
    await settle();

    expect(loaderSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['AboutBody']);
    expect(wrapper.vm.currentPage.path).toBe('/about');
    expect(wrapper.vm.contentLocale).toBe('en');

    wrapper.unmount();
  });

  it('tries the full config again on the next navigation', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValueOnce(chunkError()).mockResolvedValue(fullTwoPage());

    const wrapper = mountPage({ pagePath: '/about' });
    await runIdle();
    await wrapper.setProps({ pagePath: '/' });
    await settle();

    expect(loaderSpy).toHaveBeenCalledTimes(2);
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['Hero']);
    expect(reloadSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('loads the page from the server when a navigation cannot get its config', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValue(chunkError());

    const wrapper = mountPage({ pagePath: '/about' });
    await wrapper.setProps({ pagePath: '/' });
    await settle();

    // The address bar already shows the new page, so a reload fetches it.
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it('does not reload again straight after a reload', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValue(chunkError());
    navigationType = 'reload';
    documentAge = 2_000;

    const wrapper = mountPage({ pagePath: '/about' });
    await wrapper.setProps({ pagePath: '/' });
    await settle();

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(wrapper.vm.currentPage.loadFailed).toBe(true);
    expect(wrapper.vm.loadError).toBeInstanceOf(Error);

    wrapper.unmount();
  });

  it('reloads for a navigation made later in a reloaded document', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValue(chunkError());
    navigationType = 'reload';

    const wrapper = mountPage({ pagePath: '/about' });
    await wrapper.setProps({ pagePath: '/' });
    await settle();

    expect(reloadSpy).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it('measures the reload guard from when the load began', async () => {
    // A stalled request can fail long after the guard has passed. Judged by
    // that moment, every reload would be followed by another.
    primeConfigSync(undefined, partialAbout());
    let failLoad;
    loaderSpy.mockImplementation(() => new Promise((_, reject) => { failLoad = reject; }));
    navigationType = 'reload';
    documentAge = 1_000;

    const wrapper = mountPage({ pagePath: '/about' });
    await wrapper.setProps({ pagePath: '/' });
    documentAge = 61_000;
    failLoad(chunkError());
    await settle();

    expect(reloadSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  // Moving between `/` and `/{locale}` routes mounts a new Home, so a language
  // switch is the first load of a new instance, not a change of its props.
  it('loads the page from the server when a language switch cannot get its config', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValue(chunkError());

    const landing = mountPage({ pagePath: '/about' });
    landing.unmount();
    const german = mountPage({ pagePath: '/about', locale: 'de' });
    await settle();

    expect(reloadSpy).toHaveBeenCalledTimes(1);

    german.unmount();
  });

  it('uses the embedded page only for the first page instance', async () => {
    primeConfigSync(undefined, partialAbout());
    loaderSpy.mockRejectedValue(chunkError());

    const landing = mountPage({ pagePath: '/about' });
    landing.unmount();
    // The embed holds only /about, so here it would select the 404 page.
    const contact = mountPage({ pagePath: '/contact' });
    await settle();

    expect(contact.vm.currentPage.isNotFound).toBeUndefined();
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    contact.unmount();
  });

  it('ignores a load that fails after its page was left', async () => {
    primeConfigSync(undefined, partialAbout());
    let failLoad;
    loaderSpy.mockImplementation(() => new Promise((_, reject) => { failLoad = reject; }));

    const wrapper = mountPage({ pagePath: '/about' });
    await wrapper.setProps({ pagePath: '/' });
    wrapper.unmount();
    failLoad(chunkError());
    await settle();

    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('shows an empty page, marked as failed, when a fresh reload fails too', async () => {
    loaderSpy.mockRejectedValue(chunkError());
    navigationType = 'reload';
    documentAge = 500;

    const wrapper = mountPage({ pagePath: '/about' });
    await settle();

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(wrapper.vm.componentKeys).toEqual([]);
    expect(wrapper.vm.currentPage.loadFailed).toBe(true);
    expect(wrapper.vm.loadError).toBeInstanceOf(Error);

    wrapper.unmount();
  });
});

describe('config sync cache (primeConfigSync / peekConfigSync)', () => {
  beforeEach(() => {
    setConfigLoader({ loadConfigData: vi.fn(), availableLocales: [], baseLocale: 'en' });
  });

  it('round-trips a config by normalized locale key', () => {
    const cfg = makeConfig(['Hero']);
    primeConfigSync('EN', cfg);
    expect(peekConfigSync('en')).toBe(cfg);
    expect(peekConfigSync(' en ')).toBe(cfg);
  });

  it('treats undefined/empty locale as the default key', () => {
    const cfg = makeConfig(['Hero']);
    primeConfigSync(undefined, cfg);
    expect(peekConfigSync(undefined)).toBe(cfg);
    expect(peekConfigSync('')).toBe(cfg);
    expect(peekConfigSync('default')).toBe(cfg);
  });

  it('returns null on a miss and ignores non-object configs', () => {
    expect(peekConfigSync('fr')).toBeNull();
    primeConfigSync('fr', null);
    primeConfigSync('fr', 'nope');
    expect(peekConfigSync('fr')).toBeNull();
  });

  it('setConfigLoader clears the cache', () => {
    primeConfigSync('it', makeConfig(['Hero']));
    expect(peekConfigSync('it')).not.toBeNull();
    setConfigLoader({ loadConfigData: vi.fn(), availableLocales: [], baseLocale: 'en' });
    expect(peekConfigSync('it')).toBeNull();
  });
});

describe('usePageConfig — not-found page resolution', () => {
  // A site-authored pages/404.json carries `path: "/404"` so the plugin can
  // pre-render it and copy the output to 404.html. That makes it an ordinary
  // route too: visiting /404 directly matches the path loop before the
  // not-found fallback runs. Without the isNotFound flag, usePageMeta emits a
  // canonical and omits noindex, and sitemapGenerator lists the page — an
  // indexable /404, the opposite of what authoring the page is for.
  function configWithCustom404() {
    return {
      site: {},
      shared: { content: {} },
      pages: {
        home: { path: '/', components: [], content: {}, meta: {} },
        about: { path: '/about', components: [], content: {}, meta: {} },
        404: {
          path: '/404',
          components: [{ name: 'NotFound', enabled: true }],
          content: {},
          meta: { title: 'Page not found' },
        },
      },
    };
  }

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* no-op */ }
    setConfigLoader({ loadConfigData: vi.fn(), availableLocales: ['en'], baseLocale: 'en' });
  });

  it('flags a direct hit on /404 as not-found', () => {
    primeConfigSync(undefined, configWithCustom404());

    const wrapper = mountPage({ pagePath: '/404' });

    expect(wrapper.vm.currentPage.id).toBe('404');
    expect(wrapper.vm.currentPage.isNotFound).toBe(true);

    wrapper.unmount();
  });

  it('still flags the authored page when reached via an unmatched path', () => {
    primeConfigSync(undefined, configWithCustom404());

    const wrapper = mountPage({ pagePath: '/no/such/page' });

    expect(wrapper.vm.currentPage.isNotFound).toBe(true);
    // The authored components win over the synthesized sentinel.
    expect(wrapper.vm.componentKeys.map((c) => c.name)).toEqual(['NotFound']);

    wrapper.unmount();
  });

  it('does not flag ordinary pages', () => {
    primeConfigSync(undefined, configWithCustom404());

    const wrapper = mountPage({ pagePath: '/about' });

    expect(wrapper.vm.currentPage.id).toBe('about');
    expect(wrapper.vm.currentPage.isNotFound).toBeUndefined();

    wrapper.unmount();
  });

  it('falls back to the synthesized sentinel when no 404 page is authored', () => {
    primeConfigSync(undefined, {
      site: {},
      shared: { content: {} },
      pages: { home: { path: '/', components: [], content: {}, meta: {} } },
    });

    const wrapper = mountPage({ pagePath: '/missing' });

    expect(wrapper.vm.currentPage.id).toBe('__not_found__');
    expect(wrapper.vm.currentPage.isNotFound).toBe(true);

    wrapper.unmount();
  });
});
