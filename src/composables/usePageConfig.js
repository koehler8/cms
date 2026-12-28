import { getCurrentScope, onScopeDispose, onServerPrefetch, ref, watch } from 'vue';
import {
  baseLocale as configBaseLocale,
  loadConfigData,
  mergeConfigTrees,
  takeConfigSync,
  resolveContentLocale,
} from '../utils/loadConfig.js';
import { readStoredLocale } from '../utils/webStorage.js';
import { isNotFoundPage, NOT_FOUND_PAGE_ID } from '../utils/notFound.js';

function normalizePath(value) {
  if (!value || typeof value !== 'string') return '/';
  const trimmed = value.trim();
  if (!trimmed) return '/';
  let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  normalized = normalized.replace(/\/+/g, '/');
  normalized = normalized.replace(/\/+$/, '');
  return normalized || '/';
}

// Run a callback when the browser is next idle, falling back to a timeout on
// engines without requestIdleCallback (Safari before 16.4). Used to move the
// background config reload off the critical path — see whenQuiet.
function whenIdle(fn, timeout = 4000) {
  if (typeof window === 'undefined') return () => {};
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(fn, { timeout });
    return () => window.cancelIdleCallback?.(handle);
  }
  const handle = setTimeout(fn, 1);
  return () => clearTimeout(handle);
}

// Events that announce a click on a link a moment before it comes.
const LINK_INTENT_EVENTS = ['pointerover', 'touchstart', 'focusin'];

// Run a callback once the page has finished loading and the browser is idle, or
// as soon as the visitor reaches for a link to another page of this site. The
// rest of the site's text is only needed for that next page, so it must not
// compete with this page's own pictures and scripts.
function whenQuiet(fn) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let cancelIdle = () => {};
  const waitForIdle = () => { cancelIdle = whenIdle(run); };
  const onIntent = (event) => {
    const link = event.target?.closest?.('a[href]');
    if (link && link.origin === window.location.origin && link.pathname !== window.location.pathname) run();
  };
  function stop() {
    cancelIdle();
    window.removeEventListener('load', waitForIdle);
    LINK_INTENT_EVENTS.forEach((type) => document.removeEventListener(type, onIntent, { capture: true }));
  }
  function run() {
    stop();
    fn();
  }
  LINK_INTENT_EVENTS.forEach((type) => document.addEventListener(type, onIntent, { capture: true, passive: true }));
  if (document.readyState === 'complete') waitForIdle();
  else window.addEventListener('load', waitForIdle, { once: true });
  return stop;
}

// A load that starts this soon after a reload may not reload again if it fails.
const RELOAD_GUARD_MS = 30_000;

function documentAge() {
  return typeof window === 'undefined' ? 0 : window.performance?.now?.() ?? 0;
}

// Load the current URL from the server. Returns false, doing nothing, when this
// document is itself a fresh reload: whatever failed would fail again, and the
// page would reload forever. `startedAt` is the document's age when the failed
// load began, not when it failed, because a stalled request can take longer than
// the guard to fail.
function reloadDocument(startedAt) {
  if (import.meta.env.SSR || typeof window === 'undefined') return false;
  const [navigation] = window.performance?.getEntriesByType?.('navigation') || [];
  if (navigation?.type === 'reload' && startedAt < RELOAD_GUARD_MS) return false;
  window.location.reload();
  return true;
}

function mergeWithSharedContent(sharedContent, pageSpecificContent) {
  const base = sharedContent && typeof sharedContent === 'object' ? sharedContent : {};
  const overrides = pageSpecificContent && typeof pageSpecificContent === 'object' ? pageSpecificContent : {};
  return mergeConfigTrees(base, overrides, { cloneTarget: true, skipEmpty: true });
}

