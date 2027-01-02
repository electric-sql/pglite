---
'@electric-sql/pg-protocol': patch
'@electric-sql/pglite': patch
---

Read large query results faster, by no longer using `#private` members for every value, which PGlite's build turns into `WeakMap` lookups.
