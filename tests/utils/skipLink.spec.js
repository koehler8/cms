import { describe, it, expect, vi, afterEach } from 'vitest';
import { skipPastHeader } from '../../src/utils/skipLink.js';

function page(html) {
  document.body.innerHTML = `<a id="skip" href="#main-content">Skip</a><main id="main-content" tabindex="-1">${html}</main>`;
}

function skip() {
  const event = { preventDefault: vi.fn() };
  skipPastHeader(event);
  return event;
}

const $ = (selector) => document.querySelector(selector);

afterEach(() => {
  document.body.innerHTML = '';
});

describe('skipPastHeader', () => {
  it('focuses what follows the header, without scrolling', () => {
    page('<header><a href="/">Home</a></header><section id="hero"><a href="/go">Go</a></section>');
    const focus = vi.spyOn($('#hero'), 'focus');
    const event = skip();
    expect(document.activeElement).toBe($('#hero'));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it('takes its marks off the target when focus leaves it', () => {
    page('<header></header><div id="body"><a href="/go">Go</a></div>');
    skip();
    expect($('#body').getAttribute('tabindex')).toBe('-1');
    expect($('#body').hasAttribute('data-cms-skip-target')).toBe(true);
    $('#body a').focus();
    expect($('#body').hasAttribute('tabindex')).toBe(false);
    expect($('#body').hasAttribute('data-cms-skip-target')).toBe(false);
  });

  it('keeps a tabindex that the target already had', () => {
    page('<header></header><section id="hero" tabindex="-1"></section>');
    skip();
    $('#hero').blur();
    expect($('#hero').getAttribute('tabindex')).toBe('-1');
  });

  it('finds a header that a wrapper holds, and leaves the wrapper', () => {
    page('<div><div><header><a href="/">Home</a></header></div></div><section id="hero"></section>');
    skip();
    expect(document.activeElement).toBe($('#hero'));
  });

  it('passes over what is not shown', () => {
    page('<header></header><div style="display: none"></div><div hidden></div><section id="hero"></section>');
    skip();
    expect(document.activeElement).toBe($('#hero'));
  });

  it.each([
    ['a page without a header', '<section><a href="/go">Go</a></section>'],
    ['the header of a section', '<section><header><h2>Title</h2></header><p>Text</p></section>'],
    ['a header that holds the page title', '<header><h1>Title</h1></header><section></section>'],
    ['a header with something to reach before it', '<a href="#after">Skip the flight</a><header></header><section></section>'],
    ['a header with nothing after it', '<header><a href="/">Home</a></header>'],
  ])('leaves the link alone for %s', (_name, html) => {
    page(html);
    const event = skip();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(document.querySelector('[data-cms-skip-target]')).toBeNull();
  });
});
