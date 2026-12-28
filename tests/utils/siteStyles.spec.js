import { describe, it, expect, vi } from 'vitest';
import { activateLateStyles, createSiteStyleLoader, pageStylesComplete } from '../../src/utils/siteStyles.js';

describe('siteStyles', () => {
  describe('createSiteStyleLoader', () => {
    it('creates a loader with ensureSiteStylesLoaded', () => {
      const loader = createSiteStyleLoader({});
      expect(typeof loader.ensureSiteStylesLoaded).toBe('function');
    });

    it('resolves to true when module loads successfully', async () => {
      const mockModule = { '/style.css': () => Promise.resolve({}) };
      const loader = createSiteStyleLoader(mockModule);
      const result = await loader.ensureSiteStylesLoaded();
      expect(result).toBe(true);
    });

    it('returns the same promise on multiple calls (caching)', async () => {
      const loadFn = vi.fn(() => Promise.resolve({}));
      const mockModule = { '/style.css': loadFn };
      const loader = createSiteStyleLoader(mockModule);

      const promise1 = loader.ensureSiteStylesLoaded();
      const promise2 = loader.ensureSiteStylesLoaded();

      expect(promise1).toBe(promise2);
      await promise1;
      expect(loadFn).toHaveBeenCalledOnce();
    });

    it('resolves to false when no modules provided', async () => {
      const loader = createSiteStyleLoader({});
      const result = await loader.ensureSiteStylesLoaded();
      expect(result).toBe(false);
    });
  });

  describe('activateLateStyles', () => {
    // A document with links whose loading the test decides.
    function fakePage(links, readyState = 'interactive') {
      const view = new EventTarget();
      const doc = { readyState, defaultView: view };
      const nodes = links.map(({ sheet = null } = {}) => {
        const link = new EventTarget();
        const attributes = new Set(['media', 'data-cms-late-styles']);
        return Object.assign(link, { sheet, ownerDocument: doc, attributes, removeAttribute: (name) => attributes.delete(name) });
      });
      doc.querySelectorAll = () => nodes;
      return { doc, view, nodes };
    }
    const settled = async (promise) => {
      let done = false;
      promise.then(() => { done = true; });
      await new Promise((r) => { setTimeout(r); });
      return done;
    };

    it('does nothing on the server or on a page without late sheets', async () => {
      expect(await activateLateStyles(null)).toBe(true);
      expect(await activateLateStyles(fakePage([]).doc)).toBe(true);
    });

    it('waits for every sheet, then switches all on together', async () => {
      const { doc, nodes } = fakePage([{ sheet: { cssRules: [1] } }, {}]);
      const ready = activateLateStyles(doc);
      expect(await settled(ready)).toBe(false);
      expect(nodes[0].attributes.has('media')).toBe(true);
      nodes[1].dispatchEvent(new Event('load'));
      expect(await ready).toBe(true);
      expect(nodes.every((n) => n.attributes.size === 0)).toBe(true);
      expect(pageStylesComplete()).toBe(true);
    });

    it('lets the page start when a sheet fails, and remembers it', async () => {
      // Chrome and Safari give a missing file an empty sheet.
      const { doc, nodes } = fakePage([{ sheet: { cssRules: [] } }]);
      const ready = activateLateStyles(doc);
      nodes[0].dispatchEvent(new Event('error'));
      expect(await ready).toBe(false);
      expect(pageStylesComplete()).toBe(false);
    });

    it('notices a sheet that failed before it was looked at', async () => {
      const late = fakePage([{}]);
      const ready = activateLateStyles(late.doc);
      late.view.dispatchEvent(new Event('load'));
      expect(await ready).toBe(false);
      expect(await activateLateStyles(fakePage([{ sheet: { cssRules: [] } }], 'complete').doc)).toBe(false);
    });
  });
});
