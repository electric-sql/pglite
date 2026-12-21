---
'@electric-sql/pg-protocol': patch
'@electric-sql/pglite': patch
---

Ignore non-array `types` objects in `Parse` serialization so `node-postgres` per-query result parsers work with `createPgConfig()`.
