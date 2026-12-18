// What `cms-ssg-build --build-once` copies out of vite-ssg's `build()`.
//
// vite-ssg has no "render only" mode: its `build()` always runs a client
// build and a server build before it renders a page. `--build-once` builds
// both once (buildOnceChild.mjs `build`) and then lets each shard only render
// (buildOnceChild.mjs `render`), so the render loop below is vite-ssg's, copied
// function for function from vite-ssg 28.3.0
// (`dist/shared/vite-ssg.D5Fdxh1E.mjs`, MIT, (c) Anthony Fu). Keep it a copy:
// change nothing here that vite-ssg did not change first.
//
// The copy is pinned by a fingerprint of vite-ssg's own source
// (`viteSsgFingerprint`). cms-ssg-build checks the installed vite-ssg against
// it before it builds once, and falls back to the per-shard path (vite-ssg
// itself) when it differs, so a vite-ssg upgrade makes the build slower, never
// different. tests/scripts/ssgBuildOnce.spec.js fails on the same check, which
// is the signal to re-read vite-ssg's build() and refresh this file.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';

export const MIRRORED_VITE_SSG_VERSION = '28.3.0';
export const MIRRORED_VITE_SSG_FINGERPRINT = '64ee45ef0c7654a02c6d901c6bf3a1ad7314e001ad3b95125bc5fa05e1819969';

// ---- the fingerprint ------------------------------------------------------

// The parts of vite-ssg this file copies: the build chunk from getBeasties to
// its export (build(), the render loop and every helper it calls), the state
// serializer, and the CLI's `build` options. Whitespace-normalised, so only a
// change in code counts.
export function viteSsgSourceParts(viteSsgDir) {
  const sharedDir = join(viteSsgDir, 'dist', 'shared');
  const chunks = readdirSync(sharedDir)
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => readFileSync(join(sharedDir, f), 'utf8'));
  const buildChunk = chunks.find((src) => src.includes('async function build(ssgOptions'));
  const stateChunk = chunks.find((src) => src.includes('function serializeState('));
  if (!buildChunk || !stateChunk) return null;
  const from = buildChunk.indexOf('async function getBeasties(');
  const to = buildChunk.lastIndexOf('export {');
  if (from < 0 || to < from) return null;
  const state = stateChunk.slice(0, stateChunk.indexOf('function deserializeState('));
  const cliSrc = readFileSync(join(viteSsgDir, 'dist', 'node', 'cli.mjs'), 'utf8');
  const cliFrom = cliSrc.indexOf('cli.command("build"');
  const cliTo = cliSrc.indexOf('cli.on(');
  if (cliFrom < 0 || cliTo < cliFrom) return null;
  return {
    build: buildChunk.slice(from, to),
    state,
    cli: cliSrc.slice(cliFrom, cliTo),
  };
}

export function viteSsgFingerprint(viteSsgDir) {
  let parts;
  try {
    parts = viteSsgSourceParts(viteSsgDir);
  } catch {
    return null;
  }
  if (!parts) return null;
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  return createHash('sha256')
    .update(norm(parts.build)).update('\0')
    .update(norm(parts.state)).update('\0')
    .update(norm(parts.cli))
    .digest('hex');
}

// ---- the CLI ----------------------------------------------------------------

// vite-ssg's `build` command options (dist/node/cli.mjs), parsed the way cac
// parses them for that command. Anything else is refused, as cac refuses it.
const SCRIPT_MODES = ['sync', 'async', 'defer', 'async defer'];

