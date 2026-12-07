---
'@electric-sql/pglite': patch
---

Close transaction handles as soon as explicit rollback starts, preventing concurrent operations from running outside the rolled-back transaction.
