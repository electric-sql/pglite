---
'@electric-sql/pglite-tools': patch
'@electric-sql/pglite': patch
---

Frame PostgreSQL wire-protocol messages in `pgDump` so statements larger than libpq's 8 KiB Unix-socket flush chunk are reassembled before calling `execProtocolRawStream`, pass `syncToFs: false` for read-only `pg_dump` wire traffic, and fail fast in `PGlite.execProtocolRawSync` if the backend exits unexpectedly or makes no progress instead of spinning indefinitely.
