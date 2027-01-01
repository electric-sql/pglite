---
'@electric-sql/pglite-sync': patch
---

Serialize `json`/`jsonb` and array columns correctly when the initial sync uses `initialInsertMethod: 'csv'`.
