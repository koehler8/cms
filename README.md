<h1>
  <a href="https://vertexcms.io/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/koehler8/cms/main/.github/brand/logo-on-dark.svg">
      <img src="https://raw.githubusercontent.com/koehler8/cms/main/.github/brand/logo-on-light.svg" alt="Vertex CMS: Make your point" width="380">
    </picture>
  </a>
</h1>

**Lightweight, simple, effective. Everything a content site needs, and nothing else.**

Vertex CMS is a config-driven Vue 3 framework for content sites. Describe pages as JSON and get a pre-rendered static site, with themes, extensions, 15 languages, search metadata and responsive images built in.

**[vertexcms.io](https://vertexcms.io/)** · [Docs](https://vertexcms.io/docs/) · [Quickstart](https://vertexcms.io/#quickstart)

[![npm](https://img.shields.io/npm/v/%40koehler8%2Fcms?label=npm&color=14506c)](https://www.npmjs.com/package/@koehler8/cms)
[![License: MIT](https://img.shields.io/badge/license-MIT-ad2a1f)](LICENSE)

## Accessibility

Vertex CMS targets **[WCAG 2.2 Level AA](https://www.w3.org/WAI/WCAG22/quickref/?currentsidebar=%23col_overview&versions=2.2&levels=aaa)** as a hard requirement for the bundled components, the `base` theme, and the page wrapper. Sites that ship on this framework with the bundled pieces inherit a skip link, single `<main>` landmark, real form labels with `aria-live` errors, visible focus rings, modal focus trap+restore, AA-verified palette contrast, and `prefers-reduced-motion` support out of the box.

When extending or theming, **don't regress AA**. See the "Accessibility" section of [CLAUDE.md](CLAUDE.md#accessibility-wcag-22-level-aa--hard-requirement) for the requirements, the token naming conventions for safe colors, and the audit checklist to run when changing palette/markup/CSS.

## Quick Start

A site in four commands:

```bash
npx -p @koehler8/cms cms-create-site my-site
cd site-my-site && npm install
npm run dev
npm run build:ssg
```

The first makes a folder called `site-my-site/`. `npm run dev` shows the site as you edit it, and `npm run build:ssg` builds the finished site into `dist/`.

Or set it up by hand:

### 1. Create a site repo

```
my-site/
  site/
    content/
      content.config.json    # { "baseLocale": "en" }
      en/
        site.json            # Site metadata and settings
        shared.json          # Shared content blocks
        pages/
          home.json          # Per-page content
    assets/img/              # Images and media
    components/              # Site-local Vue components (optional)
    style.css                # Site-specific overrides (optional)
  .env
  package.json
  vite.config.js
```

### 2. Install

Vertex CMS is published to the public npm registry (`registry.npmjs.org`) — no scope configuration needed:

```bash
npm install @koehler8/cms@^1.0.0 vue vue-router vite vite-ssg @vitejs/plugin-vue
```

### 3. Configure Vite

```js
// vite.config.js
import cmsPlugin from '@koehler8/cms/vite';

export default {
  plugins: [
    cmsPlugin({
      siteDir: './site',
      themes: ['@koehler8/cms-theme-neon'],
      extensions: ['@koehler8/cms-ext-compliance'],
    }),
  ],
};
```

### 4. Run

```bash
npm run dev        # Development server
npm run build      # Production build (SPA)
npx cms-ssg-build  # Static site generation — memory-bounded shards + blank-page gate
```

(`vite-ssg build` also works directly, but `cms-ssg-build` wraps it with a
bounded heap, route sharding for large sites, and a post-render check that
fails the build if any page comes out blank.)

Options: `--shard-size N` (routes a shard, default 150), `--concurrency N`
(shards at once, default 1), `--heap MB` (per process, default 2048), and
`--build-once`, which builds the client and server bundles once and has each
shard only render its routes from them instead of running a whole
`vite-ssg build` per shard. The output is the same; it falls back to the
per-shard build, with a message, when the installed `vite-ssg` is not the
version its render loop was copied from.

## Plugin Options

| Option | Default | Description |
|--------|---------|-------------|
| `siteDir` | `'./site'` | Path to site content directory |
| `frameworkRoot` | (auto) | Path to `@koehler8/cms` package root |
| `locales` | all 15 supported | Array of locale codes to enable |
| `themes` | `[]` | Theme package names to register |
| `extensions` | `[]` | Extension package names to register |
| `initialStateTrims` | `[]` | Module paths exporting a hydration-payload trim hook (see below) |

## Styles in the page

A prerendered page brings the style rules it uses, so it can be painted as soon
as its HTML is there. The full stylesheets load without holding the page back
and take over before the app starts. A theme's `@import` of Google Fonts is
replaced at build time with the font rules it points to; the font files
themselves still come from Google. There is nothing to set up.

`"inlineStyles": false` in `site.json` goes back to stylesheet links that load
first. Use it when a page needs a style that depends on something the build
cannot see: rules are chosen by the names in the page's HTML and embedded data,
so a class that only a script from outside the site adds before the app starts
arrives with the full stylesheet, a moment later. Use it also when the site is
served with a Content-Security-Policy that forbids inline styles.

## Hydration payload

Each prerendered page embeds the config it needs as `window.__INITIAL_STATE__`
so the first client render reproduces the prerendered DOM instead of blanking
while the async loader runs. On a content-heavy site that blob can dominate
page weight, so there are two levers.

### `site.trimInitialState` (default: on)

Embeds only the current page's entry from `config.pages` rather than every
page's, and marks the result `pagesPartial`. The full config is one file per
locale, fetched once in the background: when the page has loaded and the browser
is idle, or as soon as the visitor reaches for a link to another page. If that
fetch fails, the page stays as it is and the next navigation tries again; a
navigation that cannot get its config loads the page from the server.

Set it to `false` to embed the whole config. That flag is the single, complete
rollback for everything in this section.

### `initialStateTrims`

`trimConfigToPage` handles `config.pages`. It cannot touch `config.shared`,
because knowing which shared content a *route* needs requires the site's own
notion of what that route resolves to. A site closes that gap with a hook:

```js
// vite.config.js
cms({ initialStateTrims: ['./site/components/payloadTrim.js'] })
```

```js
// site/components/payloadTrim.js
export default function payloadTrim(config, { routePath, locale, pageId }) {
  if (!needsTrimming(config)) return config;   // same reference === no-op
  return { ...config, shared: prune(config.shared, routePath) };
}
```

The hook must be **synchronous and pure** — it runs once per prerendered route,
which is thousands of times per build. Return the config unchanged (the same
reference) to no-op; anything that is not a plain object is ignored.

The framework stamps `sharedPartial: true` when a hook actually changes
something, so a hook cannot forget the marker and ship a payload that is
permanently short with nothing to repair it. That marker triggers the same
post-hydration reload as `pagesPartial`, so anything pruned is restored before
it can be navigated to.

**Never drop `site`, `shared` or `pages` wholesale.** Framework components on
pages your hook never reasons about read them directly (`useIntroGate`,
`FooterMinimal`, `ComingSoon`, `NotFound`, `Header`), and a first client render
without them is a hydration mismatch on every page's chrome. Returns that do
so are discarded, as are hooks that throw.

Measured on a 767-page publication whose per-locale item bodies lived in
`shared.json`: payload 65.42 MB → 11.01 MB (−83.2%), gzipped HTML 23.22 MB →
7.23 MB (−68.9%).

## Site Configuration

Site content lives in `site/content/`, organized by locale:

```
site/content/
  content.config.json        # { "baseLocale": "en" }
  en/
    site.json                # Site metadata (flat dot-notation keys, sorted)
    shared.json              # Shared content (header, footer, socials)
    pages/
      home.json              # Per-page content
      privacy.json
  de/
    site.json                # German overrides (only translated keys)
    shared.json
    pages/
      home.json
```

All files use flat dot-notation keys in alphabetical order. The base locale (specified in `content.config.json`) is loaded first; other locale directories override only the keys they specify. Missing keys fall back to the base locale value.

**Supported locales:** en, fr, es, de, ja, ko, pt, ru, tr, vi, id, zh, th, hi, fil

### Search and sharing

Everything here goes in `site.json` unless it says "page". Nothing is needed to
start: picture sizes, icons, `WebSite` data and the manifest are made from what
the site already has.

```json
{
  "alternateName[0]": "Acme",
  "contactClicks": true,
  "image": "/img/share/home.jpg",
  "imageAlt": "The Acme workshop in the morning sun",
  "indexNow.key": "3f1c0a7e9b5d4e62a8c1d0f4b7e65a90",
  "locale": "en_US",
  "manifest.backgroundColor": "#0b1020",
  "manifest.shortName": "Acme",
  "manifest.themeColor": "#0b1020",
  "name": "Acme Tools",
  "organization": false,
  "title": "Acme Tools | Hand tools made in Ohio"
}
```

| Setting | What it does |
|---|---|
| `name` | The name without a tagline, for `og:site_name`, the `WebSite` and `Organization` data and the manifest. Default: `title`. |
| `alternateName` | Other names the site goes by, one or a list. Part of the `WebSite` data. |
| `organization` | `false` leaves out the site-wide `Organization` data. For a site that describes its business in its own `jsonld`. |
| `locale` | Language and territory for `og:locale`, such as `en_US`. Used on pages in that language; a translation keeps its own code. |
| `image`, `imageAlt` | The site's share picture and its description. Without `image` it is `/og-image.jpg`. |
| `contactClicks` | Counts contact clicks, see below. |
| `indexNow.key`, `indexNow.branch` | Tells search engines about new and changed pages, see below. |
| `manifest.themeColor`, `manifest.backgroundColor` | Browser bar and splash colors (default: white). The theme's colors are not used. |

On a page:

```json
{
  "meta.image": "/img/share/about.jpg",
  "meta.imageAlt": "Two people at a workbench",
  "meta.lastmod": "2026-12-28",
  "meta.shortTitle": "About",
  "meta.title": "About Acme Tools: who makes your chisels"
}
```

| Setting | What it does |
|---|---|
| `meta.image`, `meta.imageAlt` | The page's own share picture and its description. The site's `imageAlt` never describes a page's own picture. |
| `meta.shortTitle` | The page's name in the breadcrumb data. Default: `meta.title`. |
| `meta.lastmod` | The day the page's content last changed, `YYYY-MM-DD`, for the sitemap. Without it the sitemap names no date. |

**Share pictures.** Put them in `site/assets/img/share/`;
`cms-generate-public-assets` publishes them at `/img/share/<file>`, an address
that stays the same from build to build. A picture in `public/` works too. The
build reads width and height from the file. For a picture on another host, write
`meta.imageWidth` and `meta.imageHeight` (or `imageWidth` / `imageHeight` in
`site.json`) yourself.

**Icons.** `cms-generate-public-assets` makes `apple-touch-icon.png` (180px),
`icon-192.png` and `icon-512.png` from the favicon or a square
`site/assets/img/logo.png`. It never enlarges, so a small logo gives fewer
icons; a square `site/icon.png` of 512px or more gives all of them. A finished
file of one of those names in `site/` is used as it is.

**`WebSite` data** is on the home page unless the page, the site or a component
already has a `WebSite` block of its own.

#### Contact clicks

`"contactClicks": true` counts clicks on phone, text and email links. To count
booking pages, forms and a home search as well, list how their addresses begin
instead of `true`:

```json
{
  "contactClicks.booking[0]": "https://calendly.com/acme",
  "contactClicks.form[0]": "/contact",
  "contactClicks.homeSearch[0]": "https://search.example.com"
}
```

| Event | Parameter |
|---|---|
| `contact_click` | `method`: `phone`, `text`, `email`, `booking` or `form` |
| `home_search_click` | `kind`: `buy` or `rent` |

An event never carries the number, the address or the words of the link. It
needs `googleId` and follows the visitor's choice about analytics: no contact
click is counted from the moment they decline.

#### IndexNow

[IndexNow](https://www.indexnow.org) tells Bing and other search engines (not
Google) that a page is new or has changed. Set `"indexNow.key"` to 8 to 128
letters, digits or dashes you make up, and run the command after the build:

```json
{ "scripts": { "build:ssg": "vite-ssg build && cms-indexnow" } }
```

It writes the key file into `dist/`, compares the new sitemap with the live
one, and sends the addresses that are new or whose `meta.lastmod` changed. A page
without `meta.lastmod` is sent once, when it is new. It sends only from an AWS
Amplify build of `main` (or `indexNow.branch`); another host sets
`CMS_INDEXNOW_PRODUCTION=1` in its production build. Previews, your own computer
and drafts send nothing, and a failure never breaks the build.
`npx cms-indexnow --dry-run` shows what would be sent.

### Analytics & consent

Set `"googleId"` in `site.json` to enable Google Analytics. How the
not-yet-answered consent state is treated is configurable:

```json
{ "analytics.consentMode": "opt-in" }
```

- `"opt-out"` (default) — analytics load while consent is pending and stop at
  once if the visitor declines. Common US posture.
- `"opt-in"` — analytics stay off until the visitor explicitly accepts.
  Use this for sites with EU/EEA audiences (GDPR / ePrivacy).

Scroll depth (`engagement_scroll_depth`) counts the visitor's own scrolling. A
component that moves the page by itself, like a guided tour, sets
`data-cms-self-scrolling` on `<html>` for as long as it does, and removes it as
soon as the visitor takes over.

## Themes

Themes export a manifest with design tokens (palette, typography, surfaces, CTAs, etc.) that are applied as CSS variables at runtime.

- Set the `theme` key in `content/{baseLocale}/site.json` to a theme slug
- Omit it to use the built-in `base` theme
- External themes are npm packages registered via the `themes` plugin option

See `themes/base/theme.config.js` for the full token structure.

## Extensions

Extensions are npm packages that provide additional components, content defaults, and setup hooks.

Each extension has an `extension.config.json` manifest defining:

- **components** -- Vue components with metadata (name, configKey, allowedPages, requiredContent)
- **entry / setup** -- Optional initialization hooks
- **assets** -- CSS and static file references
- **dependencies** -- Required npm packages

The manifest JSON Schema ships with the package — point your editor or JSON-schema tooling at it:

```json
{ "$schema": "node_modules/@koehler8/cms/extensions/manifest.schema.json" }
```

## Built-in Components

| Component | Description |
|-----------|-------------|
| `Header` | Site header with navigation. On a site with several languages, translate the language button's screen-reader label with `content.header.languageButtonLabel` in each `shared.json` (default: `Change language`) |
| `Footer` / `FooterMinimal` | Full and minimal footer variants |
| `Hero` | Hero banner section |
| `About` / `AboutValue` | About and value proposition sections |
| `Contact` | Contact form (Google Forms backend) |
| `Team` | Team member grid |
| `Portfolio` | Portfolio showcase |
| `Plan` | Pricing/plan comparison |
| `Principles` | Principles/values section |
| `Intro` / `IntroGate` | Intro modal and gate |
| `ComingSoon` / `ComingSoonModal` | Coming soon page and modal |
| `StickyCTA` | Sticky call-to-action bar |
| `BackToTop` | Scroll-to-top button |
| `Preloader` | Page loading indicator |
| `Spacer15/30/40/60` | Vertical spacing utilities |

### UI Components

- `SbCard` -- Card component
- `SkeletonPulse` -- Loading skeleton
- `UnitChip` -- Unit/badge chip

## Composables

| Composable | Description |
|------------|-------------|
| `usePageConfig` | Load and cache page configuration |
| `useComponentResolver` | Resolve and validate component definitions |
| `usePageMeta` | Apply head/meta tags via @unhead |
| `useEngagementTracking` | Scroll depth and engagement analytics |
| `useIntroGate` | Intro modal state management |
| `useComingSoonConfig` | Coming-soon page configuration |
| `useLazyImage` | Lazy image loading with IntersectionObserver |
| `usePromoBackgroundStyles` | Promo section background styling |

## Draft Mode

Pages can be gated behind a site-wide password before launch: `"draft": true`
on a page, `"draftPaths": [...]` prefixes, or `"draft": true` site-wide in
`site.json`, with the password in `"draftPassword"`. The build replaces the
plaintext password with a SHA-256 hash (plaintext never ships), gated pages
render only the password gate in the SSG HTML, are marked `noindex`, and are
omitted from `sitemap.xml`.

**Know what the gate is — and isn't.** Draft mode is a pre-launch
convenience, not access control:

- The password hash ships in the public bundle (unsalted SHA-256 — a weak or
  guessable password is trivially recoverable).
- The gated page's `content.*` keys still ship in the page's hydration JSON
  so Vue can mount after unlock — a determined reader can parse them out of
  the HTML without the password.

For genuinely confidential content (NDA material, unannounced listings),
don't put it in the page JSON until launch.

## Testing

The framework uses [Vitest](https://vitest.dev/) with happy-dom for unit testing.

```bash
npm test                # Run all tests
npm run test:watch      # Watch mode
npm run test:coverage   # Coverage report
```

Tests live in `tests/` mirroring the source structure (`tests/utils/`, `tests/composables/`, `tests/themes/`, etc.). See `vitest.config.js` for configuration.

## CLI Commands

```bash
# Make a new site, from any folder (creates site-my-site/)
npx -p @koehler8/cms cms-create-site my-site

# Everything below runs inside a site that has @koehler8/cms installed

# Add a theme or an extension of the site's own
npx cms-create-theme my-theme
npx cms-create-extension my-extension

# Static site generation (memory-bounded shards + blank-page gate)
npx cms-ssg-build

# Generate favicon.ico, phone icons, logo.png, og-image.jpg and share pictures from source assets
npx cms-generate-public-assets --site-dir ./site

# Tell search engines about new and changed pages, after a build
npx cms-indexnow --site-dir ./site --dry-run

# Validate theme manifests (bundled + your site-local themes/)
npx cms-validate-themes --site-dir ./site

# Validate extension manifests (site-local extensions/ + named packages)
npx cms-validate-extensions --site-dir ./site @koehler8/cms-ext-compliance
```

(The Vite plugin also runs the same extension-manifest validation on every
build and fails loudly on an invalid manifest — the CLIs are for checking
outside a build.)

## Exports

The supported public API surface — these specifiers are covered by semver:

```js
// Build integration
import cmsPlugin from '@koehler8/cms/vite';            // Vite plugin
import { createCmsApp } from '@koehler8/cms/app';      // App factory

// Utils commonly used by site components and extensions
import { loadConfigData } from '@koehler8/cms/utils/loadConfig';
import { resolveAsset, resolveMedia } from '@koehler8/cms/utils/assetResolver';
import { useResponsiveImage } from '@koehler8/cms/utils/imageSources';
import { trackEvent } from '@koehler8/cms/utils/analytics';
import { hasAcceptedConsent } from '@koehler8/cms/utils/cookieConsent';
import { formatTokenAmount } from '@koehler8/cms/utils/formatNumber';
import { resolveThemeColor } from '@koehler8/cms/utils/themeColors';

// Bundled components and composables (by file)
import Header from '@koehler8/cms/components/Header.vue';
import { useComingSoonConfig } from '@koehler8/cms/composables/useComingSoonConfig';
```

The extension manifest schema is exported at
`@koehler8/cms/extensions/manifest.schema.json`.

Other `utils/*`, `composables/*`, `components/*`, `themes/*`, and
`extensions/*` deep imports resolve too, but anything not listed above is
**internal** — it may move or change between minor versions.

## Environment Variables

| Variable | Used By | Description |
|----------|---------|-------------|
| `VITE_SHOW_COOKIE_BANNER` | cookieConsent | Enable cookie consent banner |
| `VITE_APP_VERSION` | appInfo | Override the framework version string reported in the bundle |
| `CMS_SITE_DIR` | generate-public-assets | Site directory path (build scripts) |
| `FAVICON_BG` / `FAVICON_FG` | generate-public-assets | Fallback favicon/og colors (default: stable per-title pair) |
| `CMS_INDEXNOW_PRODUCTION` | cms-indexnow | `1` marks a production build on a host other than AWS Amplify |
| `INDEXNOW_SUBMIT_ALL` | cms-indexnow | `1` sends every address in the sitemap once, for a first notice |
| `INDEXNOW_DRY_RUN` | cms-indexnow | `1` sends nothing |
| `INDEXNOW_ENDPOINT` | cms-indexnow | Another address to send to, for tests |

## License

MIT
