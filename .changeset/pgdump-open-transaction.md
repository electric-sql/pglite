---
'@electric-sql/pglite-tools': patch
---

Fix `pgDump` leaving the database in a read-only transaction, and failing when `search_path` is empty.
