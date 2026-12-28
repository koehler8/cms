---
bump: minor
section: Added
---
- **Share previews carry the picture's size and description.** Every page names `og:image:width` and `og:image:height`, read from the file at build. `"imageAlt"` in site.json or `"meta.imageAlt"` on a page adds `og:image:alt` and `twitter:image:alt`. `"locale": "en_US"` in site.json makes `og:locale` name the territory. Pictures in `site/assets/img/share/` are published at `/img/share/<file>`, an address that stays the same from build to build.
- **Icons for phone home screens.** `cms-generate-public-assets` makes `apple-touch-icon.png` (180px), `icon-192.png` and `icon-512.png` from the site's favicon or square logo, and the page and the manifest name the ones that exist. Nothing is enlarged: where the art is too small, add a square `site/icon.png` of 512px or more.
- **`WebSite` data on the home page**, so search engines show the site's name. A site, page or component with a `WebSite` block of its own keeps it as the only one. `"name"` gives the name without a tagline, `"alternateName"` other names.
- **`"organization": false`** in site.json leaves out the site-wide `Organization` data, for a site that describes its business itself.
- **`"meta.shortTitle"`** names a page in the breadcrumb data instead of its full title.
- **Contact clicks in Google Analytics**, off unless switched on. `"contactClicks": true` counts clicks on phone, text and email links as `contact_click`; `contactClicks.booking[]`, `.form[]` and `.homeSearch[]` add booking pages, forms and a home search (`home_search_click`). An event never carries the number, the address or the words of the link, and none is sent once a visitor declines analytics.
- **`cms-indexnow`**, off unless `"indexNow.key"` is set, tells Bing and other search engines about new and changed pages after a production build: `"build:ssg": "vite-ssg build && cms-indexnow"`. Previews, drafts and your own computer send nothing, and a failure never breaks a build.
