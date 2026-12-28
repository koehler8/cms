import { describe, it, expect } from 'vitest';
import { buildWebAppManifest, shortenName } from '../../src/utils/webAppManifest.js';

describe('buildWebAppManifest', () => {
  it('uses site.title as name when manifest.name is not set', () => {
    const m = buildWebAppManifest({ site: { title: 'My Site' } });
    expect(m.name).toBe('My Site');
  });

  it('uses manifest.name override', () => {
    const m = buildWebAppManifest({ site: { title: 'My Site', manifest: { name: 'Override' } } });
    expect(m.name).toBe('Override');
  });

  it('falls back to "Site" when no title and no name', () => {
    const m = buildWebAppManifest({ site: {} });
    expect(m.name).toBe('Site');
  });

  it('takes only whole words of a long title for short_name', () => {
    const m = buildWebAppManifest({
      site: { title: 'A Very Long Marketing Site Name' },
    });
    expect(m.short_name.length).toBeLessThanOrEqual(12);
    expect(m.short_name).toBe('A Very Long');
  });

  it.each([
    ['Acme', 'Acme'],
    ['Coastal Collective | Luxury homes', 'Coastal'],
    ['Jamie Austin — California Broker', 'Jamie Austin'],
    ['Real Estate of Mind', 'Real Estate'],
    ['The City of Angels', 'The City'],
    ['Metropolitan-Museum', 'Metropolitan-Museum'],
    ['California Real Estate', 'California'],
  ])('shortens %j to %j', (name, short) => {
    expect(shortenName(name)).toBe(short);
  });

  it('prefers site.name to a title with a tagline', () => {
    const m = buildWebAppManifest({ site: { name: 'Acme', title: 'Acme | Fine tools since 1950' } });
    expect([m.name, m.short_name]).toEqual(['Acme', 'Acme']);
  });

  it('respects manifest.shortName override', () => {
    const m = buildWebAppManifest({
      site: { title: 'Long Site', manifest: { shortName: 'LS' } },
    });
    expect(m.short_name).toBe('LS');
  });

  it('uses defaults when nothing is configured', () => {
    const m = buildWebAppManifest({ site: { title: 'X' } });
    expect(m.start_url).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toBe('#ffffff');
    expect(m.background_color).toBe('#ffffff');
  });

  it('respects manifest overrides for colors / startUrl / display', () => {
    const m = buildWebAppManifest({
      site: {
        title: 'X',
        manifest: {
          themeColor: '#0F5159',
          backgroundColor: '#FBF6ED',
          startUrl: '/home',
          display: 'minimal-ui',
        },
      },
    });
    expect(m.theme_color).toBe('#0F5159');
    expect(m.background_color).toBe('#FBF6ED');
    expect(m.start_url).toBe('/home');
    expect(m.display).toBe('minimal-ui');
  });

  it('emits default icons referencing public assets', () => {
    const m = buildWebAppManifest({ site: { title: 'X' } });
    expect(m.icons).toBeInstanceOf(Array);
    expect(m.icons[0].src).toBe('/favicon-256.png');
    expect(m.icons[0].sizes).toBe('256x256');
    expect(m.icons.map((i) => i.sizes.split(' ')[0])).toEqual(['256x256', '192x192', '512x512', '64x64']);
  });

  it('respects manifest.icons override', () => {
    const m = buildWebAppManifest({
      site: {
        title: 'X',
        manifest: {
          icons: [{ src: '/custom-512.png', sizes: '512x512', type: 'image/png' }],
        },
      },
    });
    expect(m.icons).toHaveLength(1);
    expect(m.icons[0].src).toBe('/custom-512.png');
  });

  it('filters invalid icon entries (missing src)', () => {
    const m = buildWebAppManifest({
      site: {
        title: 'X',
        manifest: {
          icons: [
            { src: '/ok.png', sizes: '256x256' },
            { sizes: '512x512' }, // no src — drop
            null, // not an object — drop
          ],
        },
      },
    });
    expect(m.icons).toHaveLength(1);
  });

  it('falls back to default icons when override is empty/all-invalid', () => {
    const m = buildWebAppManifest({
      site: { title: 'X', manifest: { icons: [{ sizes: '512x512' }] } },
    });
    expect(m.icons[0].src).toBe('/favicon-256.png');
  });

  // generate-public-assets can't always write favicon-256.png (a site's own
  // favicon with no 256px frame and no square logo), so the plugin passes
  // iconExists and the manifest must not name a file that would 404.
  it('drops default icons that iconExists reports missing', () => {
    const present = new Set(['/favicon.ico']);
    const m = buildWebAppManifest({ site: { title: 'X' } }, { iconExists: (src) => present.has(src) });
    expect(m.icons.map((i) => i.src)).toEqual(['/favicon.ico']);
  });

  it('keeps every default icon that iconExists confirms', () => {
    const m = buildWebAppManifest({ site: { title: 'X' } }, { iconExists: () => true });
    expect(m.icons.map((i) => i.src)).toEqual(['/favicon-256.png', '/icon-192.png', '/icon-512.png', '/favicon.ico']);
  });

  it('emits an empty icon list rather than missing files', () => {
    const m = buildWebAppManifest({ site: { title: 'X' } }, { iconExists: () => false });
    expect(m.icons).toEqual([]);
  });

  it('never filters author-supplied manifest.icons', () => {
    const m = buildWebAppManifest(
      { site: { title: 'X', manifest: { icons: [{ src: '/logo.png', sizes: '512x512' }] } } },
      { iconExists: () => false },
    );
    expect(m.icons.map((i) => i.src)).toEqual(['/logo.png']);
  });

  it('emits description when set on site or manifest', () => {
    const a = buildWebAppManifest({ site: { title: 'X', description: 'Hi' } });
    expect(a.description).toBe('Hi');
    const b = buildWebAppManifest({
      site: { title: 'X', manifest: { description: 'Override' } },
    });
    expect(b.description).toBe('Override');
  });

  it('omits description when neither is set', () => {
    const m = buildWebAppManifest({ site: { title: 'X' } });
    expect(m.description).toBeUndefined();
  });

  it('emits lang when set on manifest', () => {
    const m = buildWebAppManifest({
      site: { title: 'X', manifest: { lang: 'en-US' } },
    });
    expect(m.lang).toBe('en-US');
  });

  it('handles missing siteConfig gracefully', () => {
    const m = buildWebAppManifest(null);
    expect(m.name).toBe('Site');
    expect(m.icons).toBeInstanceOf(Array);
  });
});
