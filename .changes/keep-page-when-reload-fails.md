---
bump: patch
section: Fixed
---
- **A page no longer goes blank, and no longer names the homepage as its
  canonical, when its background config load fails.** After the first render a
  page fetches the rest of the site's config, one file per page. If any one of
  those requests failed, most often because a deploy had removed the file, the
  page emptied itself and its canonical and hreflang links switched to the
  homepage's. Google rendered pages in that state and dropped them from its index
  as "Alternate page with proper canonical tag". The page now stays as it is and
  the next navigation tries again. If a navigation or a language switch cannot get
  its config, the browser loads that page from the server instead of showing an
  empty one.
  No site needs to change anything.
