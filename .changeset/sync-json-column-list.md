---
'@electric-sql/pglite-sync': patch
---

List the target columns in the `json` initial insert, so values land in the matching columns when the local table's columns differ from the shape's (e.g. extra local columns)
