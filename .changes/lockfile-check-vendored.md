---
bump: patch
section: Fixed
---
- **`scripts/check-site-lockfile.mjs` accepts a private package that a site keeps as a tarball in its own repo** (`file:vendor/<name>.tgz`). It used to refuse every such lockfile as "outside the npm registry", which stopped the gated dependency bump on sites that are in order. The tarball passes only if git tracks it and its contents match the lockfile's `integrity`; anything else outside the registry is refused as before. Nothing a site runs or serves changes.
