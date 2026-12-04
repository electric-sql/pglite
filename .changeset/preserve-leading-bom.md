---
'@electric-sql/pg-protocol': patch
'@electric-sql/pglite': patch
---

Preserve leading Unicode BOM characters in protocol text fields, including query results and column names, instead of stripping them during UTF-8 decoding.
