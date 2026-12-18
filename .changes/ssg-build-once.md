---
bump: minor
section: Added
---
- **`cms-ssg-build --build-once` builds the client and server bundles once and has each shard only render.** Without it every shard runs a whole `vite-ssg build`, repeating the same two Vite builds before it renders a page. With it one process builds, then the shards render from the shared server bundle with vite-ssg 28.3.0's own render loop. On SparkBang (2,341 routes, 8 shards of 300) `dist/` is byte-identical to a sequential build, the build went from 121 s to 65 s sequential and from 85 s to 38 s two at a time, and a render shard peaks at about 1.2 GB instead of 2.7 GB. Opt-in; the default is unchanged. When the installed vite-ssg differs from the copied one, or a vite-ssg option is not supported, it says why and runs the per-shard build.
