// One step of `cms-ssg-build --build-once`, run by index.mjs as its own Node
// process from the site's directory:
//
//   node buildOnceChild.mjs build   client + server build, once per build
//   node buildOnceChild.mjs render  render one shard's routes from that bundle
//
// Together they are vite-ssg 28.3.0's `build()`, split where the render loop
// starts. Every line that is not plumbing is vite-ssg's own (viteSsgMirror.mjs
// holds the helpers and the fingerprint that pins them). What differs, and why:
//
//   - `build` stops after the server build and writes a handoff file naming
//     the server entry; it leaves `<root>/.vite-ssg-temp` in place, because
//     the shards import from it. index.mjs removes it once they are done, as
//     vite-ssg does at the end of its own build.
//   - `render` reads index.html and the SSR manifest from the client build's
//     outDir (the handoff's `clientOut`) and writes its pages to its own
//     outDir (CMS_SSG_OUTDIR). vite-ssg reads and writes the same dir; here
//     the client output is shared by every shard, so nothing writes into it
//     while shards read it. beasties gets the client outDir too, where the
//     stylesheets are.
//   - The CLI's 15-second force-exit after a build is kept as is.
//
// Inputs come from the environment, set by index.mjs:
//   CMS_SSG_BUILD_ONCE_HANDOFF  path of the JSON file `build` writes
//   CMS_SSG_VITE_SSG_ARGS       JSON array of vite-ssg CLI args (--mode etc.)
//   CMS_SSG_OUTDIR, CMS_SSG_SHARD, CMS_SSG_ROOT  as for a per-shard build

import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { resolve, isAbsolute, parse, join, dirname } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  parseViteSsgArgs,
  getBeasties,
  renderPreloadLinks,
  getSize,
  prepareHtmlFileName,
  routesToPaths,
  DefaultIncludedRoutes,
  detectEntry,
  resolveAlias,
  rewriteScripts,
  renderHTML,
  formatHtml,
  readFiles,
  serializeState,
} from './viteSsgMirror.mjs';

function buildLog(text, count) {
  console.log(`\n[vite-ssg] ${text}${count ? ` (${count})` : ''}`);
}

async function jsdomGlobal() {
  const viteSsgDir = process.env.CMS_SSG_VITE_SSG_DIR;
  const mod = await import(pathToFileURL(join(viteSsgDir, 'dist', 'chunks', 'jsdomGlobal.mjs')).href);
  mod.jsdomGlobal();
}

function readArgs() {
  const argv = JSON.parse(process.env.CMS_SSG_VITE_SSG_ARGS || '[]');
  return parseViteSsgArgs(argv);
}

async function runBuild() {
  const { resolveConfig, build: viteBuild, mergeConfig } = await import('vite');
  const { ssgOptions, viteConfig } = readArgs();

  const nodeEnv = process.env.NODE_ENV || 'production';
  const mode = process.env.MODE || ssgOptions.mode || nodeEnv;
  const config = await resolveConfig(viteConfig, 'build', mode, nodeEnv);
  const cwd = process.cwd();
  const root = config.root || cwd;
  const ssgOutTempFolder = resolve(root, '.vite-ssg-temp');
  const ssgOut = resolve(ssgOutTempFolder, Math.random().toString(36).substring(2, 12));
  const outDir = config.build.outDir || 'dist';
  const out = isAbsolute(outDir) ? outDir : resolve(root, outDir);
  const mergedOptions = Object.assign({}, config.ssgOptions || {}, ssgOptions);
  const {
    mock = false,
    entry = await detectEntry(root),
    base,
  } = mergedOptions;
  if (existsSync(ssgOutTempFolder))
    await fs.rm(ssgOutTempFolder, { recursive: true });
  buildLog('Build for client...');
  await viteBuild(mergeConfig(viteConfig, {
    base,
    build: {
      ssrManifest: true,
      rollupOptions: {
        input: {
          app: resolve(root, './index.html'),
        },
      },
    },
    mode: config.mode,
  }));
  if (mock) {
    await jsdomGlobal();
  }
  buildLog('Build for server...');
  process.env.VITE_SSG = 'true';
  const ssrEntry = await resolveAlias(config, entry);
  await viteBuild(mergeConfig(viteConfig, {
    base,
    build: {
      ssr: ssrEntry,
      outDir: ssgOut,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: {
        output: {
          entryFileNames: '[name].mjs',
          format: 'esm',
        },
      },
    },
    mode: config.mode,
    ssr: {
      noExternal: ['vite-ssg'],
    },
  }));
  const serverEntry = pathToFileURL(resolve(ssgOut, `${parse(ssrEntry).name}.mjs`)).href;

  await fs.writeFile(process.env.CMS_SSG_BUILD_ONCE_HANDOFF, JSON.stringify({
    serverEntry,
    clientOut: out,
    ssgOutTempFolder,
  }, null, 2));
}

