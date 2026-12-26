---
'@electric-sql/pglite': patch
---

Reject queries when Postgres crashes or exits, instead of hanging or reporting success with no rows. The instance then rejects every later query with the same error.
