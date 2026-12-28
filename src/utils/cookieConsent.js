/**
 * Cookie Consent Management Utility
 * Handles storing and retrieving user consent for analytics tracking
 */

import { STORAGE_KEYS, readStorage, writeStorage } from './webStorage.js';

const CONSENT = STORAGE_KEYS.consent;
const CONSENT_TIMESTAMP = STORAGE_KEYS.consentTimestamp;
const TRUTHY_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);

export const ConsentStatus = {
  ACCEPTED: 'accepted',
  DECLINED: 'declined',
  PENDING: 'pending'
};

function parseEnvFlag(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return false;
  }

  if (typeof rawValue === 'boolean') {
    return rawValue;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === '') {
    return false;
  }

  return TRUTHY_ENV_VALUES.has(normalized);
}

export function isCookieBannerEnabled() {
  return parseEnvFlag(import.meta.env.VITE_SHOW_COOKIE_BANNER);
}

// The measurement ID this page loads analytics for, and whether the off switch
// below is ours to turn back on (a site may hold it on for its own reasons).
let analyticsId = '';
let switchedOff = false;

/**
 * Turn Google Analytics off or on for the page that is already open. Declining
 * only keeps the script off later page loads; one that is running keeps sending
 * unless Google's own `ga-disable-<id>` flag is set.
 */
function switchRunningAnalytics(status) {
  if (!analyticsId || typeof window === 'undefined') return;
  const flag = `ga-disable-${analyticsId}`;
  if (status === ConsentStatus.DECLINED && window[flag] !== true) {
    window[flag] = true;
    switchedOff = true;
  } else if (status === ConsentStatus.ACCEPTED && switchedOff) {
    window[flag] = false;
    switchedOff = false;
  }
}

/**
 * Get the current consent status
 * @returns {string} One of ConsentStatus values
 */
export function getConsentStatus() {
  const consent = readStorage(CONSENT.kind, CONSENT.key, CONSENT.legacy);
  if (consent === ConsentStatus.ACCEPTED || consent === ConsentStatus.DECLINED) {
    return consent;
  }
  return ConsentStatus.PENDING;
}

/**
 * Set the user's consent status
 * @param {string} status - One of ConsentStatus values
 */
export function setConsentStatus(status) {
  const saved = writeStorage(CONSENT.kind, CONSENT.key, status);
  writeStorage(CONSENT_TIMESTAMP.kind, CONSENT_TIMESTAMP.key, new Date().toISOString());
  if (!saved) {
    console.warn('Unable to persist consent status (storage unavailable)');
  }
  switchRunningAnalytics(status);

  try {
    // Trigger custom event for other parts of the app to react
    window.dispatchEvent(new CustomEvent('consentChanged', { detail: { status } }));
  } catch {
    /* no window (SSR) */
  }
}

/**
 * Accept cookies and analytics tracking
 */
export function acceptConsent() {
  setConsentStatus(ConsentStatus.ACCEPTED);
}

/**
 * Decline cookies and analytics tracking
 */
export function declineConsent() {
  setConsentStatus(ConsentStatus.DECLINED);
}

/**
 * Revoke previously given consent (records as declined)
 */
export function revokeConsent() {
  declineConsent();
}

/**
 * Check if user has accepted consent
 * @returns {boolean}
 */
export function hasAcceptedConsent() {
  return getConsentStatus() === ConsentStatus.ACCEPTED;
}

/**
 * Check if user has declined consent
 * @returns {boolean}
 */
export function hasDeclinedConsent() {
  return getConsentStatus() === ConsentStatus.DECLINED;
}

/**
 * Check if consent is still pending
 * @returns {boolean}
 */
export function isConsentPending() {
  return getConsentStatus() === ConsentStatus.PENDING;
}

/**
 * Consent mode — how the PENDING state (visitor hasn't answered the banner
 * yet) is treated:
 *
 *   'opt-out' (default): analytics load while consent is pending. Matches
 *     the common US posture; tracking starts immediately and stops if the
 *     visitor declines.
 *   'opt-in': analytics stay OFF until the visitor explicitly accepts.
 *     Required posture under GDPR / the ePrivacy Directive for EU/EEA
 *     audiences — set `"analytics.consentMode": "opt-in"` in site.json.
 *
 * Configured once at boot from site config (see createCmsApp); ACCEPTED and
 * DECLINED behave identically in both modes.
 */
let analyticsConsentMode = 'opt-out';

