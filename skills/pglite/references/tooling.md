# Tooling (`pglite-socket`, `pgDump`, Pre-populated FS)

> **Note:** This reference provides the structure and official doc pointers for PGlite tooling. Expand each section with concrete patterns and caveats as needed.

Official docs: [PGlite Socket](https://pglite.dev/docs/pglite-socket) · [pglite-tools](https://pglite.dev/docs/pglite-tools) · [Pre-populated FS](https://pglite.dev/docs/prepopulatedfs) · [REPL Component](https://pglite.dev/docs/repl)

## `pglite-socket` (Postgres Wire Protocol)

- `@electric-sql/pglite-socket` exposes a PGlite instance over a TCP or Unix socket so standard Postgres clients (`psql`, GUI tools, ORMs) can connect.
- Connections are multiplexed onto PGlite's single underlying connection.

<!-- TODO(pglite): Add PGLiteSocketServer startup/shutdown snippet and CLI usage -->

## `pgDump` (`@electric-sql/pglite-tools`)

- WASM build of `pg_dump` exported from `@electric-sql/pglite-tools/pg_dump`.
- Useful for PGlite version-to-version upgrades ([Upgrade Path](https://pglite.dev/docs/upgrade)) and exporting data to cloud Postgres ([Moving to Cloud Postgres](moving-to-cloud-postgres.md)).
- Caveat: runs `DEALLOCATE ALL;` on the single connection after each dump.

<!-- TODO(pglite): Add pgDump options, custom args, and restore caveats -->

## Pre-populated FS

- Ship a pre-initialized Postgres data directory to skip `initdb` on startup for faster cold starts.

<!-- TODO(pglite): Add prepopulated FS build and loading examples -->