async function runRender() {
  const { resolveConfig } = await import('vite');
  const { ssgOptions, viteConfig } = readArgs();
  const handoff = JSON.parse(await fs.readFile(process.env.CMS_SSG_BUILD_ONCE_HANDOFF, 'utf8'));

  const nodeEnv = process.env.NODE_ENV || 'production';
  const mode = process.env.MODE || ssgOptions.mode || nodeEnv;
  const config = await resolveConfig(viteConfig, 'build', mode, nodeEnv);
  const cwd = process.cwd();
  const root = config.root || cwd;
  const outDir = config.build.outDir || 'dist';
  const out = isAbsolute(outDir) ? outDir : resolve(root, outDir);
  const clientOut = handoff.clientOut;
  const mergedOptions = Object.assign({}, config.ssgOptions || {}, ssgOptions);
  const {
    script = 'sync',
    mock = false,
    formatting = 'none',
    includedRoutes: configIncludedRoutes = DefaultIncludedRoutes,
    onBeforePageRender,
    onPageRendered,
    onFinished,
    dirStyle = 'flat',
    includeAllRoutes = false,
    concurrency = 20,
    rootContainerId = 'app',
    htmlFileName,
  } = mergedOptions;
  const beastiesOptions = mergedOptions.beastiesOptions ?? {};
  if (mock) {
    await jsdomGlobal();
  }
  process.env.VITE_SSG = 'true';
  const {
    createApp,
    includedRoutes: serverEntryIncludedRoutes,
  } = await import(handoff.serverEntry);
  const includedRoutes = serverEntryIncludedRoutes || configIncludedRoutes;
  const { routes } = await createApp();
  let routesPaths = includeAllRoutes ? routesToPaths(routes) : await includedRoutes(routesToPaths(routes), routes || []);
  routesPaths = Array.from(new Set(routesPaths));
  buildLog('Rendering Pages...', routesPaths.length);
  const beasties = beastiesOptions !== false ? await getBeasties(clientOut, beastiesOptions) : void 0;
  if (beasties)
    console.log('[vite-ssg] Critical CSS generation enabled via `beasties`');
  const {
    path: _ssrManifestPath,
    content: ssrManifestRaw,
  } = await readFiles(
    resolve(clientOut, '.vite', 'ssr-manifest.json'),
    resolve(clientOut, 'ssr-manifest.json'),
  );
  const ssrManifest = JSON.parse(ssrManifestRaw);
  let indexHTML = await fs.readFile(resolve(clientOut, 'index.html'), 'utf-8');
  indexHTML = rewriteScripts(indexHTML, script);
  const { renderToString } = await import('vue/server-renderer');
  const { JSDOM } = await import('jsdom');
  const { renderDOMHead } = await import('@unhead/dom');

  const renderPage = async (route) => {
    try {
      const appCtx = await createApp(route);
      const { app, router, head, initialState, triggerOnSSRAppRendered, transformState = serializeState } = appCtx;
      if (router) {
        await router.push(route);
        await router.isReady();
      }
      const transformedIndexHTML = await onBeforePageRender?.(route, indexHTML, appCtx) || indexHTML;
      const ctx = {};
      const appHTML = await renderToString(app, ctx);
      await triggerOnSSRAppRendered?.(route, appHTML, appCtx);
      const renderedHTML = await renderHTML({
        rootContainerId,
        indexHTML: transformedIndexHTML,
        appHTML,
        initialState: transformState(initialState),
      });
      const jsdom = new JSDOM(renderedHTML);
      renderPreloadLinks(jsdom.window.document, ctx.modules || new Set(), ssrManifest);
      if (head)
        await renderDOMHead(head, { document: jsdom.window.document });
      const html = jsdom.serialize();
      let transformed = await onPageRendered?.(route, html, appCtx) || html;
      if (beasties)
        transformed = await beasties.process(transformed);
      const formatted = await formatHtml(transformed, formatting);
      const relativeRouteFile = `${(route.endsWith('/') ? `${route}index` : route).replace(/^\//g, '')}.html`;
      const filename = await prepareHtmlFileName(
        dirStyle === 'nested' ? join(route.replace(/^\//g, ''), 'index.html') : relativeRouteFile,
        htmlFileName,
      );
      await fs.mkdir(resolve(out, dirname(filename)), { recursive: true });
      await fs.writeFile(resolve(out, filename), formatted, 'utf-8');
      config.logger.info(`${outDir}/${filename.padEnd(15, ' ')}  ${getSize(formatted)}`);
    } catch (err) {
      throw new Error(`[vite-ssg] Error on page: ${route}\n${err.stack}`);
    }
  };

  // vite-ssg's PQueue({ concurrency }): every route queued in order, at most
  // `concurrency` in flight, the first failure ends the build.
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, routesPaths.length) }, async () => {
    while (next < routesPaths.length) {
      await renderPage(routesPaths[next++]);
    }
  }));

  const pwaPlugin = config.plugins.find((i) => i.name === 'vite-plugin-pwa')?.api;
  if (pwaPlugin && !pwaPlugin.disabled && pwaPlugin.generateSW) {
    buildLog('Regenerate PWA...');
    await pwaPlugin.generateSW();
  }
  console.log('\n[vite-ssg] Build finished.');
  await onFinished?.();
}

const step = process.argv[2];
const run = step === 'build' ? runBuild : step === 'render' ? runRender : null;
if (!run) {
  console.error(`[cms-ssg-build] buildOnceChild: unknown step "${step}" (expected build or render)`);
  process.exit(1);
}
try {
  await run();
} catch (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
}
// vite-ssg's CLI: a build that is still running 15 s after it finished has
// something misconfigured; it is ended with success, as vite-ssg ends it.
const waitInSeconds = 15;
const timeout = setTimeout(() => {
  console.log(`[vite-ssg] Build process still running after ${waitInSeconds}s. There might be something misconfigured in your setup. Force exit.`);
  process.exit(0);
}, waitInSeconds * 1e3);
timeout.unref();
