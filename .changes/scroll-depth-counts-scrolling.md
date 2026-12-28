---
bump: patch
section: Fixed
---
- **Scroll depth is counted only once a visitor has scrolled.** `engagement_scroll_depth` used to be sent when a page opened, up to 100% while the page was still being filled, and sometimes twice. Now the first screen, a resize, a page change and a position the browser moves by itself send nothing, each step is sent once per page view, and a page that fits on one screen sends none. Nothing to do when updating; expect lower and more truthful numbers in Analytics from that day on.
