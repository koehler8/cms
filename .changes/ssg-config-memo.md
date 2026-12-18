---
bump: patch
section: Changed
---
- **An SSG build assembles each locale's site config once per shard instead
  of twice per page.** During pre-render, `loadConfigData` used to re-read and
  re-inflate every content file and deep-merge the locale for each call, and
  each page makes two calls. Now, only while `vite-ssg build` renders (server
  bundle with `VITE_SSG=true`), the loader keeps each locale's assembled config
  and gives every caller its own copy. Callers can still change what they get.
  The browser and `vite dev` never cache, so content edits still show at once.
  `dist/` is unchanged, and no site needs to change anything.
