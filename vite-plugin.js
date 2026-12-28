/**
 * @koehler8/cms Vite plugin
 *
 * Generates virtual modules that wire site-specific content (config, assets,
 * styles) into the CMS framework. Site repos consume this via a 3-line
 * vite.config.js and otherwise contain only content.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vue from '@vitejs/plugin-vue';

import { inflateFlatConfig } from './src/utils/inflateFlatConfig.js';
import { buildRobotsTxt } from './src/utils/robotsGenerator.js';
import { buildSitemap, getSitemapUrl } from './src/utils/sitemapGenerator.js';
import { buildWebAppManifest } from './src/utils/webAppManifest.js';
import { sha256Hex } from './src/utils/sha256.js';
import { applyRouteShard } from './src/utils/ssgRoutes.js';
import {
  computeVariantCacheDir,
  resolveImageVariantConfig,
  planVariantJobsFromFlatDir,
  reconcileVariantCache,
} from './scripts/image-variants/index.js';
import { validateExtensionManifests } from './scripts/lib/extension-manifests.mjs';
import { inlinePageStyles, prepareSheet } from './scripts/ssg-build/pageStyles.mjs';
import { createGoogleFontsFetcher, inlineGoogleFonts } from './scripts/ssg-build/googleFonts.mjs';
import { shareImagePlugin } from './scripts/lib/share-image-plugin.mjs';
import { siteName } from './src/utils/siteName.js';

// ---- Helpers ----

function loadSplitConfig(contentLocaleDir) {
  const sitePath = path.join(contentLocaleDir, 'site.json');
  if (!fs.existsSync(sitePath)) return null;

  const site = inflateFlatConfig(JSON.parse(fs.readFileSync(sitePath, 'utf-8')));
  // The plaintext password is read at build time so the plugin can produce
  // robots.txt / sitemap.xml without surfacing it; strip it out of the
  // in-memory siteConfig so accidental future code paths can't pass it
  // through to the bundle. The `transform` hook below replaces the
  // plaintext with a SHA-256 hash before any JSON file is imported by the
  // runtime.
  if (site && typeof site === 'object') {
    delete site.draftPassword;
  }
  const sharedPath = path.join(contentLocaleDir, 'shared.json');
  const shared = fs.existsSync(sharedPath) ? inflateFlatConfig(JSON.parse(fs.readFileSync(sharedPath, 'utf-8'))) : {};

  const pagesDir = path.join(contentLocaleDir, 'pages');
  const pages = {};
  if (fs.existsSync(pagesDir)) {
    for (const file of fs.readdirSync(pagesDir)) {
      if (!file.endsWith('.json')) continue;
      const pageId = file.replace('.json', '');
      pages[pageId] = inflateFlatConfig(JSON.parse(fs.readFileSync(path.join(pagesDir, file), 'utf-8')));
    }
  }

  return { site, shared, pages };
}

// Replace site.json's plaintext draftPassword with a SHA-256 hash before
// the JSON ever enters the bundle. Returns the original code untouched
// when the file doesn't carry a password (or doesn't parse as JSON), so
// non-CMS site.json files anywhere else in the project are unaffected.
async function transformSiteJson(code) {
  let parsed;
  try {
    parsed = JSON.parse(code);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const password = typeof parsed.draftPassword === 'string' ? parsed.draftPassword.trim() : '';
  if (!('draftPassword' in parsed) && !password) return null;

  delete parsed.draftPassword;
  if (password) {
    parsed.draftPasswordHash = await sha256Hex(password);
  }
  return JSON.stringify(parsed);
}

function normalizeRoutePath(value = '/') {
  if (typeof value !== 'string') return '/';
  const trimmed = value.trim();
  if (!trimmed) return '/';
  let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  normalized = normalized.replace(/\/+/g, '/');
  normalized = normalized.replace(/\/$/, '');
  return normalized || '/';
}

function collectPagePaths(config) {
  if (!config || typeof config !== 'object') return ['/'];
  const pages = config.pages || {};
  const paths = new Set(['/']);
  Object.values(pages).forEach((page) => {
    if (!page || typeof page !== 'object') return;
    if ('path' in page) {
      paths.add(normalizeRoutePath(page.path));
    }
  });
  return Array.from(paths);
}

function collectExtensionSetupFiles(extensionsDir) {
  if (!fs.existsSync(extensionsDir)) return [];
  const setupNames = ['vitest.setup.js', 'vitest.setup.ts', 'setup.js', 'setup.ts'];
  const setups = [];
  for (const slug of fs.readdirSync(extensionsDir)) {
    const testDir = path.join(extensionsDir, slug, 'tests');
    if (!fs.existsSync(testDir)) continue;
    setupNames.forEach((filename) => {
      const fullPath = path.join(testDir, filename);
      if (fs.existsSync(fullPath)) setups.push(fullPath);
    });
  }
  return setups;
}

function extractSiteMetadata(siteConfig) {
  const {
    description: siteDescription = '',
    url: siteUrl = '',
    googleId: siteGoogleId = '',
    sameAs: siteSameAs = [],
    manifest: siteManifest = {},
    organization: siteOrganization,
  } = siteConfig.site || {};
  const siteTitle = siteName(siteConfig.site);

  const siteSameAsList = Array.isArray(siteSameAs)
    ? siteSameAs.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean)
    : [];

  // Mobile chrome bar / PWA splash color. Defaults match buildWebAppManifest's
  // default so the rendered <meta name="theme-color"> matches whatever
  // manifest.json advertises.
  const manifestThemeColor = (typeof siteManifest.themeColor === 'string'
    ? siteManifest.themeColor.trim()
    : '') || '#ffffff';

  return { siteTitle, siteDescription, siteUrl, siteGoogleId, siteSameAsList, manifestThemeColor, siteOrganization };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Virtual module IDs (config, styles, assets — the entry is a real file on disk)
const VIRTUAL_CONFIG = 'virtual:cms-config-loader';
const VIRTUAL_STYLES = 'virtual:cms-site-styles';
const VIRTUAL_ASSETS = 'virtual:cms-asset-resolver';
// Synthetic stylesheet built from each registered theme's manifest at build
// time. Importing this from the generated entry causes Vite to emit a real
// <link rel="stylesheet"> in <head>, so theme CSS variables apply during the
// initial paint instead of after Vue hydrates.
const VIRTUAL_THEME_VARS = 'virtual:cms-theme-vars.css';
// Eager glob over `site/components/**/*.vue` so site-local Vue files can be
// referenced by basename in pages/{pageId}.json `components[]`. Resolution
// priority: site > extension > bundled (see useComponentResolver).
const VIRTUAL_SITE_COMPONENTS = 'virtual:cms-site-components';

const VIRTUAL_IDS = new Set([VIRTUAL_CONFIG, VIRTUAL_STYLES, VIRTUAL_ASSETS, VIRTUAL_THEME_VARS, VIRTUAL_SITE_COMPONENTS]);

// Entry file name (written to site repo root, gitignored, cleaned up in buildEnd)
const ENTRY_FILENAME = '.cms-entry.js';

// Initialize runtime singletons BEFORE importing the framework's main module.
// Framework components import resolver functions directly from the utility
// modules; those modules expose stub implementations until set*() is called.
//
// When external theme packages are provided via the `themes` option, the plugin
// generates additional import + registerTheme() calls so themes are available
// before the app renders.
function buildEntrySource(themePackages = [], extensionPackages = [], trimSpecs = []) {
  const themeImports = themePackages.map(
    (pkg, i) => `import __theme${i} from '${pkg}';`
  ).join('\n');

  const themeRegistrations = themePackages.map(
    (_, i) => `registerTheme(__theme${i});`
  ).join('\n');

  const extImports = extensionPackages.map(
    (pkg, i) => `import __ext${i} from '${pkg}';`
  ).join('\n');

  const extRegistrations = extensionPackages.map(
    (_, i) => `await registerExtension(__ext${i});`
  ).join('\n');

  // Site-supplied hydration-payload trim hooks. Imported and registered at
  // module-eval time, BEFORE createCmsApp() — extension setups run only on the
  // client, so they are unreachable during SSG and cannot serve this purpose.
  const trimImports = trimSpecs.map(
    (spec, i) => `import __trim${i} from '${spec}';`
  ).join('\n');

  const trimRegistrations = trimSpecs.map(
    (_, i) => `registerInitialStateTrim(__trim${i});`
  ).join('\n');

  const needsThemeRegister = themePackages.length > 0;
  const needsExtRegister = extensionPackages.length > 0;
  const needsTrimRegister = trimSpecs.length > 0;

  // Use dynamic import for createCmsApp so that setConfigLoader/etc run
  // BEFORE ViteSSG's auto-mount IIFE.  Static imports are hoisted and
  // executed first, which means ViteSSG() would run before the runtime
  // singletons are initialized.
  return `
