---
'@electric-sql/pglite-sync': patch
---

Always quote string values when the initial sync uses `initialInsertMethod: 'csv'`, so that text such as `\N` or a carriage return is stored unchanged.
