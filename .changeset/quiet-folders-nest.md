---
'@electric-sql/pglite': patch
---

NodeFS creates missing parent folders of the data directory, so that `new PGlite('./.data/db')` works when `./.data` does not exist yet.
