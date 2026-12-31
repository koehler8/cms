---
bump: minor
section: Fixed
---
- **The language button's name includes the code shown on it.** The button reads
  "EN" but was named "Change language", so a visitor using voice control could
  not say what they saw (WCAG 2.5.3 Label in Name). It is now "EN – Change
  language". The words can be translated: set `content.header.languageButtonLabel`
  in each language's `shared.json`. A site that sets nothing keeps the English
  words.
