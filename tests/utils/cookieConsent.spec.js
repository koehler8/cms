import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ConsentStatus,
  getConsentStatus,
  setConsentStatus,
  acceptConsent,
  declineConsent,
  revokeConsent,
  hasAcceptedConsent,
  hasDeclinedConsent,
  isConsentPending,
  shouldEnableAnalytics,
  configureAnalyticsConsentMode,
} from '../../src/utils/cookieConsent.js';

describe('cookieConsent', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('ConsentStatus enum', () => {
    it('has expected values', () => {
      expect(ConsentStatus.ACCEPTED).toBe('accepted');
      expect(ConsentStatus.DECLINED).toBe('declined');
      expect(ConsentStatus.PENDING).toBe('pending');
    });
  });

  describe('getConsentStatus', () => {
    it('returns PENDING when no consent stored', () => {
      expect(getConsentStatus()).toBe(ConsentStatus.PENDING);
    });

    it('returns ACCEPTED when stored', () => {
      localStorage.setItem('cms_cookie_consent', 'accepted');
      expect(getConsentStatus()).toBe(ConsentStatus.ACCEPTED);
    });

    it('returns DECLINED when stored', () => {
      localStorage.setItem('cms_cookie_consent', 'declined');
      expect(getConsentStatus()).toBe(ConsentStatus.DECLINED);
    });

    it('returns PENDING for unknown values', () => {
      localStorage.setItem('cms_cookie_consent', 'invalid');
      expect(getConsentStatus()).toBe(ConsentStatus.PENDING);
    });
  });

  describe('setConsentStatus', () => {
    it('stores status in localStorage', () => {
      setConsentStatus(ConsentStatus.ACCEPTED);
      expect(localStorage.getItem('cms_cookie_consent')).toBe('accepted');
    });

    it('stores timestamp', () => {
      setConsentStatus(ConsentStatus.ACCEPTED);
      const timestamp = localStorage.getItem('cms_cookie_consent_timestamp');
      expect(timestamp).toBeTruthy();
      expect(new Date(timestamp).getTime()).not.toBeNaN();
    });

    it('dispatches consentChanged event', () => {
      const handler = vi.fn();
      window.addEventListener('consentChanged', handler);
      setConsentStatus(ConsentStatus.ACCEPTED);
      window.removeEventListener('consentChanged', handler);
      expect(handler).toHaveBeenCalledOnce();
      expect(handler.mock.calls[0][0].detail.status).toBe('accepted');
    });
  });

  describe('acceptConsent', () => {
    it('sets status to ACCEPTED', () => {
      acceptConsent();
      expect(getConsentStatus()).toBe(ConsentStatus.ACCEPTED);
    });
  });

  describe('declineConsent', () => {
    it('sets status to DECLINED', () => {
      declineConsent();
      expect(getConsentStatus()).toBe(ConsentStatus.DECLINED);
    });
  });

  describe('revokeConsent', () => {
    it('records as DECLINED', () => {
      acceptConsent();
      revokeConsent();
      expect(getConsentStatus()).toBe(ConsentStatus.DECLINED);
    });
  });

  describe('convenience boolean helpers', () => {
    it('hasAcceptedConsent', () => {
      acceptConsent();
      expect(hasAcceptedConsent()).toBe(true);
      expect(hasDeclinedConsent()).toBe(false);
      expect(isConsentPending()).toBe(false);
    });

    it('hasDeclinedConsent', () => {
      declineConsent();
      expect(hasDeclinedConsent()).toBe(true);
      expect(hasAcceptedConsent()).toBe(false);
    });

    it('isConsentPending', () => {
      expect(isConsentPending()).toBe(true);
    });
  });

  describe('shouldEnableAnalytics', () => {
    it('returns true when accepted', () => {
      acceptConsent();
      expect(shouldEnableAnalytics()).toBe(true);
    });

    it('returns true when pending (default opt-out mode)', () => {
      expect(shouldEnableAnalytics()).toBe(true);
    });

    it('returns false when declined', () => {
      declineConsent();
      expect(shouldEnableAnalytics()).toBe(false);
    });
  });

  describe('configureAnalyticsConsentMode', () => {
    afterEach(() => {
      configureAnalyticsConsentMode('opt-out');
    });

    it('opt-in: analytics stay off while consent is pending', () => {
      configureAnalyticsConsentMode('opt-in');
      expect(shouldEnableAnalytics()).toBe(false);
    });

    it('opt-in: explicit acceptance still enables analytics', () => {
      configureAnalyticsConsentMode('opt-in');
      acceptConsent();
      expect(shouldEnableAnalytics()).toBe(true);
    });

    it('opt-in: declined stays disabled', () => {
      configureAnalyticsConsentMode('opt-in');
      declineConsent();
      expect(shouldEnableAnalytics()).toBe(false);
    });

    it('unknown values normalize to opt-out (today\'s behavior)', () => {
      configureAnalyticsConsentMode('bogus');
      expect(shouldEnableAnalytics()).toBe(true);
      configureAnalyticsConsentMode(undefined);
      expect(shouldEnableAnalytics()).toBe(true);
    });
  });

  describe('declining while the page is open', () => {
    const ID = 'G-TEST123456';
    const FLAG = `ga-disable-${ID}`;
    const scripts = () => document.head.querySelectorAll('script[src*="googletagmanager"]').length;
    let consent;

    // A fresh copy each time: the module remembers what this page has loaded.
    beforeEach(async () => {
      window.happyDOM.setURL('https://example.com/'); // analytics never load on localhost
      window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true; // nothing is fetched
      vi.useFakeTimers();
      vi.resetModules();
      consent = await import('../../src/utils/cookieConsent.js');
    });

    afterEach(() => {
      vi.useRealTimers();
      document.head.querySelectorAll('script[src*="googletagmanager"]').forEach((s) => s.remove());
      delete window[FLAG];
      delete window.gtag;
      delete window.dataLayer;
    });

    it('turns running analytics off, and accepting turns it back on', () => {
      consent.loadGoogleAnalytics(ID);
      expect(window[FLAG]).toBeUndefined();
      consent.declineConsent();
      expect(window[FLAG]).toBe(true);
      consent.acceptConsent();
      expect(window[FLAG]).toBe(false);
    });

    it('cancels a load that is still waiting; accepting later starts it', async () => {
      const waiting = consent.scheduleAnalyticsLoad(ID);
      consent.declineConsent();
      await vi.runAllTimersAsync();
      await waiting;
      expect(scripts()).toBe(0);
      expect(window[FLAG]).toBe(true);

      consent.acceptConsent();
      consent.scheduleAnalyticsLoad(ID);
      await vi.runAllTimersAsync();
      expect(scripts()).toBe(1);
      expect(window[FLAG]).toBe(false);
    });

    it('stops sending even when the browser cannot store the choice', async () => {
      const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      consent.scheduleAnalyticsLoad(ID);
      consent.declineConsent();
      await vi.runAllTimersAsync();
      expect(window[FLAG]).toBe(true);
      expect(consent.shouldEnableAnalytics()).toBe(false);
      expect(scripts()).toBe(0);
      blocked.mockRestore();
      warned.mockRestore();
    });

    it('never clears a flag the site set itself', () => {
      window[FLAG] = true;
      consent.loadGoogleAnalytics(ID);
      consent.declineConsent();
      consent.acceptConsent();
      expect(window[FLAG]).toBe(true);
    });

    it('sets no flag on a site without analytics', () => {
      consent.declineConsent();
      expect(Object.keys(window).filter((key) => key.startsWith('ga-disable'))).toEqual([]);
    });
  });
});