import { setConfigLoader } from '@koehler8/cms/utils/loadConfig';
import { setSiteStyleLoader, activateLateStyles } from '@koehler8/cms/utils/siteStyles';
import { setAssetResolver } from '@koehler8/cms/utils/assetResolver';
import { setSiteComponents } from '@koehler8/cms/utils/componentRegistry';
${needsThemeRegister ? `import { registerTheme } from '@koehler8/cms/themes/themeLoader';` : ''}
${needsExtRegister ? `import { registerExtension } from '@koehler8/cms/extensions/extensionLoader';` : ''}
${needsTrimRegister ? `import { registerInitialStateTrim } from '@koehler8/cms/utils/initialStateTrim';` : ''}
${themeImports}
${extImports}
${trimImports}

import * as __cmsConfig from '${VIRTUAL_CONFIG}';
import * as __cmsStyles from '${VIRTUAL_STYLES}';
import * as __cmsAssets from '${VIRTUAL_ASSETS}';
import * as __cmsSiteComponents from '${VIRTUAL_SITE_COMPONENTS}';
import '${VIRTUAL_THEME_VARS}';

setConfigLoader(__cmsConfig);
setSiteStyleLoader(__cmsStyles);
setAssetResolver(__cmsAssets);
setSiteComponents(__cmsSiteComponents);

${themeRegistrations}
${extRegistrations}
${trimRegistrations}

// Mounting waits for the stylesheets the page loads without blocking (see
// scripts/ssg-build/pageStyles.mjs), as a module script waits for blocking ones.
const [{ createCmsApp }] = await Promise.all([import('@koehler8/cms/app'), activateLateStyles()]);
export const createApp = createCmsApp();
`;
}

// Vite's convention: prefix resolved virtual IDs with \0 so they're not treated as real files
const resolved = (id) => `\0${id}`;
const isResolvedVirtual = (id) => id?.startsWith('\0virtual:cms-');

const htmlEscape = (value) =>
  String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

/**
 * Render the index.html template with site metadata. Replaces EJS-style
 * <% const ... %> declarations with pre-computed values, then handles
 * <%= expr %> (escaped) and <%- expr %> (raw) substitutions.
 */
function renderTemplate(template, data) {
  const canonicalBase = (data.siteUrl || '').trim().replace(/\/+$/, '');
  const STATIC_LOGO_PATH = '/logo.png';
  const STATIC_OG_IMAGE_PATH = '/og-image.jpg';
  const ABSOLUTE_LOGO = canonicalBase ? `${canonicalBase}${STATIC_LOGO_PATH}` : STATIC_LOGO_PATH;
  const ABSOLUTE_OG_IMAGE = canonicalBase
    ? `${canonicalBase}${STATIC_OG_IMAGE_PATH}`
    : STATIC_OG_IMAGE_PATH;

  // The Organization JSON-LD is built as real JSON rather than interpolated
  // field-by-field in the template: <%= %> HTML-escaping corrupted values
  // inside the script element (a `"` in a site title shipped to crawlers as
  // a literal &quot;), and raw interpolation risked </script> breakout.
  // JSON.stringify with `<` escaped is both valid JSON and script-safe.
  // `site.organization: false` leaves it out, for a site that describes itself
  // (two records with different facts are worse than one).
  const sameAs = data.siteSameAsList ?? [];
  const organizationJsonLd = data.siteOrganization === false ? '' : JSON.stringify(
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: data.site ?? '',
      url: data.siteUrl ?? '',
      logo: ABSOLUTE_LOGO,
      ...(sameAs.length ? { sameAs } : {}),
    },
    null,
    2,
  ).replace(/</g, '\\u003c');

  const scope = {
    ...data,
    STATIC_LOGO_PATH,
    STATIC_OG_IMAGE_PATH,
    canonicalBase,
    ABSOLUTE_LOGO,
    ABSOLUTE_OG_IMAGE,
    organizationScript: organizationJsonLd
      ? `<script type="application/ld+json">${organizationJsonLd}</script>`
      : '',
    appleTouchIconLink: data.hasAppleTouchIcon
      ? '<link rel="apple-touch-icon" href="/apple-touch-icon.png">'
      : '',
  };

  // Strip <% ... %> blocks (declarations are pre-computed above)
  let out = template.replace(/<%[^=-][\s\S]*?%>/g, '');

  // <%- expr %> → raw value
  out = out.replace(/<%-\s*([\w$]+)\s*%>/g, (_, key) => String(scope[key] ?? ''));

  // <%= expr %> → HTML-escaped value
  out = out.replace(/<%=\s*([\w$]+)\s*%>/g, (_, key) => htmlEscape(scope[key]));

  return out;
}

function readIndexTemplate(frameworkRoot) {
  const templatePath = path.join(frameworkRoot, 'templates', 'index.html');
  return fs.readFileSync(templatePath, 'utf-8');
}

/**
 * Discover CJS dependencies from extension packages that need pre-bundling.
 *
 * When Vite serves ESM packages raw from node_modules, their CJS deps don't
 * get the CJS→ESM default-export shim and cause runtime SyntaxErrors.  This
 * scans each extension package.json's `dependencies` and collects any that
 * ship CJS (no "type": "module" in their package.json).
 */
function findPkgJson(name, fromDir) {
  // Walk up node_modules to find the package directory, then read its package.json.
  // This avoids require.resolve which can fail when exports doesn't include ./package.json.
  const nmDir = path.join(fromDir, 'node_modules');
  const pkgDir = name.startsWith('@')
    ? path.join(nmDir, ...name.split('/'))
    : path.join(nmDir, name);
  const pkgPath = path.join(pkgDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  }
  return null;
}

function discoverExtensionCjsDeps(extensionPackages, projectRoot) {
  const SKIP = new Set(['vue', 'vue-router', 'pinia']);
  const cjsDeps = new Set();
  const visited = new Set();

  function scanDeps(pkgName) {
    if (visited.has(pkgName)) return;
    visited.add(pkgName);
    if (SKIP.has(pkgName) || pkgName.startsWith('@koehler8/cms')) return;

    const pkg = findPkgJson(pkgName, projectRoot);
    if (!pkg) return;

    // Both CJS and ESM packages are included so their CJS deps get shimmed
    cjsDeps.add(pkgName);

    // Recurse into dependencies
    for (const dep of Object.keys(pkg.dependencies || {})) {
      scanDeps(dep);
    }
  }

  for (const pkg of extensionPackages) {
    const extPkg = findPkgJson(pkg, projectRoot);
    if (!extPkg) continue;
    for (const dep of Object.keys(extPkg.dependencies || {})) {
      scanDeps(dep);
    }
  }
  return [...cjsDeps];
}

// Build-time extension-manifest validation lives in scripts/lib so the
// cms-validate-extensions CLI shares the exact same implementation. Imported
// above (a bare `export ... from` re-export would not bind the name for the
// plugin's own use) and re-exported here for tests and API stability.
export { validateExtensionManifests, buildEntrySource };