export function parseViteSsgArgs(argv) {
  const ssgOptions = {};
  let configFile;
  const take = (name, i, inline) => {
    if (inline !== undefined) return [inline, i];
    if (i + 1 >= argv.length) throw new Error(`option \`${name}\` needs a value`);
    return [argv[i + 1], i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.indexOf('=');
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;
    let value;
    switch (flag) {
      case '--script': [value, i] = take(flag, i, inline); ssgOptions.script = value; break;
      case '--mode': [value, i] = take(flag, i, inline); ssgOptions.mode = value; break;
      case '--base': case '-b': [value, i] = take(flag, i, inline); ssgOptions.base = value; break;
      case '--config': case '-c': [value, i] = take(flag, i, inline); configFile = value; break;
      case '--mock': ssgOptions.mock = true; break;
      default: throw new Error(`unknown option \`${raw}\``);
    }
  }
  if (ssgOptions.script && !SCRIPT_MODES.includes(ssgOptions.script)) {
    throw new Error('Invalid script option.');
  }
  return { ssgOptions, viteConfig: { configFile } };
}

// ---- vite-ssg 28.3.0, dist/shared/vite-ssg.D5Fdxh1E.mjs ----------------------

// vite-ssg's optional packages, imported by name at the moment it needs them,
// as vite-ssg does. Through a variable only so that a bundler (vitest) does not
// try to resolve them up front.
const importOptional = (name) => import(name);

export async function getBeasties(outDir, options = {}) {
  try {
    const BeastiesClass = (await importOptional('beasties')).default;
    return new BeastiesClass({
      path: outDir,
      logLevel: 'warn',
      external: true,
      inlineFonts: true,
      preloadFonts: true,
      ...options,
    });
  } catch {
  }
}

export function renderPreloadLinks(document, modules, ssrManifest) {
  const seen = new Set();
  const preloadLinks = [];
  Array.from(modules).forEach((id) => {
    const files = ssrManifest[id] || [];
    files.forEach((file) => {
      if (!preloadLinks.includes(file))
        preloadLinks.push(file);
    });
  });
  if (preloadLinks) {
    preloadLinks.forEach((file) => {
      if (!seen.has(file)) {
        seen.add(file);
        renderPreloadLink(document, file);
      }
    });
  }
}
function renderPreloadLink(document, file) {
  if (file.endsWith('.js')) {
    appendLink(document, {
      rel: 'modulepreload',
      crossOrigin: '',
      href: file,
    });
  } else if (file.endsWith('.css')) {
    appendLink(document, {
      rel: 'stylesheet',
      href: file,
    });
  }
}
function createLink(document) {
  return document.createElement('link');
}
function setAttrs(el, attrs) {
  const keys = Object.keys(attrs);
  for (const key of keys)
    el.setAttribute(key, attrs[key]);
}
function appendLink(document, attrs) {
  const exits = document.head.querySelector(`link[href='${attrs.file}']`);
  if (exits)
    return;
  const link = createLink(document);
  setAttrs(link, attrs);
  document.head.appendChild(link);
}

export function getSize(str) {
  return `${(str.length / 1024).toFixed(2)} KiB`;
}
export async function prepareHtmlFileName(filename, htmlFileName) {
  filename = filename.replace(/\\/g, '/');
  if (!htmlFileName)
    return filename;
  const newFileName = await htmlFileName(filename);
  return newFileName || filename;
}
export function routesToPaths(routes) {
  if (!routes)
    return ['/'];
  const paths = new Set();
  const getPaths = (routes2, prefix = '') => {
    prefix = prefix.replace(/\/$/g, '');
    for (const route of routes2) {
      let path = route.path;
      if (route.path != null) {
        path = prefix && !route.path.startsWith('/') ? `${prefix}${route.path ? `/${route.path}` : ''}` : route.path;
        paths.add(path);
      }
      if (Array.isArray(route.children))
        getPaths(route.children, path);
    }
  };
  getPaths(routes);
  return Array.from(paths);
}

export function DefaultIncludedRoutes(paths, _routes) {
  return paths.filter((i) => !i.includes(':') && !i.includes('*'));
}

export async function detectEntry(root) {
  const scriptSrcReg = /<script.*?src=["'](.+?)["'](?!<).*>\s*<\/script>/gi;
  const html = await fs.readFile(resolve(root, 'index.html'), 'utf-8');
  const scripts = [...html.matchAll(scriptSrcReg)];
  const [, entry] = scripts.find((matchResult) => {
    const [script] = matchResult;
    const [, scriptType] = script.match(/.*\stype=(?:'|")?([^>'"\s]+)/i) || [];
    return scriptType === 'module';
  }) || [];
  return entry || 'src/main.ts';
}
export async function resolveAlias(config, entry) {
  const resolver = config.createResolver();
  const result = await resolver(entry, config.root);
  return result || resolve(config.root, entry);
}
export function rewriteScripts(indexHTML, mode) {
  if (!mode || mode === 'sync')
    return indexHTML;
  return indexHTML.replace(/<script type="module" /g, `<script type="module" ${mode} `);
}
export async function renderHTML({
  rootContainerId,
  indexHTML,
  appHTML,
  initialState,
}) {
  const stateScript = initialState ? `
<script>window.__INITIAL_STATE__=${initialState}<\/script>` : '';
  const container = `<div id="${rootContainerId}"></div>`;
  if (indexHTML.includes(container)) {
    return indexHTML.replace(
      container,
      () => `<div id="${rootContainerId}" data-server-rendered="true">${appHTML}</div>${stateScript}`,
    );
  }
  const html5Parser = await importOptional('html5parser');
  const ast = html5Parser.parse(indexHTML);
  let renderedOutput;
  html5Parser.walk(ast, {
    enter: (node) => {
      if (!renderedOutput && node?.type === html5Parser.SyntaxKind.Tag && Array.isArray(node.attributes) && node.attributes.length > 0 && node.attributes.some((attr) => attr.name.value === 'id' && attr.value?.value === rootContainerId)) {
        const attributesStringified = [...node.attributes.map(({ name: { value: name }, value }) => `${name}="${value.value}"`)].join(' ');
        const indexHTMLBefore = indexHTML.slice(0, node.start);
        const indexHTMLAfter = indexHTML.slice(node.end);
        renderedOutput = `${indexHTMLBefore}<${node.name} ${attributesStringified} data-server-rendered="true">${appHTML}</${node.name}>${stateScript}${indexHTMLAfter}`;
      }
    },
  });
  if (!renderedOutput)
    throw new Error(`Could not find a tag with id="${rootContainerId}" to replace it with server-side rendered HTML`);
  return renderedOutput;
}
export async function formatHtml(html, formatting) {
  if (formatting === 'minify') {
    const htmlMinifier = await importOptional('html-minifier-terser');
    return await htmlMinifier.minify(html, {
      collapseWhitespace: true,
      caseSensitive: true,
      collapseInlineTagWhitespace: false,
      minifyJS: true,
      minifyCSS: true,
    });
  } else if (formatting === 'prettify') {
    const prettier = (await importOptional('prettier')).default;
    return await prettier.format(html, { semi: false, parser: 'html' });
  }
  return html;
}
export async function readFiles(...paths) {
  for (const path of paths) {
    if (existsSync(path)) {
      return {
        path,
        content: await fs.readFile(path, 'utf-8'),
      };
    }
  }
  throw new Error(`Could not find any of the following files: ${paths.join(', ')}`);
}

// ---- vite-ssg 28.3.0, dist/shared/vite-ssg.C6pK7rvr.mjs ----------------------

const UNSAFE_CHARS_REGEXP = /[<>/\u2028\u2029]/g;
const ESCAPED_CHARS = {
  '<': '\\u003C',
  '>': '\\u003E',
  '/': '\\u002F',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};
function escapeUnsafeChars(unsafeChar) {
  return ESCAPED_CHARS[unsafeChar];
}
export function serializeState(state) {
  if (state == null || Object.keys(state).length === 0)
    return null;
  try {
    return JSON.stringify(JSON.stringify(state || {})).replace(
      UNSAFE_CHARS_REGEXP,
      escapeUnsafeChars,
    );
  } catch (error) {
    console.error('[SSG] On state serialization -', error, state);
    return null;
  }
}
