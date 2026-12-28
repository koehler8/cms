// Styles that come with the page.
//
// vite-ssg links a page's stylesheets from <head>, where each one holds the
// first paint back until it has arrived. This module rewrites a pre-rendered
// page so that nothing has to arrive: in front of every stylesheet link it puts
// a <style> with the rules of that sheet the page can use, and it turns the
// link into one that loads without blocking (`media="print"`). The generated
// entry waits for those sheets and switches them on, all at once, before the
// app mounts (src/utils/siteStyles.js), so everything the app adds later finds
// the full styles, as it did when they blocked.
//
// Two properties keep the page looking as it did:
//
//   - A rule is left out only when some name in each of its selectors (class,
//     id, element, attribute) occurs NOWHERE in the page's HTML, scripts and
//     embedded state included. Pseudo-classes and the arguments of :is(),
//     :not(), :has() are not looked at. Too much is kept rather than too little.
//   - The rules sit directly before the sheet they come from, never in one
//     block. Sheets override each other by order, and each excerpt is
//     overridden by exactly what overrides its sheet, before and after the
//     switch.
//
// A page is worked on as text: parsing it into a DOM a second time would double
// what vite-ssg keeps in memory per route.

const NAME_CHAR = /[\w-]|[^\x00-\x7F]/;
const WORDS = /(?:[\w-]|[^\x00-\x7F])+/g;

// ---- reading CSS ------------------------------------------------------------

// Index just past the string, comment, escape or bracket group starting at `i`,
// or past the single character there.
function skipToken(css, i) {
  const c = css[i];
  if (c === '\\') return i + 2;
  if (c === '"' || c === "'") {
    for (i += 1; i < css.length && css[i] !== c; i += 1) if (css[i] === '\\') i += 1;
    return i + 1;
  }
  if (c === '/' && css[i + 1] === '*') {
    const end = css.indexOf('*/', i + 2);
    return end < 0 ? css.length : end + 2;
  }
  if (c === '(' || c === '[' || c === '{') {
    // An unquoted url( may hold quotes and slashes that mean nothing.
    if (c === '(' && /url$/i.test(css.slice(Math.max(0, i - 3), i)) && !/^\s*["']/.test(css.slice(i + 1, i + 20))) {
      for (i += 1; i < css.length && css[i] !== ')'; i += 1) if (css[i] === '\\') i += 1;
      return i + 1;
    }
    const close = { '(': ')', '[': ']', '{': '}' }[c];
    i += 1;
    while (i < css.length && css[i] !== close) i = skipToken(css, i);
    return i + 1;
  }
  return i + 1;
}

function splitTopLevel(text, separator) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < text.length;) {
    if (text[i] === separator) {
      parts.push(text.slice(from, i));
      from = i + 1;
      i += 1;
    } else i = skipToken(text, i);
  }
  parts.push(text.slice(from));
  return parts;
}

function wordsIn(text) {
  return text.match(WORDS) || [];
}

// Read an identifier at `i`, resolving CSS escapes: `md\:flex` → "md:flex".
function readIdent(text, i) {
  let name = '';
  while (i < text.length) {
    if (text[i] === '\\') {
      const hex = /^[0-9a-f]{1,6}\s?/i.exec(text.slice(i + 1, i + 8));
      if (hex) {
        name += String.fromCodePoint(Math.min(parseInt(hex[0], 16) || 0xfffd, 0x10ffff));
        i += 1 + hex[0].length;
      } else {
        name += text[i + 1] ?? '';
        i += 2;
      }
    } else if (NAME_CHAR.test(text[i])) {
      name += text[i];
      i += 1;
    } else break;
  }
  return [name, i];
}

// Attributes the browser itself sets as a visitor uses the page.
const NATIVE_STATE_ATTRIBUTES = new Set(['open']);