// site/assets/ holds runtime assets and, by fleet convention, build inputs:
// `_source/` carries SVG masters, design documents and the one-shot scripts
// that rasterize the favicon/logo/og-image. The resolver's site glob is eager
// with `?url`, so Vite emits every match to dist/assets/ (and base64-inlines
// any file under `build.assetsInlineLimit` into the entry chunk) whether or
// not a page uses it: content names assets as strings resolved at runtime, so
// the build cannot tell which files are referenced. These exclusions keep
// build inputs out of the public deploy. Runtime lookups (resolveAsset,
// resolveMedia, useResponsiveImage) only ever ask for images and media, so
// nothing a page can reach is lost.
//   - every file under a directory with one of these names, at any depth
export const SITE_ASSET_EXCLUDED_DIRS = ['_source'];
//   - scripts, notes and design documents anywhere under site/assets/
export const SITE_ASSET_EXCLUDED_EXTENSIONS = [
  'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'sh', 'md',
  'pxd', 'pxm', 'psd', 'psb', 'ai', 'sketch', 'fig', 'afdesign', 'afphoto', 'xcf',
];

export const SITE_ASSET_GLOBS = [
  '@cms-site/assets/**/*',
  ...SITE_ASSET_EXCLUDED_DIRS.map((dir) => `!@cms-site/assets/**/${dir}/**`),
  `!@cms-site/assets/**/*.{${SITE_ASSET_EXCLUDED_EXTENSIONS.join(',')}}`,
];

// Source of the `virtual:cms-asset-resolver` module. Three globs:
//   shared    — framework-bundled assets
//   site      — site/assets/** originals the author put on disk, minus the
//               build inputs excluded above
//   variants  — generated variants from node_modules/.cache/
//               @koehler8/cms/image-variants/{siteKey}/assets/**. The cache
//               mirrors the site's `assets/` layout so normalizeAssetKey
//               strips the same `assets/` prefix and surfaces variants under
//               canonical `img/...` keys. The planner never reads `_source/`
//               and the manifest is a dotfile, so this glob holds variants
//               only.
// Spread order: variants first so site flat-dir wins on collision — a
// hand-placed file in site/assets/img/ overrides the cached variant.
export function buildAssetResolverSource() {
  return `
import { createAssetResolver } from '@koehler8/cms/utils/assetResolver';
const shared = import.meta.glob('@cms-framework/src/assets/**/*', {
  eager: true,
  query: '?url',
  import: 'default',
});
const site = import.meta.glob(${JSON.stringify(SITE_ASSET_GLOBS)}, {
  eager: true,
  query: '?url',
  import: 'default',
});
const variants = import.meta.glob('@cms-variant-cache/assets/**/*', {
  eager: true,
  query: '?url',
  import: 'default',
});
const resolver = createAssetResolver(shared, { ...variants, ...site });
export const resolveAssetUrl = resolver.resolveAssetUrl;
export const resolveAsset = resolver.resolveAsset;
export const resolveMedia = resolver.resolveMedia;
export const assetUrlMap = resolver.assetUrlMap;
`;
}

// vite-ssg's SSR manifest (`.vite/ssr-manifest.json`, written by the client
// build when `build.ssrManifest` is on) maps each module to the files to
// preload for it. The resolver above imports every site image from the entry
// chunk, so every module in that chunk lists every image: on a large site the
// file runs to tens of MB, and each prerender shard parses it and walks those
// lists for every page. vite-ssg's renderPreloadLink only emits a tag for a
// file ending in `.js` (modulepreload) or `.css` (stylesheet) and skips the
// rest, so the slim manifest keeps exactly those, in their order, and drops
// modules left with none (a missing module reads as an empty list). The
// rendered pages are unchanged.
export const SSR_MANIFEST_DEFAULT_FILE = '.vite/ssr-manifest.json';

export function slimSsrManifest(manifest) {
  const slim = {};
  for (const [id, files] of Object.entries(manifest)) {
    if (!Array.isArray(files)) {
      slim[id] = files;
      continue;
    }
    const kept = files.filter(
      (file) => typeof file === 'string' && (file.endsWith('.js') || file.endsWith('.css')),
    );
    if (kept.length) slim[id] = kept;
  }
  return slim;
}

// Rewrites the SSR manifest a finished client build wrote to `outDir`. Does
// nothing for a build that wrote none: a plain `vite build`, the SSR build,
// the dev server.
export function slimSsrManifestFile(buildOptions, outDir) {
  if (!buildOptions?.ssrManifest || buildOptions.ssr || !outDir) return false;
  const fileName = typeof buildOptions.ssrManifest === 'string'
    ? buildOptions.ssrManifest
    : SSR_MANIFEST_DEFAULT_FILE;
  const manifestPath = path.resolve(outDir, fileName);
  if (!fs.existsSync(manifestPath)) return false;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  fs.writeFileSync(manifestPath, JSON.stringify(slimSsrManifest(manifest), null, 2));
  return true;
}

// The browser build's content, one module per locale. A page needs the text of
// the others only when the visitor moves on, and then all of it, because the
// config is one object: that is one request here, not one per page. Paths are
// given as `/content/<locale>/…`, the shape createConfigLoader looks for;
// content.config.json travels with the base locale, which every load needs.
const VIRTUAL_CONTENT_PREFIX = 'virtual:cms-content/';

export function listContentFiles(contentDir) {
  const files = [];
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), next);
      else if (entry.name.endsWith('.json')) files.push(next);
    }
  };
  if (fs.existsSync(contentDir)) walk(contentDir, '');
  return files;
}

export function groupContentFiles(files, baseLocale) {
  const groups = new Map();
  for (const file of files) {
    const locale = file.includes('/') ? file.slice(0, file.indexOf('/')) : baseLocale;
    if (!groups.has(locale)) groups.set(locale, []);
    groups.get(locale).push(file);
  }
  return groups;
}

export function buildContentModuleSource(files) {
  return `${files.map((file, i) => `import f${i} from ${JSON.stringify(`@cms-site/content/${file}`)};`).join('\n')}
export default { ${files.map((file, i) => `${JSON.stringify(file)}: f${i}`).join(', ')} };
`;
}

function buildContentMapSource(groups) {
  return `const allModules = {};
${[...groups].map(([locale, files], i) => `const load${i} = () => import(${JSON.stringify(VIRTUAL_CONTENT_PREFIX + locale)});
for (const file of ${JSON.stringify(files)}) allModules['/content/' + file] = () => load${i}().then((m) => ({ default: m.default[file] }));`).join('\n')}`;
}

