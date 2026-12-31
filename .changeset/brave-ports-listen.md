---
'@electric-sql/pglite-socket': patch
---

Wrap IPv6 addresses in brackets in `getServerConn()` and in the `DATABASE_URL` passed to subprocesses by `pglite-server`.
