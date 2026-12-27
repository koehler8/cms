---
bump: patch
section: Changed
---
- **Google Analytics no longer loads on your own computer, your home network or an Amplify preview address.** That is `localhost`, `*.localhost`, loopback, `*.local`, private and link-local addresses, and `*.amplifyapp.com`, so your own previews stop counting as visitors. Every other address behaves as before, including the consent modes. A site does not need to change anything; to see analytics requests while testing, use a public address.
