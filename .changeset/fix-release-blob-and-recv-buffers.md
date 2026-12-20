---
'@electric-sql/pglite': patch
---

Release `/dev/blob` read/write buffers when a query or exec fails, shrink oversized receive buffers immediately after copying the response, and release JS buffers on `close()`.