// Reads the stylesheets of a finished client build for inlinePageStyles, each
// one once. `base` is Vite's public base, which the links in a page start with.
export function createSheetReader(clientDir, base = '/') {
  const sheets = new Map();
  return (href) => {
    if (!sheets.has(href)) {
      let sheet = null;
      if (href.startsWith(base) && !href.startsWith('//')) {
        const file = path.join(clientDir, decodeURIComponent(href.slice(base.length).split(/[?#]/)[0]));
        if (fs.existsSync(file)) sheet = prepareSheet(fs.readFileSync(file, 'utf8'), href);
      }
      sheets.set(href, sheet);
    }
    return sheets.get(href);
  };
}

// List every *.vue basename under a directory (recursive). Mirrors the
// import.meta.glob discovery the runtime registries use.
function collectVueBasenames(dir) {
  const names = new Set();
  if (!fs.existsSync(dir)) return names;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.vue')) {
        names.add(entry.name.replace(/\.vue$/i, ''));
      }
    }
  };
  walk(dir);
  return names;
}

// Build-time components[] validation: every name referenced by a page must
// resolve to a bundled, site-local, or extension-manifest component — the
// same namespace the runtime resolver searches. At runtime an unknown name
// silently drops the section in production (the resolver's warnings are
// DEV-gated), which is the fleet's #1 documented authoring trap; here it
// fails the build with the page and name instead. Exported for tests.
export function collectComponentRefProblems({ pagesByLocale = {}, bundledNames, siteNames, extensions = [] }) {
  const bundled = bundledNames instanceof Set ? bundledNames : new Set(bundledNames || []);
  const site = siteNames instanceof Set ? siteNames : new Set(siteNames || []);
  const bySlug = new Map(extensions.map((e) => [e.slug, e.componentNames]));
  const extensionNames = new Set(extensions.flatMap((e) => [...e.componentNames]));
  const allKnown = new Set([...bundled, ...site, ...extensionNames]);
  const lowerToCanonical = new Map([...allKnown].map((n) => [n.toLowerCase(), n]));

  const problems = [];
  for (const [locale, pages] of Object.entries(pagesByLocale)) {
    for (const [pageId, page] of Object.entries(pages || {})) {
      const components = Array.isArray(page?.components) ? page.components : [];
      components.forEach((entry, index) => {
        let name = '';
        let source = '';
        if (typeof entry === 'string') {
          name = entry.trim();
        } else if (entry && typeof entry === 'object') {
          name = typeof entry.name === 'string' ? entry.name.trim() : '';
          source = typeof entry.source === 'string' ? entry.source.trim() : '';
        }
        if (!name) return;
        if (!source && name.includes(':')) {
          [source, name] = [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)];
        }

        const where = `pages/${pageId}.json (locale ${locale}) components[${index}]`;
        if (source === 'site') {
          if (!site.has(name)) {
            problems.push(`- ${where}: "site:${name}" — no site/components/${name}.vue exists`);
          }
          return;
        }
        if (source) {
          const extSet = bySlug.get(source);
          if (!extSet) {
            problems.push(`- ${where}: unknown extension source "${source}" (registered: ${[...bySlug.keys()].join(', ') || 'none'})`);
          } else if (!extSet.has(name)) {
            problems.push(`- ${where}: extension "${source}" declares no component "${name}"`);
          }
          return;
        }
        if (!allKnown.has(name)) {
          const suggestion = lowerToCanonical.get(name.toLowerCase());
          problems.push(
            `- ${where}: unknown component "${name}"${suggestion ? ` (did you mean "${suggestion}"?)` : ''}`,
          );
        }
      });
    }
  }
  return problems;
}

