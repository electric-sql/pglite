# Testing with PGlite

> **Note:** This reference provides the structure and official doc pointers for using PGlite in unit and integration tests. Expand each section with concrete patterns and caveats as needed.

Official docs: [Getting Started](https://pglite.dev/docs/) · [PGlite API](https://pglite.dev/docs/api) · [Pre-populated FS](https://pglite.dev/docs/prepopulatedfs)

## Fresh In-Memory Database Per Test

- Instantiate `new PGlite()` (default `memory://`) inside test setup hooks for fast, isolated Postgres without Docker or port conflicts.
- Always call `await db.close()` in teardown (`afterEach` / `afterAll`) to free WASM memory.

<!-- TODO(pglite): Add Vitest / Jest setup examples and memory-management best practices -->

## Schema Templating and Cloning

- Use `db.dumpDataDir()` + `PGlite.create({ loadDataDir })` or `@electric-sql/pglite/template` to run migrations once and clone the migrated database state per test.

<!-- TODO(pglite): Add dumpDataDir / loadDataDir and templating code snippets with benchmarks/caveats -->

## CI Patterns

- PGlite tests run in standard Node/Bun CI runners with no Postgres service container required.
- For end-to-end tests against production-like multi-connection Postgres or preview environments, pair local PGlite tests with [cloud branching](moving-to-cloud-postgres.md#6-cloud-branching-for-prs-and-previews).
