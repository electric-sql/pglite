# ORMs and Query Builders

Official docs: [ORM and Query Builder Support](https://pglite.dev/docs/orm-support)

## Drizzle ORM

- Use `drizzle-orm/pglite` with a `PGlite` client instance for local dev and tests.
- To deploy the same schema to cloud Postgres, swap the driver based on `DATABASE_URL` (for example `drizzle-orm/neon-http` or `drizzle-orm/node-postgres` with Neon) — see [Moving to Cloud Postgres](moving-to-cloud-postgres.md#5-dev-on-pglite-prod-on-cloud-postgres).

```ts
// db.ts
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import * as schema from './schema'

export const client = new PGlite('./pgdata')
export const db = drizzle({ client, schema })
```

Migration workflow with `drizzle-kit` (`npm i -D drizzle-kit`):

```ts
// drizzle.config.ts
import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  driver: 'pglite',
  schema: './src/schema.ts',
  out: './drizzle',
  dbCredentials: { url: './pgdata' },
})
```

1. `npx drizzle-kit generate` — diff the schema against the previous snapshot and write SQL migration files to `./drizzle`. This step does not touch a database, so the same files are used for PGlite and for cloud Postgres.
2. Apply them. From the CLI: `npx drizzle-kit migrate` (or `npx drizzle-kit push` to sync the schema directly without migration files while prototyping). From code, which is what browser apps and tests need:

```ts
import { migrate } from 'drizzle-orm/pglite/migrator'

await migrate(db, { migrationsFolder: './drizzle' })
```

- **Stop the app before running `drizzle-kit migrate` / `push` / `studio` against a filesystem `dataDir`.** The CLI opens its own PGlite instance, and two instances must not share one data directory. Applying migrations from code at startup avoids the problem.
- **Tests:** create an in-memory `new PGlite()`, wrap it with `drizzle()`, and call `migrate()` in setup (or clone a migrated template; see [Testing](testing.md)).
- **Browser:** the file-based `migrate()` needs a filesystem. Bundle the generated SQL (for example with Vite's `?raw` imports) and run it with `client.exec()`, tracking applied migrations in a table.
- Use the object form `drizzle({ client, schema })`; `drizzle-orm/pglite` supports interactive `db.transaction()` since it runs on PGlite's own transaction API.

## Prisma

- Prisma supports local development backed by PGlite via `prisma dev`.

```bash
npx prisma init
npx prisma dev   # starts a local Prisma Postgres backed by PGlite and prints a connection string
```

- Put the printed `prisma+postgres://localhost:PORT/?api_key=...` URL in `.env` as `DATABASE_URL`, then use Prisma as usual: `npx prisma db push` or `npx prisma migrate dev`, and `new PrismaClient()` in code. `prisma dev` must stay running while the app or migrations run. See the [Prisma local development docs](https://www.prisma.io/docs/postgres/database/local-development).
- **Prisma manages this PGlite instance itself.** Application code does not import `@electric-sql/pglite` and cannot reach PGlite-specific APIs (live queries, `dumpDataDir`) through it.
- **Using an existing PGlite instance with Prisma Client:** the third-party [`pglite-prisma-adapter`](https://www.npmjs.com/package/pglite-prisma-adapter) driver adapter wraps a `PGlite` client for `new PrismaClient({ adapter })`. It is community-maintained; check its README for the Prisma versions it supports before adding it.
- **Migrations against your own PGlite database:** the Prisma CLI needs a connection URL, not an in-process instance. Either expose the database with `pglite-server` and point `DATABASE_URL` at it (use `--max-connections` above `1`; see [Tooling](tooling.md)), or generate SQL with `prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script` and apply it with `db.exec()`.
- For production, keep the same `schema.prisma` and set `DATABASE_URL` to the cloud Postgres connection string.

## Kysely

- Kysely (`>= 0.29.0`) includes a built-in `PGliteDialect`.

```ts
import { PGlite } from '@electric-sql/pglite'
import { Kysely, PGliteDialect } from 'kysely'

interface Database {
  person: { id: string; name: string }
}

export const db = new Kysely<Database>({
  dialect: new PGliteDialect({
    pglite: new PGlite('./pgdata'), // or a (sync / async) factory: () => PGlite.create('./pgdata')
  }),
})

const people = await db.selectFrom('person').selectAll().execute()
await db.destroy()
```

- **Check the installed Kysely version first.** `PGliteDialect` is exported from `kysely` itself from `0.29.0`; on older versions upgrade rather than adding a third-party dialect.
- When `pglite` is a factory function, the instance is created lazily on the first query.
- **Migrations:** Kysely's own `Migrator` (with `FileMigrationProvider` in Node, or an inline provider object in the browser) works unchanged on the PGlite dialect; run `await migrator.migrateToLatest()` at startup or in test setup. The same migrations run against cloud Postgres by switching to `PostgresDialect`.
- Everything runs on PGlite's single connection: `db.transaction()` works, but a long transaction blocks all other queries.

## `node-postgres` (`pg`)

- `@electric-sql/pglite/node-postgres` provides `createPgConfig()` for tools and libraries expecting a `pg` `Client` or `Pool`.

```ts
import { Pool } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { createPgConfig } from '@electric-sql/pglite/node-postgres'

const pglite = await PGlite.create('./pgdata')
export const pool = new Pool(createPgConfig(pglite))
```

- Use this for any library that accepts a `pg` `Pool` / `Client` or a `pg` config object (for example `drizzle-orm/node-postgres`, or Kysely's `PostgresDialect`), so local and production code share one driver path.
- **Limitations:** Node.js only; pool size is fixed at `1`, so code that needs two connections at once (a transaction plus a second pooled query, advisory-lock based migration runners) waits forever; no SSL or query cancellation; libraries that only accept a connection **string** cannot use it. See [Querying](querying.md#node-postgres-pg-compatibility).
- **Connection-string-only tools** (migration CLIs, GUI clients, ORMs without a PGlite driver): run `pglite-server` and connect over the wire protocol instead; see [Tooling](tooling.md).

## Other ORMs (Third-Party Drivers)

- **TypeORM:** [`typeorm-pglite`](https://www.npmjs.com/package/typeorm-pglite) plugs into TypeORM's `postgres` type: `new DataSource({ type: 'postgres', driver: new PGliteDriver().driver, ... })`; `getPGliteInstance()` returns the underlying instance.
- **Knex.js:** [`knex-pglite`](https://github.com/czeidler/knex-pglite): `knex({ client: ClientPgLite, dialect: 'postgres', connection: { connectionString: 'idb://my-database' } })`.
- **Orange ORM:** built-in support via `map.pglite(dataDir)`.
- These packages are community-maintained and track PGlite releases on their own schedule; check their peer dependency range against the installed `@electric-sql/pglite` before recommending them.
