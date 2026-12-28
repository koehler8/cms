---
bump: minor
section: Changed
---
- **A page shows itself as soon as its HTML is there.** Every prerendered page now brings the style rules it uses; the full stylesheets load without holding it back and take over before the app starts. The page looks the same before and after, a page whose stylesheet has gone missing (after a deploy) stays styled, and its next page is then loaded from the server. A theme's Google Fonts `@import` is replaced at build time with the font rules it points to, so a build asks Google Fonts once and keeps the answer for a week; without an answer the `@import` stays and the build prints a warning. Nothing to do when updating. Each HTML file grows by the rules it uses (4 to 10 KB compressed on the sites measured). `"inlineStyles": false` in `site.json` turns all of this off, for a site with a Content-Security-Policy that forbids inline styles.
- **The text of the other pages waits its turn.** It is one file per language instead of one per page, and it is fetched once the page has loaded and the browser is idle, or as soon as the visitor reaches for a link to another page. A failed fetch still leaves the page and its canonical address as they are.
