---
'@electric-sql/pglite-sync': patch
---

Quote user-defined column types (such as mixed-case enums) in the `json_to_recordset` initial insert so the initial sync no longer fails with `type "..." does not exist`. Only strip the leading `_` from array type names, and escape double quotes in schema, table, column and type names
