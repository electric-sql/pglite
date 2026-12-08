---
'@electric-sql/pglite-socket': patch
---

Execute `pglite-server --run` commands through the shell on Windows so `.cmd`/`.bat` shims (such as `npm` and `npx`) work without `spawn ENOENT`.