export function configureAnalyticsConsentMode(mode) {
  analyticsConsentMode = mode === 'opt-in' ? 'opt-in' : 'opt-out';
}

/**
 * Determine if analytics should be active.
 * @returns {boolean}
 */
export function shouldEnableAnalytics() {
  // Declined on this page. Holds even where the browser refuses to store it.
  if (switchedOff) return false;
  const status = getConsentStatus();
  if (status === ConsentStatus.ACCEPTED) return true;
  if (status === ConsentStatus.DECLINED) return false;
  return analyticsConsentMode === 'opt-out';
}

let analyticsLoadPromise;

/*
 * Visits to a developer's own machine or a hosting preview are not visitors,
 * so analytics never load there. Covers loopback, mDNS `.local` names, private
 * and link-local network addresses, and AWS Amplify's `*.amplifyapp.com`.
 */
function isUncountedHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');

  // IPv6 literals arrive bracketed: loopback, unique-local, link-local.
  if (host.startsWith('[')) {
    return host === '[::1]' || /^\[f[cd][0-9a-f]{2}:/.test(host) || /^\[fe[89ab][0-9a-f]:/.test(host);
  }

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  return host === 'localhost' || /\.(localhost|local|amplifyapp\.com)$/.test(host);
}

function appendAnalyticsScript(googleId) {
  if (!googleId) return;
  if (isUncountedHost(window.location.hostname)) return;
  analyticsId = googleId;
  if (window.gtag) return;

  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${googleId}`;
  document.head.appendChild(script);

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  window.gtag = gtag;
  gtag('js', new Date());
  gtag('config', googleId);
}

/**
 * Load Google Analytics if consent is granted
 */
export function loadGoogleAnalytics(googleId) {
  if (!googleId || typeof window === 'undefined') {
    return;
  }

  if (!shouldEnableAnalytics()) {
    return;
  }

  appendAnalyticsScript(googleId);
}

function whenHeroIsVisible(selector, callback, timeout = 4000) {
  if (typeof window === 'undefined') {
    callback();
    return;
  }

  const targets = Array.from(document.querySelectorAll(selector)).filter(Boolean);
  if (!targets.length || !('IntersectionObserver' in window)) {
    callback();
    return;
  }

  let resolved = false;
  const resolve = () => {
    if (resolved) return;
    resolved = true;
    observer.disconnect();
    callback();
  };

  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        resolve();
      }
    },
    {
      rootMargin: '0px',
      threshold: 0.1,
    }
  );

  targets.forEach((target) => observer.observe(target));

  window.setTimeout(resolve, timeout);
}

function deferUntilIdle(callback, timeout = 2000) {
  if (typeof window === 'undefined') {
    callback();
    return;
  }

  const run = () => {
    try {
      callback();
    } catch (error) {
      console.error('Deferred analytics load failed:', error);
    }
  };

  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(run, { timeout });
  } else {
    window.setTimeout(run, timeout);
  }
}

/**
 * Defer analytics loading until the main content is visible (or idle timeout).
 * @param {string} googleId
 * @param {object} [options]
 * @param {string} [options.selector='#promo, main']
 * @param {number} [options.visibilityTimeout=4000]
 * @param {number} [options.idleTimeout=2000]
 * @returns {Promise<void>}
 */
export function scheduleAnalyticsLoad(googleId, options = {}) {
  if (!googleId || typeof window === 'undefined') {
    return Promise.resolve();
  }

  if (!shouldEnableAnalytics()) {
    return Promise.resolve();
  }

  analyticsId = googleId;

  if (window.gtag) {
    return Promise.resolve();
  }

  if (analyticsLoadPromise) {
    return analyticsLoadPromise;
  }

  const {
    selector = '#promo, main',
    visibilityTimeout = 4000,
    idleTimeout = 2000,
  } = options;

  analyticsLoadPromise = new Promise((resolve) => {
    const triggerLoad = () => {
      // The visitor may have declined during the wait. Forget this attempt, so
      // that accepting later on the same page can start a new one.
      if (shouldEnableAnalytics()) {
        appendAnalyticsScript(googleId);
      } else {
        analyticsLoadPromise = undefined;
      }
      resolve();
    };

    const startObservation = () => {
      whenHeroIsVisible(selector, () => {
        deferUntilIdle(triggerLoad, idleTimeout);
      }, visibilityTimeout);
    };

    if (document.readyState === 'complete') {
      startObservation();
    } else {
      window.addEventListener('load', startObservation, { once: true });
    }
  });

  return analyticsLoadPromise;
}
