import { onMounted, onBeforeUnmount } from 'vue';
import { trackEvent } from '../utils/analytics.js';

// A component that moves the page by itself, like a guided tour, sets this on
// <html> for as long as it does. What moves meanwhile is not the visitor's
// scrolling and sends no scroll depth. (An attribute, so that such a component
// needs nothing from this package.)
export const SELF_SCROLLING = 'data-cms-self-scrolling';

export function useEngagementTracking(options = {}) {
  const isClient = typeof window !== 'undefined' && !import.meta.env.SSR;
  if (!isClient) {
    return {
      refreshVisibilityTargets: () => {},
      resetEngagementTracking: () => {},
    };
  }

  const scrollMilestones = Array.isArray(options.scrollMilestones)
    ? options.scrollMilestones.slice().sort((a, b) => a - b)
    : [25, 50, 75, 90, 100];
  const sectionSelector = options.sectionSelector || '[data-analytics-section]';
  const sectionThreshold = typeof options.sectionThreshold === 'number'
    ? Math.min(Math.max(options.sectionThreshold, 0), 1)
    : 0.5;
  const getContext = typeof options.getContext === 'function'
    ? options.getContext
    : () => ({});

  let firedScrollMilestones = new Set();
  let highestScrollPercent = 0;
  let countedPath = window.location.pathname;
  let lastScrollTop = 0;
  let lastPageHeight = 0;
  let scrollListenerAttached = false;
  let ticking = false;
  let observer = null;
  let observerReady = false;
  let isMounted = false;
  const seenSections = new Set();

  function buildPayload(extra = {}) {
    return {
      page_path: window.location?.pathname || '',
      ...getContext(),
      ...extra,
    };
  }

  // Every path starts over. A page that only gets its content later keeps its
  // path, and with it what has been counted.
  function startPageView() {
    if (countedPath === window.location.pathname) return;
    countedPath = window.location.pathname;
    firedScrollMilestones = new Set();
    highestScrollPercent = 0;
  }

  function readScrollTop() {
    return Math.max(0, window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0);
  }

  function readPageHeight() {
    const doc = document.documentElement;
    const body = document.body;
    return Math.max(
      body.scrollHeight,
      doc.scrollHeight,
      body.offsetHeight,
      doc.offsetHeight,
      body.clientHeight,
      doc.clientHeight
    );
  }

  // Whether the visitor went down the page since the last look. The browser
  // moves the position too: up, when the page gets shorter than where it was
  // (a page change keeps the position), and down by as much as content grew
  // above it, to hold the view still. At the very top it does neither.
  function hasMovedDown(scrollTop, docHeight) {
    const grown = lastScrollTop > 0 ? Math.max(0, docHeight - lastPageHeight) : 0;
    const moved = scrollTop - lastScrollTop;
    lastScrollTop = scrollTop;
    lastPageHeight = docHeight;
    return moved > grown;
  }

  // Runs for scroll events only. How much of the page the first screen shows is
  // no scroll depth, least of all while the page is still being filled.
  function evaluateScrollDepth(scrollTop, docHeight) {
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;

    // Nothing to scroll (a pixel of rounding aside).
    if (docHeight <= viewportHeight + 1) {
      return;
    }

    const pixelsViewed = Math.min(scrollTop + viewportHeight, docHeight);
    const percentViewed = Math.round((pixelsViewed / docHeight) * 100);

    if (percentViewed <= highestScrollPercent) {
      return;
    }

    highestScrollPercent = percentViewed;

    for (const milestone of scrollMilestones) {
      if (!firedScrollMilestones.has(milestone) && percentViewed >= milestone) {
        firedScrollMilestones.add(milestone);
        trackEvent('engagement_scroll_depth', buildPayload({ depth_percent: milestone }));
      }
    }
  }

  function handleScroll() {
    if (ticking) return;
    ticking = true;
    const path = window.location.pathname;
    window.requestAnimationFrame(() => {
      ticking = false;
      const scrollTop = readScrollTop();
      const docHeight = readPageHeight();
      const movedDown = hasMovedDown(scrollTop, docHeight);
      // The visitor has moved on: this was the page before.
      if (path !== window.location.pathname) return;
      startPageView();
      if (document.documentElement.hasAttribute(SELF_SCROLLING)) return;
      if (movedDown) evaluateScrollDepth(scrollTop, docHeight);
    });
  }

  function initScrollTracking() {
    if (scrollListenerAttached) return;
    window.addEventListener('scroll', handleScroll, { passive: true });
    scrollListenerAttached = true;
    // A reload may have put the visitor back where they were.
    lastScrollTop = readScrollTop();
    lastPageHeight = readPageHeight();
  }

  function stopScrollTracking() {
    if (!scrollListenerAttached) return;
    window.removeEventListener('scroll', handleScroll);
    scrollListenerAttached = false;
  }

  function getSectionName(element, index) {
    return (
      element.dataset.analyticsSection ||
      element.id ||
      element.getAttribute('aria-label') ||
      `section_${index}`
    );
  }

  function handleVisibilityEntries(entries) {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      if (sectionThreshold && typeof entry.intersectionRatio === 'number' && entry.intersectionRatio < sectionThreshold) {
        continue;
      }
      const name = getSectionName(entry.target, 0);
      if (seenSections.has(name)) continue;
      seenSections.add(name);
      trackEvent('engagement_section_visible', buildPayload({ section: name }));
    }
  }

  function observeSections() {
    if (!isMounted) return;
    const elements = Array.from(document.querySelectorAll(sectionSelector));

    if (!elements.length) {
      return;
    }

    if (!('IntersectionObserver' in window)) {
      elements.forEach((el, index) => {
        const name = getSectionName(el, index);
        if (seenSections.has(name)) return;
        seenSections.add(name);
        trackEvent('engagement_section_visible', buildPayload({ section: name, observer: 'fallback' }));
      });
      return;
    }

    if (!observerReady) {
      observer = new IntersectionObserver(handleVisibilityEntries, {
        threshold: [sectionThreshold || 0],
        rootMargin: '0px 0px -10% 0px',
      });
      observerReady = true;
    }

    observer.disconnect();
    elements.forEach((el) => observer.observe(el));
  }

  function refreshVisibilityTargets() {
    if (!isMounted) return;
    observeSections();
  }

  function resetEngagementTracking() {
    startPageView();
    seenSections.clear();
    observeSections();
  }

  onMounted(() => {
    isMounted = true;
    initScrollTracking();
    observeSections();
  });

  onBeforeUnmount(() => {
    isMounted = false;
    stopScrollTracking();
    if (observer && observerReady) {
      observer.disconnect();
      observer = null;
      observerReady = false;
    }
    firedScrollMilestones.clear();
    seenSections.clear();
  });

  return {
    refreshVisibilityTargets,
    resetEngagementTracking,
  };
}
