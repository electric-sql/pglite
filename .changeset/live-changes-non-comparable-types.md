---
'@electric-sql/pglite': patch
---

Fix `live.changes` and `live.incrementalQuery` failing with `operator does not exist` when the query includes columns whose PostgreSQL type has no `=` operator (such as `json`).
