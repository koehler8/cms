// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  inlinePageStyles, parseStylesheet, prepareSheet, selectorNeeds,
} from '../../scripts/ssg-build/pageStyles.mjs';

const page = (head, body = '') => `<!DOCTYPE html><html lang="en" data-site-theme="acme"><head>${head}</head><body>${body}</body></html>`;
const link = (name) => `<link rel="stylesheet" href="/assets/${name}.css">`;
const reader = (files) => (href) => {
  const css = files[href.replace('/assets/', '').replace('.css', '')];
  return css === undefined ? null : prepareSheet(css, href);
};
const run = (files, head, body) => inlinePageStyles(page(head, body), reader(files));
const inlined = (html) => [...html.matchAll(/<style data-cms-page-styles="">([\s\S]*?)<\/style>/g)].map((m) => m[1]);

describe('parseStylesheet', () => {
  it.each([
    '.a{color:red}.b>.c:hover,.d{margin:0}\n',
    '@charset "utf-8";@layer x,y;@import "a.css";.a{color:red}',
    '@media (min-width:1px){.a{color:red}@supports (display:grid){.b{x:y}}}.c{z:1}',
    '.a:before{content:"}{;"}.b{background:url(data:image/svg+xml;utf8,<svg>{}\'</svg>)}/* } */.c{d:e}',
    '.md\\:flex{display:flex}@keyframes x{0%{a:b}to{c:d}}@font-face{font-family:X;src:url(x.woff2)}',
    '.a{color:red;&:hover{color:blue}.b{c:d}}',
  ])('loses nothing: %s', (css) => {
    expect(parseStylesheet(css).map((n) => n.text).join('')).toBe(css);
  });
});

describe('selectorNeeds', () => {
  const words = (selector) => selectorNeeds(selector).map((any) => any[0]);
  it('asks for classes, ids, elements and attributes', () => {
    expect(words('main.card > #top a[data-kind="big one"]')).toEqual(['main', 'card', 'top', 'a', 'data-kind', 'big', 'one']);
  });
  it('asks nothing of pseudo-classes and their arguments', () => {
    expect(words('.a:not(.gone):is(.b, .c)::before')).toEqual(['a']);
    expect(words(':root')).toEqual([]);
    expect(words('*')).toEqual([]);
  });
  it('reads escaped names', () => {
    expect(words('.md\\:flex')).toEqual(['md', 'flex']);
    expect(words('.\\31 0')).toEqual(['10']);
  });
  it('accepts the dataset spelling and attributes the browser sets', () => {
    expect(selectorNeeds('[data-foo-bar]')).toEqual([['data-foo-bar', 'fooBar']]);
    expect(selectorNeeds('details[open]')).toEqual([['details']]);
  });
});

