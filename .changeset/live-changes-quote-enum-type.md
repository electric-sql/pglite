---
'@electric-sql/pglite': patch
---

Quote and schema-qualify user-defined column types in `live.changes`, so a mixed-case enum such as `"Status"` works
