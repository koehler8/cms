---
bump: patch
section: Changed
---
- **The SSR manifest keeps only what vite-ssg preloads.** After the client
  build, the plugin rewrites `.vite/ssr-manifest.json` down to its `.js` and
  `.css` entries, the only files vite-ssg turns into `<link>` tags. On a site
  with many images every module in the entry chunk listed every image, so the
  file ran to tens of MB and each prerender shard parsed it and walked those
  lists for every page. Rendered pages are byte-identical; prerendering is
  faster and lighter, most on image-heavy sites. Nothing for a site to change.
