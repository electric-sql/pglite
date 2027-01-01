---
'@electric-sql/pglite-socket': patch
---

Keep a socket's extended-query exchange on the shared backend until it is idle. If the owner disconnects before Sync, recover the backend before running the next socket's query. Wait for pending rollback before socket server shutdown completes.
