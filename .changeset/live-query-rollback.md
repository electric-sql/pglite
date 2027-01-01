---
"@electric-sql/pglite": patch
---

Keep live queries up to date after an earlier query failed to initialize on the same table. Notification triggers are now cached only after their transaction commits.
