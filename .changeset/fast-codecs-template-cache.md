---
'@electric-sql/pglite': patch
---

Optimize `int8` and `bytea` codecs, cache static `sql` template strings, and skip `syncToFs` on read-only queries.
