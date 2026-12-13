---
'@electric-sql/pglite-socket': patch
---

Run the `pglite-server --run` command through a shell, so quoted arguments, `&&` and Windows `.cmd` shims such as `npm` work, and add `--exit-after-run` to shut the server down with the command's exit code when it finishes.
