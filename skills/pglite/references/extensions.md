# Extensions

> **Note:** This reference provides the structure and official doc pointers for PGlite extensions. Expand each section with concrete patterns and caveats as needed.

Official docs: [Extensions Catalog](https://pglite.dev/extensions/) · [Extension Development](https://pglite.dev/extensions/development) · [Locale Support](https://pglite.dev/docs/localesupport)

## Bundled `contrib/*` Extensions

- Import contrib extensions from `@electric-sql/pglite/contrib/<name>` (for example, `citext`, `pg_trgm`, `uuid_ossp`, `hstore`, `ltree`) and pass them to `extensions` in `PGlite.create(...)`.
- Run `CREATE EXTENSION IF NOT EXISTS ...;` after initializing the instance.

<!-- TODO(pglite): Add example loading contrib extensions and notes on lazy/dynamic loading -->

## External WASM Extensions (`pgvector`, PostGIS, etc.)

- `pgvector`: `@electric-sql/pglite/vector` (or dedicated extension packages such as `@electric-sql/pglite-postgis`, `@electric-sql/pglite-pgvector`, `@electric-sql/pglite-age`)

<!-- TODO(pglite): Verify exact package names/exports for pgvector, PostGIS, and other ported extensions -->

## Compatibility When Moving to Cloud Postgres

- Before dumping a PGlite database to Neon or another hosted Postgres, confirm the target host supports every extension enabled in `pg_extension`. See [Moving to Cloud Postgres (Neon)](moving-to-neon.md).
