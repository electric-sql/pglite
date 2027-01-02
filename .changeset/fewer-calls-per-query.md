---
'@electric-sql/pglite': patch
---

Run each `query()` in one or two calls into Postgres instead of six, which speeds up small queries, above all through `PGliteWorker`. Errors raised at commit, such as by a deferred constraint, now include the `query` and `params`.