// What a page must contain for one selector to match anything in it: a list of
// alternatives-lists ("each entry needs one of these words").
export function selectorNeeds(selector) {
  const needs = [];
  const need = (name) => wordsIn(name).forEach((word) => needs.push([word]));
  for (let i = 0; i < selector.length;) {
    const c = selector[i];
    if (c === '.' || c === '#') {
      const [name, next] = readIdent(selector, i + 1);
      need(name);
      i = Math.max(next, i + 1);
    } else if (c === ':') {
      i += selector[i + 1] === ':' ? 2 : 1;
      [, i] = readIdent(selector, i);
      if (selector[i] === '(') i = skipToken(selector, i);
    } else if (c === '[') {
      const end = skipToken(selector, i);
      const [, attr = '', op = '', value = ''] = /^\[\s*([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*([\s\S]*?))?\s*(?:\s[is])?\s*\]$/i
        .exec(selector.slice(i, end)) || [];
      const name = attr.toLowerCase();
      if (name && !NATIVE_STATE_ATTRIBUTES.has(name)) {
        // A script may set data-foo-bar as dataset.fooBar.
        needs.push(name.startsWith('data-')
          ? [name, name.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase())]
          : [name]);
        if (op === '=' || op === '~=' || op === '|=') need(value.replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\\/g, ' '));
      }
      i = end;
    } else if (NAME_CHAR.test(c) || c === '\\') {
      const [name, next] = readIdent(selector, i);
      needs.push([name.toLowerCase()]);
      i = Math.max(next, i + 1);
    } else i = skipToken(selector, i);
  }
  return needs;
}

// A rule that defines custom properties, split into its declarations. A theme
// defines several hundred; a page reads some of them.
function customProperties(open, body) {
  if (!body.includes('--') || body.includes('{')) return {};
  const declarations = splitTopLevel(body, ';').filter((d) => d.trim()).map((text) => ({
    text, name: /^\s*(--[^\s:]+)\s*:/.exec(text)?.[1],
  }));
  return declarations.some((d) => d.name) ? { open, declarations } : {};
}

function unicodeRanges(body) {
  const list = /(?:^|;)\s*unicode-range\s*:\s*([^;]+)/i.exec(body)?.[1];
  return list?.split(',').map((range) => {
    const [from, to = from] = range.trim().replace(/^u\+/i, '').split('-');
    return [parseInt(from.replace(/\?/g, '0'), 16), parseInt(to.replace(/\?/g, 'f'), 16)];
  });
}

const GROUP_RULES = new Set(['media', 'supports', 'container', 'layer', 'document', '-moz-document', 'starting-style']);

