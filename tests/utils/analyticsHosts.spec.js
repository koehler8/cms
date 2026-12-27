import { describe, it, expect, beforeEach, vi } from 'vitest';

const GTAG = 'https://www.googletagmanager.com/gtag/js';

async function visit(url) {
  vi.resetModules();
  window.happyDOM.setURL(url);
  return import('../../src/utils/cookieConsent.js');
}

const requested = () => [...document.head.querySelectorAll('script')].filter((s) => s.src.startsWith(GTAG));

describe('analytics by host', () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = '';
    delete window.gtag;
    delete window.dataLayer;
    vi.spyOn(document.head, 'appendChild').mockImplementation(function append(node) {
      // Record the tag without letting happy-dom fetch it.
      Object.defineProperty(node, 'src', { value: node.src, configurable: true });
      node.removeAttribute('src');
      return Node.prototype.appendChild.call(this, node);
    });
  });

  it.each([
    'http://localhost:5173/',
    'http://localhost./',
    'http://app.localhost:3000/',
    'http://127.0.0.1:4173/',
    'http://[::1]:5173/',
    'http://0.0.0.0:5173/',
    'http://my-mac.local:5173/',
    'http://10.0.0.5/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'http://192.168.1.20:5173/',
    'http://169.254.10.1/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'https://main.d123abc.amplifyapp.com/',
  ])('loads nothing on %s', async (url) => {
    const { loadGoogleAnalytics, scheduleAnalyticsLoad, acceptConsent } = await visit(url);
    acceptConsent();
    loadGoogleAnalytics('G-TEST');
    await scheduleAnalyticsLoad('G-TEST', { visibilityTimeout: 0, idleTimeout: 0 });
    expect(requested()).toHaveLength(0);
    expect(window.gtag).toBeUndefined();
  });

  it.each([
    'https://example.com/',
    'https://www.example.com/',
    'https://localhost.example.com/',
    'https://amplifyapp.com.example.com/',
    'https://notamplifyapp.com/',
    'https://mylocal/',
    'http://172.15.0.1/',
    'http://172.32.0.1/',
    'http://192.169.0.1/',
    'http://8.8.8.8/',
    'http://[2001:db8::1]/',
    'https://fd-shop.example/',
  ])('loads as before on %s', async (url) => {
    const { loadGoogleAnalytics } = await visit(url);
    loadGoogleAnalytics('G-TEST');
    expect(requested()).toHaveLength(1);
    expect(typeof window.gtag).toBe('function');
  });

  it('still loads nothing on a public host once declined', async () => {
    const { loadGoogleAnalytics, declineConsent } = await visit('https://example.com/');
    declineConsent();
    loadGoogleAnalytics('G-TEST');
    expect(requested()).toHaveLength(0);
  });
});
