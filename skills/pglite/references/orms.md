# ORMs and Query Builders

> **Note:** This reference provides the structure and official doc pointers for using ORMs with PGlite. Expand each section with concrete patterns and caveats as needed.

Official docs: [ORM and Query Builder Support](https://pglite.dev/docs/orm-support)

## Drizzle ORM

- Use `drizzle-orm/pglite` with a `PGlite` client instance for local dev and tests.
- To deploy the same schema to cloud Postgres, swap the driver based on `DATABASE_URL` (for example `drizzle-orm/neon-http` or `drizzle-orm/node-postgres` with Neon) — see [Moving to Cloud Postgres](moving-to-cloud-postgres.md#5-dev-on-pglite-prod-on-cloud-postgres).

<!-- TODO(pglite): Add Drizzle kit migration workflow with PGlite -->

## Prisma

- Prisma supports local development backed by PGlite via `prisma dev`.

<!-- TODO(pglite): Add Prisma adapter / local dev details and migration notes -->

## Kysely

- Kysely (`>= 0.29.0`) includes a built-in `PGliteDialect`.

<!-- TODO(pglite): Add Kysely PGliteDialect setup and migration notes -->

## `node-postgres` (`pg`)

- `@electric-sql/pglite/node-postgres` provides `createPgConfig()` for tools and libraries expecting a `pg` `Client` or `Pool`.

<!-- TODO(pglite): Add TypeORM / pg adapter notes and limitations -->
