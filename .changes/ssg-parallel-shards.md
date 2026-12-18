---
bump: minor
section: Changed
---
- **`cms-ssg-build --concurrency N` is safe to use.** It used to be marked
  experimental: parallel shards shared one Vite root, so each one's vite-ssg
  build deleted the others' `.vite-ssg-temp` server bundle, and the plugin's
  generated `index.html` and entry, mid-build. Now each shard builds from its
  own root (`.cms-ssg/root-<k>`, passed to the plugin as `CMS_SSG_ROOT`), and
  shard 1 runs alone before the rest so new image variants are rendered once.
  `dist/` is the same as a sequential build's. Peak memory is N shards' worth,
  so size `--heap` and N to the build machine. Sequential (the default) is
  unchanged.
