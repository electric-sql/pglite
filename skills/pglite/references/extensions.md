# Extensions

> **Note:** This reference provides the structure and official doc pointers for PGlite extensions. Expand each section with concrete patterns and caveats as needed.

Official docs: [Extensions Catalog](https://pglite.dev/extensions/) · [Extension Development](https://pglite.dev/extensions/development) · [Locale Support](https://pglite.dev/docs/localesupport)

## Bundled `contrib/*` Extensions

- Import contrib extensions from `@electric-sql/pglite/contrib/<name>` (for example, `citext`, `pg_trgm`, `uuid_ossp`, `hstore`, `ltree`) and pass them to `extensions` in `PGlite.create(...)`.
- Run `CREATE EXTENSION IF NOT EXISTS ...;` after initializing the instance.

<!-- TODO(pglite): Add example loading contrib extensions and notes on lazy/dynamic loading -->

## External WASM Extensions (`pgvector`, PostGIS, etc.)

- Install dedicated extension packages such as `@electric-sql/pglite-pgvector` (`import { vector } from '@electric-sql/pglite-pgvector'`), `@electric-sql/pglite-postgis`, and `@electric-sql/pglite-age`.

<!-- TODO(pglite): Add usage snippets for pgvector, PostGIS, and other ported extensions -->

## Compatibility When Moving to Cloud Postgres

- Before dumping a PGlite database to a cloud or managed Postgres provider (such as Neon), confirm the target host supports every extension enabled in `pg_extension`. See [Moving to Cloud Postgres](moving-to-cloud-postgres.md).
