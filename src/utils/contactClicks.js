/**
 * Count the clicks that lead to a conversation: `contact_click` for a phone,
 * text or email link and for the booking and form addresses the site names,
 * `home_search_click` for its home search. Switched on in site.json:
 *
 *   "contactClicks": true                         phone, text and email links
 *
 * or, instead of `true`, those links and the addresses that count as well:
 *
 *   "contactClicks.booking[0]": "https://calendly.com/acme"
 *   "contactClicks.form[0]": "/contact"           an address of the site itself
 *   "contactClicks.homeSearch[0]": "https://search.example.com"
 *
 * Each entry is the beginning of an address, compared without `https://` and
 * `www.`. An event carries the kind of click and nothing else: never the
 * number, the address or the words of the link.
 *
 * One listener on the window serves every link, those rendered later
 * included. It runs after the page's own handlers and skips a click one of
 * them cancelled: a link that opens a dialog in place of its address led
 * nowhere. Addresses of the site itself count even then, because the router
 * cancels the click to change the page itself. A handler that stops the event
 * keeps it from being counted.
 *
 * Declining analytics stops the counting with the next click. `trackEvent`
 * reads the stored choice every time; `declined` covers a browser that cannot
 * store it.
 */
import { isAnalyticsReady, trackEvent } from './analytics.js';
import { ConsentStatus, loadGoogleAnalytics } from './cookieConsent.js';

const SCHEMES = { 'tel:': 'phone', 'sms:': 'text', 'mailto:': 'email' };
const GROUPS = ['booking', 'form', 'homeSearch'];

const bare = (url) => url.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase();

/** The setting as lists of address beginnings, or null when it is off. */
export function normalizeContactClicks(setting, origin = '') {
  if (setting !== true && (!setting || typeof setting !== 'object')) return null;
  const rules = {};
  for (const group of GROUPS) {
    rules[group] = [].concat(setting[group] ?? [])
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean)
      .map((entry) => bare(entry.startsWith('/') ? `${origin}${entry}` : entry));
  }
  return rules;
}

function isRent(url) {
  const flag = url.searchParams.get('for_rent');
  if (flag !== null) return flag !== 'false' && flag !== '0';
  return /(^|[/_-])(rent|rents|rental|rentals|lease|leases)([/_.-]|$)/i.test(url.pathname);
}

/** The event a click on `href` stands for: `{ name, params }` or null. */
export function contactClickFor(href, rules, base) {
  if (!href || !rules) return null;
  let url;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  const method = SCHEMES[url.protocol];
  if (method) return { name: 'contact_click', params: { method } };
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const address = bare(url.href);
  const starts = (group) => rules[group].some((entry) => address.startsWith(entry));
  if (starts('booking')) return { name: 'contact_click', params: { method: 'booking' } };
  if (starts('form')) return { name: 'contact_click', params: { method: 'form' } };
  if (starts('homeSearch')) {
    return { name: 'home_search_click', params: { kind: isRent(url) ? 'rent' : 'buy' } };
  }
  return null;
}

/**
 * Start counting. Returns a function that stops it (used by tests).
 * @param {object} site  the resolved `site` config
 */
export function installContactClicks(site) {
  if (typeof window === 'undefined') return () => {};
  const rules = normalizeContactClicks(site?.contactClicks, window.location.origin);
  if (!rules || !site.googleId) return () => {};

  let declined = false;
  const onConsent = (event) => { declined = event.detail?.status === ConsentStatus.DECLINED; };

  const onClick = (event) => {
    if (declined) return;
    // `auxclick` is the middle button (a new tab) and the right one (a menu).
    if (event.type === 'auxclick' && event.button !== 1) return;
    const origin = event.composedPath?.()[0] ?? event.target;
    const link = origin?.closest?.('a[href], area[href]');
    const found = contactClickFor(link?.getAttribute('href'), rules, window.location.href);
    if (!found) return;
    if (event.defaultPrevented && link.origin !== window.location.origin) return;
    // Analytics wait until the page is idle; a call can be the first thing a
    // visitor does. Starting them now keeps that click. Consent and the hosts
    // that are never counted are checked in there.
    if (!isAnalyticsReady()) loadGoogleAnalytics(site.googleId);
    trackEvent(found.name, found.params);
  };

  window.addEventListener('consentChanged', onConsent);
  window.addEventListener('click', onClick);
  window.addEventListener('auxclick', onClick);
  return () => {
    window.removeEventListener('consentChanged', onConsent);
    window.removeEventListener('click', onClick);
    window.removeEventListener('auxclick', onClick);
  };
}
