import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { contactClickFor, installContactClicks, normalizeContactClicks } from '../../src/utils/contactClicks.js';
import { acceptConsent, declineConsent } from '../../src/utils/cookieConsent.js';

const BASE = 'https://acme.com/about';
const setting = {
  booking: ['https://calendly.com/acme'],
  form: ['/contact', 'https://docs.google.com/forms/'],
  homeSearch: ['https://search.example.com'],
};
const rules = normalizeContactClicks(setting, 'https://acme.com');
const event = (href, r = rules) => {
  const found = contactClickFor(href, r, BASE);
  return found && [found.name, found.params];
};

describe('contactClickFor', () => {
  it.each([
    ['tel:+13105550100', ['contact_click', { method: 'phone' }]],
    ['sms:+13105550100?body=Hi', ['contact_click', { method: 'text' }]],
    ['mailto:a@acme.com', ['contact_click', { method: 'email' }]],
    ['https://www.calendly.com/acme/30min', ['contact_click', { method: 'booking' }]],
    ['/contact/', ['contact_click', { method: 'form' }]],
    ['https://docs.google.com/forms/d/x/viewform', ['contact_click', { method: 'form' }]],
    ['https://search.example.com/search', ['home_search_click', { kind: 'buy' }]],
    ['https://search.example.com/search/rent?for_rent=true&for_sale=false', ['home_search_click', { kind: 'rent' }]],
    ['https://search.example.com/search?for_rent=false', ['home_search_click', { kind: 'buy' }]],
    ['https://search.example.com/current-listings', ['home_search_click', { kind: 'buy' }]],
    ['https://calendly.com/other', null],
    ['/about', null],
    ['#top', null],
    ['javascript:void(0)', null],
    ['http://[bad', null],
    ['', null],
  ])('%s', (href, expected) => {
    expect(event(href)).toEqual(expected);
  });

  it('counts only phone, text and email with `true`', () => {
    const plain = normalizeContactClicks(true);
    expect(event('tel:1', plain)).toEqual(['contact_click', { method: 'phone' }]);
    expect(event('https://calendly.com/acme', plain)).toBeNull();
  });

  it('is off without the setting', () => {
    for (const off of [undefined, null, false, 'yes', 0]) expect(normalizeContactClicks(off)).toBeNull();
  });
});

describe('installContactClicks', () => {
  let stop = () => {};
  const events = () => window.gtag.mock.calls.filter(([kind]) => kind === 'event').map(([, name, params]) => [name, params]);
  const start = (contactClicks = setting, extra = {}) => {
    stop = installContactClicks({ googleId: 'G-TEST', contactClicks, ...extra });
  };
  const press = (selector, init = {}, type = 'click') => document.querySelector(selector)
    .dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }));

  beforeEach(() => {
    localStorage.clear();
    window.happyDOM.setURL(BASE);
    window.happyDOM.settings.navigation.disableMainFrameNavigation = true;
    window.gtag = vi.fn();
    document.body.innerHTML = `
      <a id="tel" href="tel:+13105550100"><span>Call</span></a>
      <a id="door" href="https://calendly.com/acme">Book</a>
      <a id="own" href="/contact">Contact</a>
      <button id="button">No link</button>`;
  });
  afterEach(() => {
    stop();
    acceptConsent();
    delete window.gtag;
  });

  it('counts a click inside a link, without the number', () => {
    start();
    press('#tel span');
    expect(events()).toEqual([['contact_click', { method: 'phone' }]]);
    press('#button');
    expect(events()).toHaveLength(1);
  });

  it('counts a middle click and not the right button', () => {
    start();
    press('#door', { button: 1 }, 'auxclick');
    press('#door', { button: 2 }, 'auxclick');
    expect(events()).toEqual([['contact_click', { method: 'booking' }]]);
  });

  it('skips a link that opened something else, but not the router’s own', () => {
    start();
    for (const id of ['#door', '#own']) document.querySelector(id).addEventListener('click', (e) => e.preventDefault());
    press('#door');
    press('#own');
    expect(events()).toEqual([['contact_click', { method: 'form' }]]);
  });

  it('stops at once when the visitor turns analytics off', () => {
    start();
    declineConsent();
    press('#tel');
    expect(events()).toEqual([]);
    acceptConsent();
    press('#tel');
    expect(events()).toHaveLength(1);
  });

  it('stops at once even where the browser cannot store the choice', () => {
    start();
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    declineConsent();
    press('#tel');
    expect(events()).toEqual([]);
    acceptConsent();
    press('#tel');
    expect(events()).toHaveLength(1);
    blocked.mockRestore();
    warned.mockRestore();
  });

  it('starts waiting analytics so that an early call is counted', () => {
    delete window.gtag;
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
    start();
    press('#tel');
    expect(window.dataLayer.map((entry) => [...entry]).at(-1)).toEqual(['event', 'contact_click', { method: 'phone' }]);
    document.head.querySelectorAll('script').forEach((s) => s.remove());
    delete window.dataLayer;
  });

  it('listens to nothing on a site without the setting or without analytics', () => {
    start(undefined, { contactClicks: undefined });
    press('#tel');
    stop();
    start(true, { googleId: '' });
    press('#tel');
    expect(events()).toEqual([]);
  });
});
