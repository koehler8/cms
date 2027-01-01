---
bump: patch
section: Fixed
---
- **A site made with `cms-create-site` now gets its `.gitignore`.** The published
  package left the file out, so nothing stopped `node_modules/`, build output or
  `.env` from being committed. If you already created a site this way, check that
  it has a `.gitignore` in its root folder, and add any of these lines that are
  missing:

      node_modules/
      .npm/
      dist/
      .vite/
      .vite-ssg-temp/
      .cms-ssg/
      index.html
      .cms-entry.js
      public/
      .env
      .env.local
      .env.*.local
      .DS_Store
      *.swp
      .vscode/
      .idea/
      npm-debug.log*

  Adding the file does not untrack anything already committed. For each such path
  you did not mean to commit, run `git rm -r --cached <path>` and commit the
  result. A secret that was committed stays in the history, so replace it.
