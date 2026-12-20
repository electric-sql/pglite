---
'@electric-sql/pglite': patch
---

Release the tab-close lock, avoid opening BroadcastChannels, and stop the leader notify loop when `PGliteWorker.close()` is called during `#init`.
