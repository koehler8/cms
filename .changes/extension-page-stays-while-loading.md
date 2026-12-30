---
bump: patch
section: Fixed
---
- **A page made of extension components no longer empties while it loads.** The
  legal pages showed their text, lost it for as long as the component took to
  download, and showed it again, with the footer jumping up and back. The page
  the server rendered now stays until the extension components it lists are
  ready. The layout shift on a legal page falls from about 0.55 to under 0.02.
  Sites need no change. A page's extension components now load before the page
  starts responding to clicks on its menus and buttons, so keep anything heavy
  in them behind an import of its own.
