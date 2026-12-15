---
'@electric-sql/pglite': patch
---

Hoist per-column parser resolution to `rowDescription` and replace per-row `Object.fromEntries`/`.map()` allocations with indexed loops in `parseResults`.
