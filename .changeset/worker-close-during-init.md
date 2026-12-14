---
'@electric-sql/pglite': patch
---

Release the tab close lock when a `PGliteWorker` is closed while it is still waiting for that lock during initialization, instead of keeping the lock and opening its broadcast channels after `close()`.
