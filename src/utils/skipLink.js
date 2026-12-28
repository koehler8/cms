/**
 * "Skip to main content". <main> holds every component of a page, a site's
 * header among them, so jumping to <main> skips nothing. This moves focus to
 * what follows that header instead.
 *
 * A header counts as the page's header only when it opens the page: it does not
 * belong to a section or an article, it does not hold the <h1>, and nothing
 * focusable stands before it. Otherwise the link keeps its plain behaviour and
 * the browser goes to <main>.
 */
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const SECTIONING = 'section, article, aside, nav, dialog';

function findPageHeader(main) {
  const header = Array.from(main.querySelectorAll('header'))
    .find((el) => !el.parentElement.closest(SECTIONING));
  if (!header || header.querySelector('h1')) return null;

  const somethingBefore = Array.from(main.querySelectorAll(FOCUSABLE)).some(
    (el) => !header.contains(el)
      && (header.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING),
  );
  return somethingBefore ? null : header;
}

function isShown(el) {
  return !el.matches('script, style, template, link')
    && !el.hidden
    && window.getComputedStyle(el).display !== 'none';
}

/** The first shown element after `header` in document order, inside `main`. */
function elementAfter(header, main) {
  for (let node = header; node && node !== main; node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (isShown(next)) return next;
    }
  }
  return null;
}

/** Click handler of the skip link. */
export function skipPastHeader(event) {
  const main = document.getElementById('main-content');
  const header = main && findPageHeader(main);
  const target = header && elementAfter(header, main);
  if (!target) return;

  const addedTabindex = !target.hasAttribute('tabindex');
  if (addedTabindex) target.setAttribute('tabindex', '-1');
  target.setAttribute('data-cms-skip-target', '');
  const tidy = () => {
    if (addedTabindex) target.removeAttribute('tabindex');
    target.removeAttribute('data-cms-skip-target');
  };

  // No scrolling: the target already stands right under the header.
  target.focus({ preventScroll: true });
  if (document.activeElement !== target) {
    tidy();
    return;
  }
  event.preventDefault();
  target.addEventListener('blur', tidy, { once: true });
}
