---
'@electric-sql/pglite': patch
---

Replace the `tinytar` package with [libtar](https://github.com/tklauser/libtar), built to WASM and loaded by the PGlite module. It creates and unpacks the tarballs of `dumpDataDir` / `loadDataDir`, of a newly initialized database and of the extension bundles. Whether a tarball passed to `loadDataDir` is gzipped is now detected from its content.
