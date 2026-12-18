---
'@electric-sql/pglite': patch
---

Reject startup with the expected and received sizes when the filesystem bundle has an unexpected size. Avoid a separate unhandled rejection when the bundle fails to load.
