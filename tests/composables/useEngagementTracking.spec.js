import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';

const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/analytics.js', () => ({ trackEvent }));

import { SELF_SCROLLING, useEngagementTracking } from '../../src/composables/useEngagementTracking.js';

const VIEWPORT = 800;
let pageHeight;
let scrollY;
let frames;
let wrapper;
let tracking;

const depths = () => trackEvent.mock.calls
  .filter(([name]) => name === 'engagement_scroll_depth')
  .map(([, payload]) => payload.depth_percent);

const runFrames = () => { frames.splice(0).forEach((frame) => frame()); };
const emit = (type) => {
  window.dispatchEvent(new Event(type));
  runFrames();
};
const scrollTo = (y) => {
  scrollY = y;
  emit('scroll');
};
const scrollToEnd = () => scrollTo(pageHeight - VIEWPORT);

function open(path = '/') {
  window.history.replaceState(null, '', path);
  wrapper = mount(defineComponent({
    setup() {
      tracking = useEngagementTracking();
      return () => h('div');
    },
  }));
}

describe('useEngagementTracking — scroll depth', () => {
  beforeEach(() => {
    trackEvent.mockClear();
    pageHeight = 4000;
    scrollY = 0;
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (frame) => frames.push(frame));
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(VIEWPORT);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => pageHeight);
  });

  afterEach(() => {
    wrapper?.unmount();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    document.documentElement.removeAttribute(SELF_SCROLLING);
  });

  it('sends nothing when a page opens, is reset, resized or reports position 0', () => {
    pageHeight = 1000; // The first screen shows 80% of it.
    open();
    tracking.resetEngagementTracking();
    emit('resize');
    scrollTo(0);
    runFrames();

    expect(depths()).toEqual([]);
  });

  it('measures against the page as it is when the visitor scrolls', () => {
    pageHeight = VIEWPORT;
    open();
    tracking.resetEngagementTracking();
    pageHeight = 4000;
    emit('resize');
    expect(depths()).toEqual([]);

    scrollTo(300); // 1100 of 4000
    expect(depths()).toEqual([25]);
  });

  it('sends each step once for a scroll to the end', () => {
    open();
    for (let y = 100; y <= pageHeight - VIEWPORT; y += 100) scrollTo(y);
    scrollTo(500);
    scrollToEnd();

    expect(depths()).toEqual([25, 50, 75, 90, 100]);
  });

  it('keeps what was counted when the same page is reset after its content arrives', () => {
    open();
    scrollTo(300);
    tracking.resetEngagementTracking();
    scrollTo(400);

    expect(depths()).toEqual([25]);
  });

  it('does not count a page that moves by itself, only the visitor scrolling after it', () => {
    open();
    document.documentElement.setAttribute(SELF_SCROLLING, '');
    scrollTo(1000);
    scrollTo(2000); // 2800 of 4000
    document.documentElement.removeAttribute(SELF_SCROLLING);
    scrollTo(1900);
    expect(depths()).toEqual([]);

    scrollTo(2100); // 2900 of 4000
    expect(depths()).toEqual([25, 50]);
  });

  it('starts over on another page, at the first scroll there', () => {
    open('/one');
    scrollToEnd();
    trackEvent.mockClear();

    window.history.pushState(null, '', '/two');
    tracking.resetEngagementTracking();
    expect(depths()).toEqual([]);

    scrollTo(0);
    scrollToEnd();
    expect(depths()).toEqual([25, 50, 75, 90, 100]);
    expect(trackEvent.mock.calls.at(-1)[1].page_path).toBe('/two');
  });

  it('does not count the last scroll of the page before for the next one', () => {
    open('/one');
    scrollY = pageHeight - VIEWPORT;
    window.dispatchEvent(new Event('scroll'));
    window.history.pushState(null, '', '/two');
    runFrames();

    expect(depths()).toEqual([]);
  });

  it('does not count the browser moving the position up on a shorter next page', () => {
    open('/one');
    scrollToEnd();
    trackEvent.mockClear();

    window.history.pushState(null, '', '/two');
    pageHeight = 3000;
    tracking.resetEngagementTracking();
    scrollToEnd();
    expect(depths()).toEqual([]);

    scrollTo(0);
    scrollTo(100); // 900 of 3000
    expect(depths()).toEqual([25]);
  });

  it('does not count the browser holding the view still while a page is filled', () => {
    open('/one');
    scrollToEnd();
    trackEvent.mockClear();

    window.history.pushState(null, '', '/two');
    pageHeight = 1500;
    scrollToEnd();
    tracking.resetEngagementTracking();
    pageHeight = 5000;
    scrollToEnd();
    expect(depths()).toEqual([]);

    scrollTo(1000);
    scrollTo(1100); // 1900 of 5000
    expect(depths()).toEqual([25]);
  });

  it('counts a jump to the end of a page that has grown since it opened', () => {
    pageHeight = VIEWPORT;
    open();
    pageHeight = 4000;
    scrollToEnd();

    expect(depths()).toEqual([25, 50, 75, 90, 100]);
  });

  it('does not count a position the browser restored before the page started', () => {
    scrollY = 2000;
    open();
    emit('scroll');
    expect(depths()).toEqual([]);

    scrollTo(2100); // 2900 of 4000
    expect(depths()).toEqual([25, 50]);
  });

  it('sends nothing for a page that fits on one screen', () => {
    pageHeight = VIEWPORT + 1;
    open();
    scrollTo(1);

    expect(depths()).toEqual([]);
  });

  it('stops listening when the page is taken down', () => {
    open();
    wrapper.unmount();
    wrapper = null;
    scrollToEnd();

    expect(depths()).toEqual([]);
  });
});
