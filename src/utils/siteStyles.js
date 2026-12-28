export function createSiteStyleLoader(styleModules) {
  let loaded = false;
  let loadPromise;

  function ensureSiteStylesLoaded() {
    if (loadPromise) return loadPromise;

    const keys = Object.keys(styleModules);
    if (!keys.length) {
      loadPromise = Promise.resolve(false);
      return loadPromise;
    }

    // Single site = single style module
    const loader = styleModules[keys[0]];
    loadPromise = Promise.resolve(loader())
      .then(() => {
        loaded = true;
        return true;
      })
      .catch((error) => {
        console.warn('[site-styles] Failed to load site CSS:', error);
        return false;
      });

    return loadPromise;
  }

  return { ensureSiteStylesLoaded };
}

// ---- Runtime singleton ----
let _ensureSiteStylesLoaded = () => Promise.resolve(false);

export function setSiteStyleLoader(instance) {
  if (!instance) return;
  _ensureSiteStylesLoaded = instance.ensureSiteStylesLoaded;
}

export const ensureSiteStylesLoaded = (...args) => _ensureSiteStylesLoaded(...args);

// ---- Stylesheets a pre-rendered page loads without blocking ----
// scripts/ssg-build/pageStyles.mjs puts the rules a page uses into the page and
// marks the links to the full sheets with `data-cms-late-styles`. The generated
// entry calls activateLateStyles() before the app mounts: whatever the app adds
// from then on (the consent banner, the next page) needs the full sheets.

const LATE_STYLES = 'link[data-cms-late-styles]';
let _pageStylesComplete = true;

// False once a full sheet could not be loaded. This page has its own rules; any
// other page has to come from the server, with its own (see main.js).
export function pageStylesComplete() {
  return _pageStylesComplete;
}

// Some browsers give a link whose file is missing an empty sheet.
function hasRules(link) {
  try {
    return Boolean(link.sheet) && link.sheet.cssRules.length > 0;
  } catch {
    return true; // From another origin: there, but not readable.
  }
}

function sheetArrived(link, view) {
  if (hasRules(link)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = (ok) => () => resolve(ok || hasRules(link));
    link.addEventListener('load', settle(true), { once: true });
    link.addEventListener('error', settle(false), { once: true });
    // A sheet that failed before this script ran sends no more events, but the
    // window's own `load` waits for every sheet.
    if (link.ownerDocument.readyState === 'complete') resolve(false);
    else view.addEventListener('load', settle(false), { once: true });
  });
}

export async function activateLateStyles(doc = typeof document === 'undefined' ? null : document) {
  if (!doc) return true;
  const links = [...doc.querySelectorAll(LATE_STYLES)];
  const arrived = await Promise.all(links.map((link) => sheetArrived(link, doc.defaultView)));
  // Together, so the browser works the page's styles out once.
  for (const link of links) {
    link.removeAttribute('media');
    link.removeAttribute('data-cms-late-styles');
  }
  _pageStylesComplete = arrived.every(Boolean);
  return _pageStylesComplete;
}