export function usePageConfig({ pageId, pagePath, locale, onPageLoaded } = {}) {
  const siteData = ref(null);
  const pageContent = ref({});
  const currentPage = ref({
    id: '',
    path: '/',
    components: [],
    content: {},
    meta: {},
    draft: undefined,
  });
  const componentKeys = ref([]);
  const isLoading = ref(false);
  const loadError = ref(null);
  // The locale of the content currently applied — NOT necessarily the route's.
  // An unprefixed route (`/`) carries no locale, yet a returning visitor's
  // saved locale is restored onto it, so German can be on screen at a URL that
  // implies English. usePageMeta keys <html lang> off this so the declared
  // language always matches the rendered one (WCAG 3.1.1). It starts as the
  // route locale — which is what the server rendered — and only moves when
  // different-locale content is actually applied, after mount, so hydration
  // still matches the on-disk HTML.
  const contentLocale = ref(
    ((typeof locale === 'function' ? locale() : locale) || '').toString().toLowerCase()
      || configBaseLocale
      || '',
  );

  let cachedConfig = null;
  let cachedContentLocale = contentLocale.value;
  let lastLocaleKey = null;
  let activeRequest = 0;
  // Cancels a pending idle-scheduled background reload (see hydrateFromSyncCache).
  let cancelIdleReload = () => {};

  function selectPage(config) {
    const pages = config?.pages || {};
    const entries = Object.entries(pages);

    const resolveById = (id) => {
      const data = pages[id];
      if (!data) return null;
      const resolved = {
        id,
        path: data.path ?? '/',
        components: Array.isArray(data.components) ? [...data.components] : [],
        content: data.content || {},
        meta: data.meta || {},
        draft: data.draft,
        jsonld: data.jsonld,
      };
      // A site-authored pages/404.json resolves like any other route (it has a
      // real path so the plugin can pre-render it), so the flag has to be set
      // here rather than only on the not-found fallback below. Otherwise a
      // direct hit on /404 yields a page usePageMeta treats as ordinary —
      // canonical emitted, noindex omitted — and sitemapGenerator lists it.
      if (isNotFoundPage(id, resolved.path)) resolved.isNotFound = true;
      return resolved;
    };

    const currentPageId = typeof pageId === 'function' ? pageId() : pageId;
    const currentPagePath = typeof pagePath === 'function' ? pagePath() : pagePath;

    if (currentPageId) {
      const direct = resolveById(currentPageId);
      if (direct) return direct;
    }

    if (currentPagePath) {
      const requestedPath = normalizePath(currentPagePath);
      for (const [id, data] of entries) {
        if (normalizePath(data.path) === requestedPath) {
          return resolveById(id);
        }
      }

      // No page matches the requested path. If it's anything other than
      // the home path "/" — or the explicit /404 SSG route — treat it as
      // a not-found page (instead of silently returning home content with
      // HTTP 200, which is what the framework used to do).
      //
      // Sites can override the rendered 404 by authoring pages/404.json
      // with their own components[]; otherwise the synthesized sentinel
      // renders the bundled NotFound component.
      if (requestedPath !== '/') {
        const customNotFound = resolveById(NOT_FOUND_PAGE_ID);
        if (customNotFound) {
          // resolveById already flags this; kept explicit so the guarantee is
          // visible at the call site that depends on it.
          return { ...customNotFound, isNotFound: true };
        }
        return {
          id: '__not_found__',
          path: requestedPath,
          components: [{ name: 'NotFound', enabled: true }],
          content: {},
          meta: {},
          draft: undefined,
          isNotFound: true,
        };
      }
    }

    const homeFallback = resolveById('home');
    if (homeFallback) return homeFallback;

    if (entries.length > 0) {
      const [firstId, firstData] = entries[0];
      return {
        id: firstId,
        path: firstData.path ?? '/',
        components: Array.isArray(firstData.components) ? [...firstData.components] : [],
        content: firstData.content || {},
        meta: firstData.meta || {},
        draft: firstData.draft,
        jsonld: firstData.jsonld,
      };
    }

    return null;
  }

  // Synchronously apply a resolved config to the reactive refs. Kept pure and
  // synchronous so it can run during the first client render (matching the
  // prerendered DOM) as well as after an async load. Throws if the config has
  // no selectable page, so callers can fall back.
  function applyConfig(config) {
    siteData.value = config;
    const selectedPage = selectPage(config);

    if (!selectedPage) {
      throw new Error('No pages defined in configuration.');
    }

    const sharedContent = config?.shared?.content;
    const mergedContent = mergeWithSharedContent(sharedContent, selectedPage.content);
    currentPage.value = {
      ...selectedPage,
      content: mergedContent,
    };
    pageContent.value = mergedContent;

    if (typeof onPageLoaded === 'function') {
      onPageLoaded({ config, page: selectedPage, content: mergedContent });
    }

    componentKeys.value = Array.isArray(selectedPage.components)
      ? selectedPage.components.map((entry) => (entry && typeof entry === 'object' ? { ...entry } : entry))
      : [];
  }

  // soft: when true, keep the currently-rendered components visible while the
  // new config loads (no blank-out), and keep the page as it is if the load
  // fails. Used by both post-hydration reloads (see hydrateFromSyncCache), where
  // the page on screen is already the right one for the route. Any other failed
  // load leaves nothing valid to show, so the URL is loaded from the server.
  async function syncPage({ soft = false } = {}) {
    const requestId = ++activeRequest;
    const startedAt = documentAge();
    const currentLocale = typeof locale === 'function' ? locale() : locale;
    const localeKey = (currentLocale || '').toString().toLowerCase() || 'default';
    const shouldReload = !cachedConfig || lastLocaleKey !== localeKey;
    const localeForConfig = localeKey === 'default' ? undefined : localeKey;

    if (requestId === activeRequest) {
      isLoading.value = true;
      if (shouldReload && !soft) {
        componentKeys.value = [];
      }
      loadError.value = null;
    }

    try {
      if (shouldReload) {
        // Resolved before the await so it names the same stored preference the
        // loader is about to read.
        const resolvedLocale = resolveContentLocale(localeForConfig);
        cachedConfig = await loadConfigData({ locale: localeForConfig });
        cachedContentLocale = resolvedLocale;
        lastLocaleKey = localeKey;
      }

      if (requestId !== activeRequest) return;

      applyConfig(cachedConfig);
      contentLocale.value = cachedContentLocale;
    } catch (error) {
      if (requestId !== activeRequest) return;
      if (import.meta.env.SSR) {
        // Machine-grepable marker: cms-ssg-build scans captured child output
        // for this exact string and FAILS the build. A page whose config
        // didn't load during pre-render must never ship silently as chrome
        // around an empty <main> — the empty-root detector can't see it,
        // because the shell (skip link, header, footer) still renders.
        console.error(`[cms-ssg] PAGE CONFIG LOAD FAILED locale=${localeKey}`, error);
      } else if (import.meta.env.DEV) {
        console.error('[PageRenderer] Failed to load page configuration', error);
      }
      // One failed request rejects the whole load, and requests do fail: a
      // deploy removes the hashed files an open page points at, a connection
      // drops, a crawler skips a file. The page a soft load would have replaced
      // is complete, so it stays. hydrateFromSyncCache cleared lastLocaleKey,
      // so the next navigation tries the full config again.
      if (soft) return;
      // The router has already put the new URL in the address bar, and its
      // prerendered HTML names files that exist.
      if (reloadDocument(startedAt)) return;
      // `loadFailed` keeps usePageMeta from describing this empty page, whose
      // path is a placeholder, as the homepage.
      currentPage.value = {
        id: '', path: '/', components: [], content: {}, meta: {}, draft: undefined, loadFailed: true,
      };
      pageContent.value = {};
      if (typeof onPageLoaded === 'function') {
        onPageLoaded({ config: null, page: null, content: {} });
      }
      componentKeys.value = [];
      loadError.value = error instanceof Error ? error : new Error(String(error));
    } finally {
      if (requestId === activeRequest) {
        isLoading.value = false;
      }
    }
  }

  // Client-only: populate refs synchronously from the config the server pass
  // already resolved + serialized (primed into a sync cache by main.js before
  // mount). This makes the first client render reproduce the prerendered DOM
  // instead of an empty <main> while the async loader runs — the fix for the
  // paint -> blank -> paint white-flash. Returns false on a cache miss, so the
  // caller falls back to the async path (previous behavior).
  function hydrateFromSyncCache() {
    const currentLocale = typeof locale === 'function' ? locale() : locale;
    const localeKey = (currentLocale || '').toString().toLowerCase() || 'default';
    const localeForConfig = localeKey === 'default' ? undefined : localeKey;

    const primed = takeConfigSync(localeForConfig);
    if (!primed) return false;

    try {
      applyConfig(primed);
    } catch {
      return false;
    }
    cachedConfig = primed;
    // The primed config is what the server rendered for this route, and the
    // server never sees a saved locale — so it is the route's locale, or base.
    cachedContentLocale = localeForConfig || configBaseLocale || '';
    contentLocale.value = cachedContentLocale;
    lastLocaleKey = localeKey;

    // Decide whether a soft (no blank-out) background reload of the FULL config
    // is needed after this first synchronous paint. Two independent triggers,
    // both satisfied by the same single reload:
    //
    //  1. Partial embed: the server trimmed the embedded config to just this
    //     page (site.trimInitialState), so the primed config can't resolve
    //     OTHER pages for in-SPA navigation. Load the full config now; the
    //     current page re-applies identically, so there's no visible change.
    //  2. Saved-locale switch: the server has no localStorage, so a base-locale
    //     route rendered the base locale. If a returning visitor stored a
    //     different locale, reconcile to it. (loadConfigData reads localStorage
    //     when no explicit locale is passed, so the same reload resolves it.)
    // `sharedPartial` is the site-trim marker (see utils/initialStateTrim.js).
    // It needs the same reload and must be checked independently: a route whose
    // page id is ambiguous gets no `pagesPartial` at all, so relying on that
    // flag alone would leave a shared-trimmed payload permanently short with
    // nothing to repair it.
    let needsFullReload = Boolean(primed && (primed.pagesPartial || primed.sharedPartial));

    // Only trigger (2) is user-visible: until it resolves the reader is looking
    // at the WRONG LOCALE. Trigger (1) is not — the current page has already
    // rendered identically from the partial embed, and the full config only
    // matters once the reader navigates. So (2) stays eager and (1) waits for
    // idle. That distinction is the whole point: on a site whose visitors read
    // one page and leave, the partial-embed reload was fetching a large
    // per-locale chunk on the critical path for a navigation most of them never
    // make.
    let reloadIsUrgent = false;
    if (localeForConfig === undefined) {
      const stored = (readStoredLocale() || '').trim().toLowerCase();
      if (stored) {
        needsFullReload = true;
        reloadIsUrgent = true;
      }
    }

    if (needsFullReload) {
      // Set eagerly, NOT inside the idle callback. syncPage() reloads only when
      // `!cachedConfig || lastLocaleKey !== localeKey`, and hydrateFromSyncCache
      // just set both from the partial embed. Clearing the key here means an
      // in-SPA navigation that beats the idle callback triggers the full load
      // itself through the route watcher; the idle pass then finds the config
      // already current and re-applies it harmlessly.
      lastLocaleKey = null;
      if (reloadIsUrgent) {
        syncPage({ soft: true });
      } else {
        cancelIdleReload = whenQuiet(() => { syncPage({ soft: true }); });
      }
    }
    return true;
  }

  if (import.meta.env.SSR) {
    onServerPrefetch(async () => {
      await syncPage();
    });
  } else if (!hydrateFromSyncCache()) {
    syncPage();
  }

  const getPageId = typeof pageId === 'function' ? pageId : () => pageId;
  const getPagePath = typeof pagePath === 'function' ? pagePath : () => pagePath;
  const getLocale = typeof locale === 'function' ? locale : () => locale;

  watch(
    () => [getPageId(), getPagePath(), getLocale()],
    () => {
      // A navigation supersedes any idle-scheduled reload: syncPage below does
      // the full load itself, because hydrateFromSyncCache already cleared
      // lastLocaleKey.
      cancelIdleReload();
      cancelIdleReload = () => {};
      syncPage();
    },
  );

  // A page that has been left must not act on what it was still loading: a late
  // failure would reload the page that replaced it.
  if (getCurrentScope()) {
    onScopeDispose(() => {
      activeRequest += 1;
      cancelIdleReload();
    });
  }

  return {
    siteData,
    pageContent,
    currentPage,
    componentKeys,
    contentLocale,
    isLoading,
    loadError,
    syncPage,
  };
}