// Split a stylesheet into nodes whose `text`s joined are the input again.
export function parseStylesheet(css) {
  const nodes = [];
  let i = 0;
  while (i < css.length) {
    const start = i;
    while (i < css.length && (/\s/.test(css[i]) || (css[i] === '/' && css[i + 1] === '*'))) i = skipToken(css, i);
    const at = i;
    while (i < css.length && css[i] !== '{' && css[i] !== ';' && css[i] !== '}') i = skipToken(css, i);
    if (i >= css.length || css[i] === '}') {
      // Trailing whitespace, or something this reader does not understand.
      const rest = css.slice(start);
      nodes.push({ type: rest.trim() ? 'other' : 'space', text: rest });
      break;
    }
    const prelude = css.slice(at, i).trim();
    const atName = /^@([\w-]+)/.exec(prelude)?.[1].toLowerCase();
    if (css[i] === ';') {
      i += 1;
      const text = css.slice(start, i);
      const url = atName === 'import'
        ? /^@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s)"']+))/i.exec(prelude)?.slice(1).find(Boolean) || ''
        : undefined;
      nodes.push({ type: atName === 'import' ? 'import' : 'other', text, url, layer: atName === 'layer' });
      continue;
    }
    const bodyStart = i + 1;
    i = skipToken(css, i);
    const body = css.slice(bodyStart, i - 1);
    const text = css.slice(start, i);
    if (!atName) {
      nodes.push({
        type: 'rule', text, needs: splitTopLevel(prelude, ',').map(selectorNeeds), ...customProperties(css.slice(start, bodyStart), body),
      });
    } else if (GROUP_RULES.has(atName)) {
      nodes.push({
        type: 'group', text, open: css.slice(start, bodyStart), children: parseStylesheet(body), layer: atName === 'layer',
      });
    } else if (atName.endsWith('keyframes')) {
      nodes.push({ type: 'keyframes', text, name: prelude.replace(/^@[\w-]+\s*/, '').replace(/^["']|["']$/g, '') });
    } else if (atName === 'font-face') {
      const family = /(?:^|;)\s*font-family\s*:\s*([^;]+)/i.exec(body)?.[1].trim().replace(/^["']|["']$/g, '') || '';
      nodes.push({ type: 'font-face', text, family: family.toLowerCase(), ranges: unicodeRanges(body) });
    } else {
      nodes.push({ type: 'other', text });
    }
  }
  return nodes;
}

const hasLayer = (nodes) => nodes.some((n) => n.layer || (n.children && hasLayer(n.children)));

// Strings and whole url()s, so that a "url(" inside either is not taken for one.
const URL_TOKENS = /url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|((?:[^)"'\s\\]|\\[\s\S])*))\s*\)|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/gi;

// Only a relative url() depends on where the stylesheet lives.
function relocateUrls(css, sheetUrl) {
  const dir = sheetUrl.slice(0, sheetUrl.lastIndexOf('/') + 1);
  return css.replace(URL_TOKENS, (token, dq, sq, bare) => {
    const url = dq ?? sq ?? bare;
    if (!url || /^(?:[a-z][\w+.-]*:|\/|#)/i.test(url)) return token;
    const at = token.indexOf(url, 4);
    return token.slice(0, at) + dir + token.slice(at);
  });
}

// Read one stylesheet for use on many pages. Null when its rules cannot be
// taken into a page: it pulls in another sheet, or it is not understood.
export function prepareSheet(css, sheetUrl) {
  const nodes = parseStylesheet(relocateUrls(css.replace(/^\uFEFF?(?:@charset "[^"]*";)?/, ''), sheetUrl));
  if (nodes.some((n) => n.type === 'import')) return null;
  const last = nodes[nodes.length - 1];
  if (last?.type === 'other' && !/[;}]\s*$/.test(last.text)) return null;
  return { nodes, layered: hasLayer(nodes) };
}

// ---- choosing rules -----------------------------------------------------------

export function pageWords(html) {
  const words = new Set(wordsIn(html));
  for (const word of [...words]) words.add(word.toLowerCase());
  return words;
}

function pickRules(nodes, words) {
  const kept = [];
  for (const node of nodes) {
    if (node.type === 'rule') {
      if (node.needs.some((needs) => needs.every((any) => any.some((word) => words.has(word))))) kept.push(node);
    } else if (node.type === 'group') {
      const inner = pickRules(node.children, words);
      // An empty @layer still fixes the layer order.
      if (inner.length || node.layer) kept.push({ type: 'group', open: node.open, inner });
    } else if (node.type !== 'space') kept.push(node);
  }
  return kept;
}

function eachNode(nodes, visit) {
  for (const node of nodes) {
    visit(node);
    if (node.inner) eachNode(node.inner, visit);
  }
}

function render(nodes, uses) {
  let out = '';
  for (const node of nodes) {
    if (node.inner) out += `${node.open}${render(node.inner, uses)}}`;
    else if (node.declarations) {
      const kept = node.declarations.filter((d) => !d.name || uses(d));
      if (kept.length) out += `${node.open}${kept.map((d) => d.text).join(';')}}`;
    } else if (uses(node)) out += node.text;
  }
  return out;
}

const CSS_ESCAPE = /\\([0-9a-f]{1,6})/gi;

// The rules of each sheet that `html` can use, in the sheets' order. Of those
// rules, custom properties nothing reads and font files for characters the page
// does not have are left to the full sheet.
export function pickPageStyles(sheets, html) {
  const words = pageWords(html);
  const picked = sheets.map((sheet) => pickRules(sheet.nodes, words));

  // Everything that can refer to an animation, a font or a custom property.
  const texts = [];
  const definitions = new Map();
  picked.forEach((nodes) => eachNode(nodes, (node) => {
    if (node.inner) texts.push(node.open);
    else if (!node.declarations) {
      // Not the name in its own @keyframes or @font-face.
      if (node.type === 'keyframes') texts.push(node.text.slice(node.text.indexOf('{')));
      else if (node.type !== 'font-face') texts.push(node.text);
    } else {
      for (const { name, text } of node.declarations) {
        if (!name) texts.push(text);
        else if (definitions.has(name)) definitions.get(name).push(text);
        else definitions.set(name, [text]);
      }
    }
  }));
  const read = new Set();
  const follow = (text) => {
    for (const word of wordsIn(text)) {
      if (!word.startsWith('--') || read.has(word)) continue;
      read.add(word);
      // Its own name is in the definition, and already counted.
      definitions.get(word)?.forEach((definition) => { texts.push(definition); follow(definition); });
    }
  };
  follow(html);
  [...texts].forEach(follow);

  const text = texts.join('\n');
  const textWords = new Set(wordsIn(text));
  const lower = `${text}\n${html}`.toLowerCase();
  const characters = new Set();
  for (const character of new Set(html + text)) characters.add(character.codePointAt(0));
  for (const [, hex] of text.matchAll(CSS_ESCAPE)) characters.add(parseInt(hex, 16));
  const points = [...characters];

  const uses = (node) => {
    if (node.name && !node.type) return read.has(node.name);
    if (node.type === 'keyframes') return textWords.has(node.name) || words.has(node.name);
    if (node.type === 'font-face') {
      return lower.includes(node.family)
        && (!node.ranges || node.ranges.some(([from, to]) => points.some((p) => p >= from && p <= to)));
    }
    return true;
  };
  return picked.map((nodes) => render(nodes, uses).trim());
}

// ---- rewriting the page ---------------------------------------------------------

const HEAD_TOKENS = /<!--[\s\S]*?-->|<(title|style|script|noscript|template)\b(?:"[^"]*"|'[^']*'|[^"'>])*>[\s\S]*?<\/\1>|<(meta|link|base)\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;

function readAttributes(source) {
  const attrs = {};
  for (const [, name, dq, sq, bare] of source.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[name.toLowerCase()] = (dq ?? sq ?? bare ?? '').replace(/&amp;/g, '&');
  }
  return attrs;
}

const FONT_HOST = 'https://fonts.gstatic.com';

/**
 * Give a pre-rendered page the style rules it uses and let its stylesheets load
 * without blocking the first paint.
 *
 * @param {string} html the page
 * @param {(href: string) => ({nodes: object[], layered: boolean} | null)} getSheet
 *   the prepared stylesheet behind a link's href; null leaves that link as it is
 */
export function inlinePageStyles(html, getSheet) {
  const headStart = html.search(/<head[\s>]/i);
  const headEnd = html.indexOf('</head>');
  if (headStart < 0 || headEnd < headStart) return html;
  const head = html.slice(headStart, headEnd);

  const tokens = [...head.matchAll(HEAD_TOKENS)].map((m) => {
    const tag = (m[1] || m[2] || '').toLowerCase();
    const attrs = m[2] ? readAttributes(m[3]) : {};
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    const token = { text: m[0], start: m.index, end: m.index + m[0].length, tag, attrs, rel };
    if (tag === 'link' && rel.includes('stylesheet') && !rel.includes('alternate')
      && attrs.href && !('media' in attrs) && !('disabled' in attrs)) {
      token.sheet = getSheet(attrs.href);
    }
    return token;
  });

  // The same sheet is often linked twice (index.html's own link and vite-ssg's).
  // The later one decides, so the earlier can go. Not with cascade layers, whose
  // order is fixed where a layer is first named.
  const layered = tokens.some((t) => t.sheet?.layered);
  const seen = new Set();
  for (const token of [...tokens].reverse()) {
    if (!token.sheet) continue;
    if (seen.has(token.attrs.href) && !layered) token.drop = true;
    seen.add(token.attrs.href);
  }
  const sheets = tokens.filter((t) => t.sheet && !t.drop);
  if (!sheets.length) return html;

  const styles = pickPageStyles(sheets.map((t) => t.sheet), html);
  sheets.forEach((token, i) => {
    const css = styles[i].replace(/<\/(style)/gi, '<\\/$1');
    const link = token.text.replace(/\s*\/?>$/, ' media="print" data-cms-late-styles="">');
    token.replacement = `${css ? `<style data-cms-page-styles="">${css}</style>` : ''}${link}`;
  });

  // Title, description and share data go in front of the styles: services that
  // show link previews read only the first part of a page.
  const first = tokens.find((t) => t.sheet);
  const hoisted = tokens.filter((t) => t.start > first.start && (
    t.tag === 'title'
    || (t.tag === 'meta' && !('http-equiv' in t.attrs))
    || (t.tag === 'link' && t.rel.some((r) => ['canonical', 'alternate', 'icon', 'manifest'].includes(r)) && !t.rel.includes('stylesheet'))));
  let before = hoisted.map((t) => t.text).join('\n');
  if (styles.some((css) => css.includes(FONT_HOST)) && !head.includes(`href="${FONT_HOST}"`)) {
    before += `\n<link rel="preconnect" href="${FONT_HOST}" crossorigin="">`;
  }

  let out = '';
  let from = 0;
  for (const token of tokens) {
    const moved = hoisted.includes(token) || token.drop;
    if (!moved && !token.replacement && token !== first) continue;
    out += head.slice(from, token.start);
    if (token === first) out += before ? `${before}\n` : '';
    if (!moved) out += token.replacement ?? token.text;
    from = moved && head[token.end] === '\n' ? token.end + 1 : token.end;
  }
  out += head.slice(from);
  return html.slice(0, headStart) + out + html.slice(headEnd);
}
