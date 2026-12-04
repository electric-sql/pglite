---
'@electric-sql/pglite': patch
---

Run a checkpoint in `dumpDataDir()` and `clone()` so sequences do not skip values when the copy is loaded. Both accept `doCheckpoint` (default `true`) to skip it
