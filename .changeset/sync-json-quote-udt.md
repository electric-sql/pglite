---
'@electric-sql/pglite-sync': patch
---

Quote user-defined column types (such as mixed-case enums) in the `json_to_recordset` initial insert so the initial sync no longer fails with `type "..." does not exist`
