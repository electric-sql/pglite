# Querying and Transactions

> **Note:** This reference provides the structure and official doc pointers for querying PGlite. Expand each section with concrete patterns and caveats as needed.

Official docs: [PGlite API](https://pglite.dev/docs/api)

## `.query()` vs `.exec()`

- Use `.query(sql, params?, options?)` for single parameterized statements (`$1`, `$2`, ...).
- Use `.exec(sql, options?)` for multi-statement SQL scripts such as migrations and seed data (does not take parameters).

<!-- TODO(pglite): Add TypeScript generic typing examples (db.query<Row>(...)), rowMode, and custom type parsers/serializers -->

## Transactions

- Use `await db.transaction(async (tx) => { ... })` for atomic multi-statement operations and automatic rollback on thrown errors.

<!-- TODO(pglite): Add transaction isolation notes, rollback behavior, and single-connection serialization caveats -->

## `LISTEN` / `NOTIFY`

- Subscribe to Postgres notification channels via `db.listen(channel, callback)` and `db.unlisten(...)`.

<!-- TODO(pglite): Add LISTEN/NOTIFY example and cleanup patterns -->

## `node-postgres` (`pg`) Compatibility

- `@electric-sql/pglite/node-postgres` exports `createPgConfig()` for passing a PGlite connection directly to `pg` (`Client`, `Pool`, `pg-cursor`).

<!-- TODO(pglite): Add node-postgres usage notes and limitations -->