describe('inlinePageStyles', () => {
  it('puts the rules a page uses in front of a link that no longer blocks', () => {
    const html = run({ one: '.a{color:red}.gone{color:blue}' }, link('one'), '<p class="a">x</p>');
    expect(html).toContain('<style data-cms-page-styles="">.a{color:red}</style><link rel="stylesheet" href="/assets/one.css" media="print" data-cms-late-styles="">');
  });

  it('keeps each excerpt with its own sheet, so sheets override each other as before', () => {
    const html = run({ one: '.a{color:red}', two: '.a{color:blue}' }, link('one') + link('two'), '<p class="a">x</p>');
    const order = [...html.matchAll(/color:red|one\.css|color:blue|two\.css/g)].map((m) => m[0]);
    expect(order).toEqual(['color:red', 'one.css', 'color:blue', 'two.css']);
  });

  it('drops the earlier of two links to one sheet, but not when layers are named', () => {
    const files = { one: '.a{color:red}', two: '.a{color:blue}' };
    const html = run(files, link('one') + link('two') + link('one'), '<p class="a">x</p>');
    expect(html.match(/assets\/\w+\.css/g)).toEqual(['assets/two.css', 'assets/one.css']);
    const layered = run({ ...files, two: '@layer z{.a{color:blue}}' }, link('one') + link('two') + link('one'), '<p class="a">x</p>');
    expect(layered.match(/assets\/\w+\.css/g)).toHaveLength(3);
  });

  it('leaves alone what it cannot take in', () => {
    const original = page(`${link('unknown')}${link('chained')}<link rel="stylesheet" href="https://x.test/a.css"><link rel="stylesheet" media="print" href="/assets/one.css">`, '<p class="a">x</p>');
    expect(inlinePageStyles(original, reader({ chained: '@import "https://x.test/f.css";.a{b:c}', one: '.a{b:c}' }))).toBe(original);
  });

  it('keeps a rule whose class only a script or the embedded state names', () => {
    const html = run({ one: '.late{a:b}.never{a:b}[data-into-view]{a:b}' }, link('one'), '<script>document.body.className="late";document.body.dataset.intoView=1</script>');
    expect(inlined(html)).toEqual(['.late{a:b}[data-into-view]{a:b}']);
  });

  it('keeps media queries, used animations and used fonts only', () => {
    const html = run({
      one: '@font-face{font-family:"Good Font";src:url(good.woff2)}@font-face{font-family:Other;src:url(o.woff2)}'
        + '@media print{.gone{a:b}}@media (width>1px){.a{animation:spin 1s}.gone{a:b}}@keyframes spin{to{b:c}}@keyframes idle{to{b:c}}.a{font-family:Good Font}',
    }, link('one'), '<p class="a">x</p>');
    expect(inlined(html)).toEqual([
      '@font-face{font-family:"Good Font";src:url(/assets/good.woff2)}@media (width>1px){.a{animation:spin 1s}}@keyframes spin{to{b:c}}.a{font-family:Good Font}',
    ]);
  });

  it('leaves out font files for characters the page does not have', () => {
    const face = (range) => `@font-face{font-family:F;src:url(/f-${range.length}.woff2);unicode-range:${range}}`;
    const css = `${face('U+0400-04FF')}${face('U+0000-00FF, U+0131')}${face('U+4??')}.a{font-family:F}`;
    expect(inlined(run({ one: css }, link('one'), '<p class="a">abc</p>'))[0]).toBe(`${face('U+0000-00FF, U+0131')}.a{font-family:F}`);
    expect(inlined(run({ one: css }, link('one'), '<p class="a">Привет</p>'))[0]).toBe(css);
  });

  it('leaves out custom properties nothing reads, and follows those that are', () => {
    const css = ':root{--a:var(--b);--b:var(--c);--c:red;--unused:1px;--styled:2px;color:black}.x{color:var(--a)}';
    expect(inlined(run({ one: css }, link('one'), '<p class="x" style="top:var(--styled)">x</p>')))
      .toEqual([':root{--a:var(--b);--b:var(--c);--c:red;--styled:2px;color:black}.x{color:var(--a)}']);
  });

  it('makes relative addresses absolute and nothing else', () => {
    const css = '.a{b:url(x.png) url("../y.png") url(/z.png) url(data:image/png;base64,AA) url(#f) url("data:image/svg+xml,%3Crect filter=\'url(%23n)\'/%3E")}.a:before{content:"url(q.png)"}';
    expect(inlined(run({ one: css }, link('one'), '<p class="a">x</p>'))[0])
      .toBe('.a{b:url(/assets/x.png) url("/assets/../y.png") url(/z.png) url(data:image/png;base64,AA) url(#f) url("data:image/svg+xml,%3Crect filter=\'url(%23n)\'/%3E")}.a:before{content:"url(q.png)"}');
  });

  it('cannot be closed early by the CSS', () => {
    const html = run({ one: '.a:before{content:"</style><script>"}' }, link('one'), '<p class="a">x</p>');
    expect(html).toContain('content:"<\\/style><script>"');
  });

  it('puts title and share data in front of the styles, once, and other tags nowhere else', () => {
    const html = run(
      { one: '.a{b:c}' },
      `<meta charset="utf-8">${link('one')}<style data-hid="own">.a{d:e}</style><title>A > B</title>\n<meta property="og:title" content="1 > 2">\n<link rel="canonical" href="https://x.test/"><meta http-equiv="content-security-policy" content="x"><script>1</script>`,
      '<p class="a">x</p>',
    );
    const order = [...html.matchAll(/charset|<title>A > B<\/title>|og:title|canonical|b:c|one\.css|d:e|http-equiv|<script>/g)].map((m) => m[0]);
    expect(order).toEqual(['charset', '<title>A > B</title>', 'og:title', 'canonical', 'b:c', 'one.css', 'd:e', 'http-equiv', '<script>']);
  });

  it('opens the connection to the font host when a page takes its fonts from there', () => {
    const css = '@font-face{font-family:Remote;src:url(https://fonts.gstatic.com/f.woff2)}.a{font-family:Remote}';
    expect(run({ one: css }, link('one'), '<p class="a">x</p>')).toContain('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="">');
    expect(run({ one: css }, link('one'), '<p class="b">x</p>')).not.toContain('preconnect');
  });
});
