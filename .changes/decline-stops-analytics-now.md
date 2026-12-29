---
bump: patch
section: Fixed
---
- **Declining analytics stops it on the page the visitor is on.** The choice only
  took effect from the next full page load: the open page kept sending events to
  Google Analytics, and a visitor who declined in the first seconds, before the
  script had been added, still had it loaded and a page view sent. Declining now
  sets Google's `ga-disable-<googleId>` flag and cancels a pending load; accepting
  again clears the flag. A flag a site set itself is left alone. Sites need no change.