export default function cmsPlugin(options = {}) {
  const {
    siteDir: siteDirOption = './site',
    frameworkRoot: frameworkRootOption = __dirname,
    themes: themePackages = [],
    extensions: extensionPackages = [],
    initialStateTrims: initialStateTrimOption = [],
  } = options;
  // The previous `locales` option is no longer accepted: per-site available
  // locales are now discovered from on-disk content directories. Passing
  // `locales` is silently ignored (kept here as a destructure to swallow it
  // gracefully; the `SUPPORTED_LOCALES` constant remains exported only for
  // any consumer that imports it directly).

  // These are resolved relative to the project cwd at config time
  let siteDir;
  let siteRoot; // project root — parent of siteDir
  // Vite's root. The site root, except in cms-ssg-build's parallel mode,
  // where each shard gets its own (see CMS_SSG_ROOT below).
  let viteRoot;
  let frameworkRoot;
  let siteConfig;
  let baseLocale = 'en';
  let availableLocales = [];
  let pagePaths;
  let metadata;
  let tempIndexPath;
  let tempEntryPath;
  let variantCacheDir;
  let variantManifestPath;
  let imageVariantWidths = [];
  // Site-supplied initialStateTrim module specifiers, resolved at config time
  // to something the generated entry (written into siteRoot) can import.
  let initialStateTrims = [];
  // Closure-scoped (NOT this._isDevServer): Vite 8 binds configureServer to a
  // shared minimal context, not the object buildEnd/closeBundle see, so a
  // property stashed on `this` in one hook is invisible in the others.
  let isDevServer = false;
  // Vite's public base and the client build's output directory, for the pages'
  // stylesheets. Not set by the SSR build, whose outDir is vite-ssg's own.
  let publicBase = '/';
  let clientOutDir;
  let readSheet;
  let fetchGoogleFonts;
  // `site.inlineStyles: false` keeps blocking stylesheet links and the themes'
  // Google Fonts @imports.
  const inlinesStyles = () => siteConfig?.site?.inlineStyles !== false;
  // The current build's resolved `build` options, for writeBundle on a Vite
  // without per-environment config.
  let resolvedBuildOptions;

  // What the index.html template is filled with. The home-screen icon is linked
  // only when cms-generate-public-assets has made it: a link to a missing file
  // is a 404 on every visit.
  const templateData = () => ({
    site: metadata.siteTitle,
    siteDescription: metadata.siteDescription,
    siteUrl: metadata.siteUrl,
    siteGoogleId: metadata.siteGoogleId,
    siteSameAsList: metadata.siteSameAsList,
    siteOrganization: metadata.siteOrganization,
    manifestThemeColor: metadata.manifestThemeColor,
    hasAppleTouchIcon: fs.existsSync(path.join(siteRoot, 'public', 'apple-touch-icon.png')),
  });

  const writeTempFiles = () => {
    // Write entry file (with optional external theme registrations)
    fs.writeFileSync(tempEntryPath, buildEntrySource(themePackages, extensionPackages, initialStateTrims), 'utf-8');

    // Write index.html with site metadata injected and script src pointing
    // at the entry file
    const template = readIndexTemplate(frameworkRoot);
    const html = renderTemplate(template, templateData());

    const processed = html.replace(
      /<script\s+type="module"\s+src="\/src\/main\.js"\s*>\s*<\/script>/,
      `<script type="module" src="/${ENTRY_FILENAME}"></script>`
    );

    fs.writeFileSync(tempIndexPath, processed, 'utf-8');
  };

  const cleanupTempFiles = () => {
    for (const p of [tempIndexPath, tempEntryPath]) {
      if (p && fs.existsSync(p)) {
        try { fs.unlinkSync(p); } catch { /* noop */ }
      }
    }
  };

  // Recursively mirror files from src → dest, skipping any file that already
  // exists in dest (so site-specific files win over framework defaults).
  const mirrorDir = (src, dest) => {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        mirrorDir(srcPath, destPath);
      } else if (entry.isFile()) {
        if (!fs.existsSync(destPath)) {
          fs.copyFileSync(srcPath, destPath);
        }
      }
    }
  };

  const syncPublicDir = () => {
    const sitePublicDir = path.join(siteRoot, 'public');
    const frameworkPublicDir = path.join(frameworkRoot, 'public');
    mirrorDir(frameworkPublicDir, sitePublicDir);
  };

  // Generate robots.txt and sitemap.xml from the inflated site config and
  // write them to siteRoot/public/. Runs after syncPublicDir so dynamic
  // output overwrites any framework or stale static copy. Sites pick up
  // changes by rebuilding (the existing edit-JSON-rebuild-deploy flow).
  // Skip the write when content is unchanged: siteRoot/public/ may be
  // git-tracked, and a plain `vite dev` session should not churn mtimes on
  // tracked files.
  const writeFileIfChanged = (filePath, content) => {
    try {
      if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf-8') === content) return;
    } catch { /* unreadable → fall through to write */ }
    fs.writeFileSync(filePath, content, 'utf-8');
  };

  const writeSeoFiles = ({ removeStale = true } = {}) => {
    const sitePublicDir = path.join(siteRoot, 'public');
    fs.mkdirSync(sitePublicDir, { recursive: true });

    const sitemapXml = buildSitemap(siteConfig, { availableLocales, baseLocale });
    const sitemapPath = path.join(sitePublicDir, 'sitemap.xml');
    if (sitemapXml) {
      writeFileIfChanged(sitemapPath, sitemapXml);
    } else if (fs.existsSync(sitemapPath)) {
      if (removeStale) {
        // Stale sitemap from a previous build (e.g. site.url was removed, or
        // every page is now draft). Drop it so crawlers don't get a list of
        // URLs that no longer apply.
        try { fs.unlinkSync(sitemapPath); } catch { /* noop */ }
      } else {
        // Dev session: never delete a (possibly tracked) file over what may
        // be a transient config typo — a build will reconcile it.
        console.warn('[@koehler8/cms] sitemap.xml is stale (no site.url, or the whole site is draft); left in place — the next build will remove it.');
      }
    }

    const sitemapUrl = sitemapXml ? getSitemapUrl(siteConfig) : '';
    const robotsBody = buildRobotsTxt(siteConfig, sitemapUrl);
    writeFileIfChanged(path.join(sitePublicDir, 'robots.txt'), robotsBody);

    // Web App Manifest. The template emits <link rel="manifest"> on every
    // page; browsers use this to enable Add-to-Home-Screen + control
    // splash colors when the site is launched from a homescreen icon.
    // Default icons are listed only if generate-public-assets (which runs
    // before the build) actually put them in public/.
    const manifest = buildWebAppManifest(siteConfig, {
      iconExists: (src) => fs.existsSync(path.join(sitePublicDir, src.replace(/^\/+/, ''))),
    });
    writeFileIfChanged(
      path.join(sitePublicDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    );
  };

  const cmsCore = {
    name: '@koehler8/cms',
    enforce: 'pre',

    async config(userConfig, env) {
      isDevServer = env?.command === 'serve';
      // Resolve absolute paths
      frameworkRoot = path.resolve(frameworkRootOption);
      siteDir = path.isAbsolute(siteDirOption)
        ? siteDirOption
        : path.resolve(process.cwd(), siteDirOption);
      siteRoot = path.dirname(siteDir);
      // cms-ssg-build runs shards in parallel only when each has its own Vite
      // root (CMS_SSG_ROOT, an empty directory it creates per shard). Two
      // things in a build are keyed to the root and would otherwise be shared
      // by concurrent shards: the generated index.html + entry, which every
      // build writes and deletes again in buildEnd, and vite-ssg's
      // `<root>/.vite-ssg-temp`, which every vite-ssg build deletes WHOLE at
      // its start and end (so one shard would delete another's server bundle
      // mid-render). Everything else stays on the site: content and assets go
      // through absolute aliases, publicDir and envDir are pinned to siteRoot,
      // and the client outDir is absolute. Unset → root is siteRoot, as ever.
      viteRoot = !isDevServer && process.env.CMS_SSG_ROOT
        ? path.resolve(process.env.CMS_SSG_ROOT)
        : siteRoot;
      tempIndexPath = path.join(viteRoot, 'index.html');
      tempEntryPath = path.join(viteRoot, ENTRY_FILENAME);
      variantCacheDir = computeVariantCacheDir(siteRoot, siteDir);
      variantManifestPath = path.join(variantCacheDir, '.manifest.json');

      // Resolve initialStateTrims to specifiers the generated entry can import.
      // A relative path that does not exist is a HARD failure at config time:
      // this hook's failure mode is an invisibly-larger payload, so a typo must
      // not degrade to a silent no-op.
      initialStateTrims = (Array.isArray(initialStateTrimOption) ? initialStateTrimOption : [initialStateTrimOption])
        .filter((spec) => typeof spec === 'string' && spec.trim())
        .map((spec) => {
          const trimmed = spec.trim();
          // Bare package specifier — hand it to the bundler untouched.
          if (!trimmed.startsWith('.') && !path.isAbsolute(trimmed)) return trimmed;
          const abs = path.isAbsolute(trimmed) ? trimmed : path.resolve(siteRoot, trimmed);
          if (!fs.existsSync(abs)) {
            throw new Error(
              `[cms] initialStateTrims: no such file: ${trimmed}\n` +
              `  resolved to: ${abs}\n` +
              `  (paths are resolved relative to the project root, ${siteRoot})`,
            );
          }
          // Relative to where the generated entry is written (viteRoot).
          const rel = path.relative(viteRoot, abs).split(path.sep).join('/');
          return rel.startsWith('.') ? rel : `./${rel}`;
        });

      // Invalid extension manifests fail the build here, loudly, instead of
      // being silently skipped in the visitor's browser. The returned info
      // (slug + declared component names) feeds components[] validation below.
      const extensionManifestInfo = await validateExtensionManifests(extensionPackages, siteRoot, frameworkRoot);

      // Load site config at config-resolution time (needed for SSG routes + HTML injection)
      const contentDir = path.join(siteDir, 'content');
      const contentConfigPath = path.join(contentDir, 'content.config.json');
      const contentConfig = fs.existsSync(contentConfigPath)
        ? JSON.parse(fs.readFileSync(contentConfigPath, 'utf-8'))
        : {};
      baseLocale = contentConfig.baseLocale || 'en';
      const configDir = path.join(contentDir, baseLocale);
      siteConfig = loadSplitConfig(configDir);
      if (!siteConfig) {
        throw new Error(`[@koehler8/cms] site config not found at ${configDir}`);
      }
      // Discover locales actually present on disk: any directory under
      // content/ that has at least one of `site.json`, `shared.json`, or
      // a `pages/` subdir is treated as a real locale. (Earlier the check
      // required `site.json` specifically — too strict for sites that
      // author per-locale page overrides without overriding the site
      // metadata, which is the common pattern for translation-only locale
      // dirs.)
      const localeDirHasContent = (dir) =>
        fs.existsSync(path.join(dir, 'site.json'))
        || fs.existsSync(path.join(dir, 'shared.json'))
        || fs.existsSync(path.join(dir, 'pages'));
      availableLocales = fs.existsSync(contentDir)
        ? fs
            .readdirSync(contentDir, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
            .filter((name) => localeDirHasContent(path.join(contentDir, name)))
            .sort()
        : [];
      pagePaths = collectPagePaths(siteConfig);
      metadata = extractSiteMetadata(siteConfig);
      imageVariantWidths = resolveImageVariantConfig(siteConfig).widths;

      // Unknown components[] references fail the build. Every locale's pages
      // are checked — locale files can define their own component lists, and
      // translation-only locale dirs may carry pages without a site.json.
      const pagesByLocale = { [baseLocale]: siteConfig.pages || {} };
      for (const locale of availableLocales) {
        if (locale === baseLocale) continue;
        const pagesDir = path.join(contentDir, locale, 'pages');
        if (!fs.existsSync(pagesDir)) continue;
        const localePages = {};
        for (const file of fs.readdirSync(pagesDir)) {
          if (!file.endsWith('.json')) continue;
          try {
            localePages[file.replace('.json', '')] = inflateFlatConfig(
              JSON.parse(fs.readFileSync(path.join(pagesDir, file), 'utf-8')),
            );
          } catch {
            /* unparseable page JSON surfaces via the real config load */
          }
        }
        pagesByLocale[locale] = localePages;
      }
      const bundledComponentNames = collectVueBasenames(path.join(frameworkRoot, 'src', 'components'));
      bundledComponentNames.delete('Home'); // page wrapper, not addressable from components[]
      const componentProblems = collectComponentRefProblems({
        pagesByLocale,
        bundledNames: bundledComponentNames,
        siteNames: collectVueBasenames(path.join(siteDir, 'components')),
        extensions: extensionManifestInfo,
      });
      if (componentProblems.length) {
        throw new Error(
          `[@koehler8/cms] Unknown component reference(s) in components[] — these sections would silently render nothing:\n${componentProblems.join('\n')}`,
        );
      }

      // Contact-form shape check: a page with contact content but no valid
      // form action renders a disabled form. Warn (not fatal) so the
      // operator finds out at build time, not from a visitor.
      for (const [locale, localePages] of Object.entries(pagesByLocale)) {
        for (const [pageId, page] of Object.entries(localePages || {})) {
          const contact = page?.content?.contact;
          if (!contact || typeof contact !== 'object') continue;
          const action = contact.form?.action;
          if (typeof action !== 'string' || !/^https?:\/\//i.test(action.trim())) {
            console.warn(
              `[@koehler8/cms] pages/${pageId}.json (locale ${locale}): content.contact has no valid form.action URL — the contact form will render disabled.`,
            );
          }
        }
      }

      const extensionsDir = path.join(frameworkRoot, 'extensions');
      const extensionSetupFiles = collectExtensionSetupFiles(extensionsDir);

      const isTestEnv = process.env.VITEST === 'true';
      const siteOnPageRendered = userConfig?.ssgOptions?.onPageRendered;

      return {
        resolve: {
          alias: {
            '@cms-site': siteDir,
            '@cms-framework': frameworkRoot,
            '@cms-variant-cache': variantCacheDir,
            '@': path.join(frameworkRoot, 'src'),
            '@extensions': extensionsDir,
          },
        },
        // Static framework-version literal for src/utils/appInfo.js — the old
        // `package.json?raw` import shipped the framework's entire manifest
        // (deps, exports map) as a string in every client bundle to read one
        // field. A real VITE_APP_VERSION env var still wins.
        define: {
          'import.meta.env.VITE_APP_VERSION': JSON.stringify(
            process.env.VITE_APP_VERSION
              || JSON.parse(fs.readFileSync(path.join(frameworkRoot, 'package.json'), 'utf-8')).version
              || '0.0.0',
          ),
        },
        optimizeDeps: {
          // vue and vue-router MUST NOT be pre-bundled (inlined) into
          // @koehler8/cms chunks — if they are, .vue components served raw
          // from node_modules get a different vue-router instance than
          // the one ViteSSG used, and <RouterView> can't find the
          // injected router context (renders empty).
          exclude: ['vue', 'vue-router', 'pinia', '@koehler8/cms', ...extensionPackages],
          include: [
            // Auto-discovered CJS deps from extension packages.
            // Extensions may depend on ESM packages that import CJS modules;
            // these must be pre-bundled for proper default-export shims.
            // (ajv is no longer here: manifest validation moved to build
            // time in this plugin, so the runtime never imports it.)
            ...discoverExtensionCjsDeps(extensionPackages, siteRoot),
          ],
        },
        root: viteRoot,
        // A shard root holds only the generated entry, so .env files are
        // still read from the site (Vite's envDir defaults to the root).
        ...(viteRoot !== siteRoot ? { envDir: siteRoot } : {}),
        // Site repo's public dir contains generated favicon/logo/og-image.
        // The plugin mirrors framework public files into it during
        // configResolved so fonts, maps, etc. are also available.
        publicDir: path.join(siteRoot, 'public'),
        build: {
          modulePreload: false,
          // `cms-ssg-build` renders each route shard as a separate build into
          // its own outDir (e.g. `.cms-ssg/dist-0`), then merges them into
          // `dist/`. Honor the override for the CLIENT build only — vite-ssg's
          // SSR build sets its own temp outDir and then imports the server
          // bundle back from there, so overriding it would break that import.
          ...(process.env.CMS_SSG_OUTDIR && !(env?.isSsrBuild || userConfig?.build?.ssr)
            ? { outDir: path.resolve(siteRoot, process.env.CMS_SSG_OUTDIR) }
            : {}),
          rollupOptions: {
            input: tempIndexPath,
            output: {
              manualChunks(id) {
                if (
                  id.includes('node_modules/vue/') ||
                  id.includes('node_modules/vue-router/') ||
                  id.includes('node_modules/pinia/')
                ) {
                  return 'vendor-vue';
                }
                if (
                  id.includes('node_modules/chart.js/') ||
                  id.includes('node_modules/chartjs-plugin-datalabels/') ||
                  id.includes('node_modules/vue-chartjs/')
                ) {
                  return 'vendor-charts';
                }
              },
            },
          },
        },
        ssr: {
          // Extension packages contain .vue SFCs and JSON imports that Node's
          // native ESM resolver cannot handle.  Marking them as noExternal
          // tells Vite to bundle them during SSR so its Vue/JSON plugins
          // process the files instead of Node.
          noExternal: ['@koehler8/cms', ...themePackages, ...extensionPackages],
        },
        test: {
          environment: 'happy-dom',
          globals: true,
          include: ['tests/**/*.spec.{js,ts}', 'extensions/*/tests/**/*.spec.{js,ts}'],
          setupFiles: extensionSetupFiles,
        },
        ssgOptions: {
          dirStyle: 'nested',
          // Cap vite-ssg's render pool (default is 20). The SSG pre-render
          // leaves a fixed retained cost per route (one jsdom document survives
          // each page inside vite-ssg's loop), so peak heap is dominated by that
          // accumulation rather than the concurrent batch — but a smaller pool
          // still trims the transient working set layered on top and makes peak
          // more predictable on large multi-locale sites. This is a mitigation,
          // not the bound; see SSG-MEMORY-PLAN.md for the durable fix.
          concurrency: 8,
          // Every page brings the styles it uses (scripts/ssg-build/pageStyles.mjs).
          async onPageRendered(route, html, appCtx) {
            const page = await siteOnPageRendered?.(route, html, appCtx) || html;
            if (!inlinesStyles()) return page;
            if (!readSheet) {
              // A `--build-once` shard renders into its own directory from a
              // client build that is somewhere else.
              const handoff = process.env.CMS_SSG_BUILD_ONCE_HANDOFF;
              readSheet = createSheetReader(
                handoff ? JSON.parse(fs.readFileSync(handoff, 'utf8')).clientOut : clientOutDir,
                publicBase,
              );
            }
            return inlinePageStyles(page, readSheet);
          },
          // After vite-ssg pre-renders every route, copy the rendered
          // dist/404/index.html to dist/404.html — the not-found target
          // hosts point their catch-all at. (GitHub-Pages-style hosts
          // auto-serve it at HTTP 404; AWS Amplify does NOT — it needs the
          // fleet's customRule `/<*>` → `/404.html` @ `404`, which Amplify
          // implements as a 302 redirect. Measured 2026-08-16.)
          onFinished() {
            const distDir = path.join(siteRoot, process.env.CMS_SSG_OUTDIR || 'dist');
            const nestedNotFound = path.join(distDir, '404', 'index.html');
            const flatNotFound = path.join(distDir, '404.html');
            if (fs.existsSync(nestedNotFound)) {
              try {
                fs.copyFileSync(nestedNotFound, flatNotFound);
              } catch (err) {
                console.warn(`[@koehler8/cms] failed to write 404.html: ${err.message}`);
              }
            }
          },
          includedRoutes(paths) {
            // /404 is the not-found landing page (rendered via the
            // catch-all + NotFound component). onFinished above copies
            // dist/404/index.html to dist/404.html; the host's catch-all
            // rule sends unmatched URLs there. (On AWS Amplify that rule is
            // a 302 redirect — its `404` rule type redirects rather than
            // rewriting, and it has no native 404.html fallback. Measured
            // 2026-08-16; the page's noindex meta covers the SEO side.)
            const staticRoutes = new Set(['/404']);
            pagePaths.forEach((routePath) => staticRoutes.add(routePath));

            // Pre-render every page under each non-base locale prefix that
            // actually has a content directory on disk. The base locale is
            // served at the unprefixed path (it's already covered by
            // staticRoutes) — emitting `/{baseLocale}/path` would create
            // duplicate URLs that all render the same content.
            const localePrefixes = availableLocales.filter((l) => l !== baseLocale);
            const localizedRoutes = new Set();
            localePrefixes.forEach((locale) => {
              pagePaths.forEach((routePath) => {
                const localized =
                  routePath === '/' ? `/${locale}` : `/${locale}${routePath}`;
                localizedRoutes.add(localized);
              });
            });

            const candidates = [
              ...paths.filter((routePath) => !routePath.includes(':')),
              ...Array.from(staticRoutes),
              ...Array.from(localizedRoutes),
            ];
            const allRoutes = Array.from(new Set(candidates));

            // Opt-in durable memory bound: when `cms-ssg-build` sets
            // CMS_SSG_SHARD=k/N in the environment, render only this shard's
            // slice of routes so peak SSG heap is bounded by slice size, not
            // total route count. Unset (the normal `vite-ssg build` path) →
            // the full list, byte-identical to before. (applyRouteShard keeps
            // /404 in every shard so each can emit its own 404.html.)
            return applyRouteShard(allRoutes, process.env.CMS_SSG_SHARD);
          },
        },
      };
    },

    resolveId(id) {
      if (VIRTUAL_IDS.has(id) || id.startsWith(VIRTUAL_CONTENT_PREFIX)) {
        return resolved(id);
      }
      return null;
    },

    async load(id, options) {
      if (!isResolvedVirtual(id)) return null;
      const virtualId = id.slice(1); // strip leading \0

      if (virtualId.startsWith(VIRTUAL_CONTENT_PREFIX)) {
        const groups = groupContentFiles(listContentFiles(path.join(siteDir, 'content')), baseLocale);
        return buildContentModuleSource(groups.get(virtualId.slice(VIRTUAL_CONTENT_PREFIX.length)) || []);
      }

      if (virtualId === VIRTUAL_THEME_VARS) {
        // Build a stylesheet by deriving CSS variables from each registered
        // theme's manifest at build time. We resolve the theme package via
        // the site's node_modules (createRequire from siteRoot) and import
        // its pure manifest through the package's `./config` exports field
        // (which points at theme.config.js — sidestepping any Vite-only
        // imports the theme's index.js may have, e.g. `?inline` CSS or a
        // side-effect `import './theme.css'`). The bundled `base` theme is
        // always included so sites without a `themes` option still get a
        // sync theme.
        const { buildCssVarMap, renderCssVarRule } = await import(
          './src/themes/buildCssVarMap.js'
        );
        const baseManifestModule = await import('./themes/base/theme.config.js');
        const baseManifest = baseManifestModule.default || baseManifestModule;

        const requireFromSite = createRequire(path.join(siteRoot, 'package.json'));

        const blocks = [];
        const seen = new Set();

        const addManifest = (manifest, sourceLabel) => {
          if (!manifest || typeof manifest !== 'object') return;
          const slug = typeof manifest.slug === 'string' ? manifest.slug.trim().toLowerCase() : '';
          if (!slug || seen.has(slug)) return;
          seen.add(slug);
          const vars = buildCssVarMap(manifest);
          if (Object.keys(vars).length === 0) return;
          const selector = `:root[data-site-theme="${slug}"]`;
          blocks.push(`/* ${sourceLabel} */\n${renderCssVarRule(selector, vars)}`);
        };

        addManifest(baseManifest, '@koehler8/cms (base)');

        for (const pkg of themePackages) {
          let manifestPath;
          try {
            manifestPath = requireFromSite.resolve(`${pkg}/config`);
          } catch (err) {
            this.warn(`[cms-vite-plugin] Theme "${pkg}" does not expose a "./config" export pointing at theme.config.js; skipping. (${err.message})`);
            continue;
          }
          let manifest;
          try {
            const mod = await import(pathToFileURL(manifestPath).href);
            manifest = mod.default || mod.manifest || mod;
          } catch (err) {
            this.warn(`[cms-vite-plugin] Failed to load theme manifest from "${pkg}": ${err.message}`);
            continue;
          }
          addManifest(manifest, pkg);
        }

        return blocks.join('\n\n') + '\n';
      }

      if (virtualId === VIRTUAL_CONFIG) {
        // The dev server and the server build read files one by one, as they
        // are asked for; only a visitor's browser pays per request.
        const contentMap = isDevServer || options?.ssr
          ? "const allModules = import.meta.glob('@cms-site/content/**/*.json');"
          : buildContentMapSource(groupContentFiles(listContentFiles(path.join(siteDir, 'content')), baseLocale));
        return `
import { createConfigLoader } from '@koehler8/cms/utils/loadConfig';
${contentMap}
const loader = createConfigLoader(allModules);
export const loadConfigData = loader.loadConfigData;
export const mergeConfigTrees = loader.mergeConfigTrees;
export const cloneConfig = loader.cloneConfig;
// availableLocales + baseLocale are emitted as build-time literals derived
// from the same on-disk discovery the plugin uses for SSG includedRoutes
// and sitemap generation. This guarantees the runtime sees the exact same
// locale list as the build, regardless of glob-based heuristics.
export const availableLocales = ${JSON.stringify(availableLocales)};
export const baseLocale = ${JSON.stringify(baseLocale)};
// The resolved image-variant width matrix (site.imageVariants.widths or the
// pipeline default) — the single source of truth useResponsiveImage builds
// srcsets from, so components can never request widths the pipeline doesn't
// generate.
export const imageVariantWidths = ${JSON.stringify(imageVariantWidths)};
`;
      }

      if (virtualId === VIRTUAL_STYLES) {
        return `
import { createSiteStyleLoader } from '@koehler8/cms/utils/siteStyles';
const styleModules = import.meta.glob('@cms-site/style.css');
const loader = createSiteStyleLoader(styleModules);
export const ensureSiteStylesLoaded = loader.ensureSiteStylesLoaded;
`;
      }

      if (virtualId === VIRTUAL_SITE_COMPONENTS) {
        // Eager glob — Vite resolves each match at build time and inlines
        // the imported components. The result is a bare object literal of
        // the form { './path/to/Foo.vue': ModuleLike } that componentRegistry
        // re-keys by basename.
        return `
const modules = import.meta.glob('@cms-site/components/**/*.vue', { eager: true });
export default modules;
`;
      }

      if (virtualId === VIRTUAL_ASSETS) {
        return buildAssetResolverSource();
      }

      return null;
    },

    async transform(code, id) {
      // Strip plaintext draftPassword from any site.json under content/
      // before it lands in the bundle. The runtime reads the resulting
      // draftPasswordHash via siteData and verifies user input against
      // the hash. enforce: 'pre' on this plugin runs the transform before
      // Vite's built-in JSON plugin converts the file to a JS module.
      if (!id) return null;
      if (!isDevServer && code.includes('fonts.googleapis.com') && /\.css(?:$|\?)|[?&]type=style/.test(id) && inlinesStyles()) {
        fetchGoogleFonts ??= createGoogleFontsFetcher({
          cacheDir: path.join(siteRoot, 'node_modules', '.cache', '@koehler8', 'cms', 'google-fonts'),
          warn: (message) => this.warn(`[@koehler8/cms] ${message}`),
        });
        const withFonts = await inlineGoogleFonts(code, fetchGoogleFonts);
        return withFonts == null ? null : { code: withFonts, map: null };
      }
      const idPath = id.split('?')[0];
      if (!idPath.endsWith('/site.json')) return null;
      if (!idPath.includes(`${path.sep}content${path.sep}`) && !idPath.includes('/content/')) {
        return null;
      }
      const transformed = await transformSiteJson(code);
      if (transformed == null) return null;
      return { code: transformed, map: null };
    },

    async buildStart() {
      // Generate image variants into the cache dir BEFORE the VIRTUAL_ASSETS
      // load() block runs its import.meta.glob — that glob picks up the cache
      // files and surfaces them as Vite-pipelined assets (hashed, emitted to
      // dist/assets/) at build, or served straight from disk during dev.
      //
      // Errors here are warned, not thrown — a broken variant pipeline should
      // not kill the entire build. Sites without source images (no img dir,
      // empty img dir) are no-ops.
      const siteImgDir = path.join(siteDir, 'assets', 'img');

      // Strict deprecation: warn loudly if the legacy _source/ dir exists.
      // Pipeline only reads the flat dir — sites that haven't migrated will
      // see broken image URLs until the originals move up a level.
      const legacySourceDir = path.join(siteImgDir, '_source');
      if (fs.existsSync(legacySourceDir)) {
        this.warn(
          `[@koehler8/cms] Found legacy site/assets/img/_source/ directory.`
          + ` Image originals live directly in site/assets/img/ and variants`
          + ` generate at build time into node_modules/.cache/. Move the`
          + ` originals from _source/ up into site/assets/img/, delete any`
          + ` committed pre-generated variants ({name}-{width}.{ext} files),`
          + ` and remove _source/. The pipeline is NOT reading from _source/`
          + ` — image URLs will 404 until you migrate.`,
        );
      }

      try {
        const variantConfig = resolveImageVariantConfig(siteConfig);
        const jobs = planVariantJobsFromFlatDir({
          siteImgDir,
          config: variantConfig,
        });
        await reconcileVariantCache({
          jobs,
          cacheDir: variantCacheDir,
          manifestPath: variantManifestPath,
          currentConfig: variantConfig,
          log: (msg) => this.warn(`[@koehler8/cms image-variants] ${msg}`),
        });
      } catch (err) {
        this.warn(`[@koehler8/cms image-variants] generation failed: ${err.message}`);
      }
    },

    configResolved(resolvedConfig) {
      resolvedBuildOptions = resolvedConfig?.build;
      publicBase = resolvedConfig?.base || '/';
      if (!resolvedBuildOptions?.ssr) {
        clientOutDir = path.resolve(resolvedConfig?.root || viteRoot || siteRoot, resolvedBuildOptions?.outDir || 'dist');
      }

      // Write temp files as soon as config is resolved so vite-ssg's
      // detectEntry (which runs before Vite's build lifecycle) finds them.
      writeTempFiles();

      // Mirror framework's public/ into the site's public/ so fonts, maps,
      // etc. end up in dist. Site-specific files (favicon.ico, logo.png,
      // og-image.jpg written by generate-public-assets) win over any
      // accidental collisions because we skip files that already exist.
      syncPublicDir();

      // robots.txt and sitemap.xml are generated from the inflated site
      // config (so per-site draft state regenerates on every build). Dev
      // sessions write-if-changed only and never delete (public/ may be
      // git-tracked; a config typo mid-session must not remove files).
      writeSeoFiles({ removeStale: !isDevServer });
    },

    buildEnd() {
      // Only clean up during actual builds, not dev server
      if (!isDevServer) cleanupTempFiles();
    },

    writeBundle(outputOptions) {
      // vite-ssg's client build: keep only the entries it can preload (see
      // slimSsrManifest). Vite 6+ gives each environment its own config.
      const buildOptions = this?.environment?.config?.build ?? resolvedBuildOptions;
      const outDir = outputOptions?.dir
        ?? (outputOptions?.file ? path.dirname(outputOptions.file) : undefined);
      slimSsrManifestFile(buildOptions, outDir);
    },

    closeBundle() {
      // Only clean up during actual builds, not dev server
      if (!isDevServer) cleanupTempFiles();
    },

    configureServer(server) {
      // Clean up only when the dev server actually closes
      server.httpServer?.once('close', cleanupTempFiles);
      process.once('exit', cleanupTempFiles);
      process.once('SIGINT', () => { cleanupTempFiles(); process.exit(0); });
      process.once('SIGTERM', () => { cleanupTempFiles(); process.exit(0); });

      // Serve the entry JS directly from memory so it's always available
      // even if the temp file was deleted by a stale process or race condition.
      // Use Vite's transformRequest to resolve bare module specifiers.
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0];
        if (url === `/${ENTRY_FILENAME}`) {
          try {
            // Ensure the temp file exists for Vite's module graph
            if (!fs.existsSync(tempEntryPath)) {
              fs.writeFileSync(tempEntryPath, buildEntrySource(themePackages, extensionPackages, initialStateTrims), 'utf-8');
            }
            // Let Vite transform it (resolves bare specifiers, applies plugins)
            const result = await server.transformRequest(`/${ENTRY_FILENAME}`);
            if (result) {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/javascript');
              res.end(result.code);
              return;
            }
          } catch (e) {
            // Fall through to next middleware
          }
        }
        next();
      });

      // Watch site content for HMR
      server.watcher.add(siteDir);

      // Image-variant regen on source-image change. Debounced so bulk
      // drag-and-drop adds don't trigger N pipeline runs. Writes to the
      // cache dir don't re-trigger because we early-return on those events.
      const siteImgDir = path.join(siteDir, 'assets', 'img');
      let pendingVariantRegen = null;
      const scheduleVariantRegen = () => {
        if (pendingVariantRegen) clearTimeout(pendingVariantRegen);
        pendingVariantRegen = setTimeout(async () => {
          pendingVariantRegen = null;
          try {
            const variantConfig = resolveImageVariantConfig(siteConfig);
            const jobs = planVariantJobsFromFlatDir({
              siteImgDir,
              config: variantConfig,
            });
            await reconcileVariantCache({
              jobs,
              cacheDir: variantCacheDir,
              manifestPath: variantManifestPath,
              currentConfig: variantConfig,
              log: (msg) => console.log(`[@koehler8/cms image-variants] ${msg}`),
            });
            // Invalidate the asset-resolver virtual module so its
            // import.meta.glob re-evaluates and the new variant URLs land
            // in the asset map. The full-reload below picks them up.
            const assetMod = server.moduleGraph.getModuleById(resolved(VIRTUAL_ASSETS));
            if (assetMod) server.moduleGraph.invalidateModule(assetMod);
            server.ws.send({ type: 'full-reload' });
          } catch (err) {
            console.warn(`[@koehler8/cms image-variants] regen failed: ${err.message}`);
          }
        }, 250);
      };
      const handleImageEvent = (file) => {
        if (typeof file !== 'string') return;
        // Ignore writes our own pipeline made into the cache dir.
        if (variantCacheDir && file.startsWith(variantCacheDir)) return;
        if (!file.startsWith(siteImgDir)) return;
        scheduleVariantRegen();
      };
      server.watcher.on('add', handleImageEvent);
      server.watcher.on('change', handleImageEvent);
      server.watcher.on('unlink', handleImageEvent);

      // Invalidate virtual modules when site content changes
      const invalidate = (file) => {
        // Don't double-handle image events — the dedicated handler above
        // (debounced variant regen) owns everything under site/assets/img/
        // and the cache dir, and fires its own full-reload once the fresh
        // variants exist. Handling them here too caused two full reloads per
        // image edit, the first against stale variants.
        if (variantCacheDir && file.startsWith(variantCacheDir)) return;
        if (siteImgDir && file.startsWith(siteImgDir)) return;
        if (!file.startsWith(siteDir)) return;
        for (const id of VIRTUAL_IDS) {
          const mod = server.moduleGraph.getModuleById(resolved(id));
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('change', invalidate);
      server.watcher.on('add', invalidate);
      server.watcher.on('unlink', invalidate);

      // Serve index.html on root request in dev mode
      return () => {
        server.middlewares.use(async (req, res, next) => {
          if (req.url !== '/' && req.url !== '/index.html') {
            return next();
          }

          try {
            const template = readIndexTemplate(frameworkRoot);
            let html = renderTemplate(template, templateData());

            html = html.replace(
              /<script\s+type="module"\s+src="\/src\/main\.js"\s*>\s*<\/script>/,
              `<script type="module" src="/${ENTRY_FILENAME}"></script>`
            );

            html = await server.transformIndexHtml(req.url, html, req.originalUrl);

            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/html');
            res.end(html);
          } catch (err) {
            next(err);
          }
        });
      };
    },
  };

  return [vue(), shareImagePlugin({ siteDir: siteDirOption }), cmsCore];
}
