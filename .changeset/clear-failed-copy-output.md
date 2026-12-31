---
'@electric-sql/pglite': patch
---

Discard output from a failed COPY before executing another query, so subsequent results cannot contain stale blob data.
