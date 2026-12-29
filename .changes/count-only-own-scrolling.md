---
bump: minor
section: Added
---
- **A page that moves by itself no longer counts as scrolling.** A component that
  scrolls the page without the visitor, like a guided tour that starts on its own,
  sets `data-cms-self-scrolling` on `<html>` while it does; nothing it passes sends
  `engagement_scroll_depth`. The visitor's own scrolling afterwards counts as before.
  Sites without such a component need no change.
