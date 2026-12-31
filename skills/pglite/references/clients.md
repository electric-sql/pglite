# ORMs, clients, and pglite-socket

PGlite has one connection. In-process clients take the instance. Anything that needs a host and port goes through pglite-socket.

## In-process drivers

```ts
// Drizzle
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

const client = await PGlite.create("./pgdata");
export const db = drizzle(client);
```

```ts
// Kysely
import { PGlite } from "@electric-sql/pglite";
import { Kysely, PGliteDialect } from "kysely";

export const db = new Kysely<Database>({
  dialect: new PGliteDialect({ pglite: new PGlite() }),
});
```

```ts
// node-postgres (pg), and libraries built on it
import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import { Client } from "pg";

const client = new Client(createPgConfig()); // or createPgConfig(existingPGliteInstance)
await client.connect();
```

- Knex: `knex-pglite`.
- TypeORM: `typeorm-pglite`.
- Prisma: `npx prisma dev` runs a local Prisma Postgres backed by PGlite.
- Every setup: https://pglite.dev/docs/orm-support.md

## pglite-socket: a Postgres server for any client

```bash
npm install @electric-sql/pglite-socket
npx pglite-server --db=./dev-db --port=5432
# then: psql -h localhost -p 5432 -U postgres
```

- Clients connect to `localhost:5432`, database `postgres`, as user `postgres` with password `postgres`. SSL isn't supported, so set `PGSSLMODE=disable` (or `sslmode=disable` in the URL).
- `--run "npm run dev" --include-database-url` starts your app with `DATABASE_URL` set. The server shuts down if the command fails (exits non-zero), and otherwise keeps running.
- `--exit-after-run` (pglite-socket 0.3.4 and later) shuts the server down whenever the `--run` command exits, and exits with its code. Use it for one-off jobs such as migrations in a script or CI: `npx pglite-server --port=0 --include-database-url --exit-after-run --run "npm run migrate"`. `--port=0` picks a free port, and `DATABASE_URL` points at it. 0.3.3 and earlier fail with `Unknown option '--exit-after-run'`, so check the installed version first. 0.3.4 also runs `--run` through a shell, so `&&` and quoted arguments work.
- `-m, --max-connections` multiplexes several clients over PGlite's one connection. That differs from a real Postgres server, so not every tool is guaranteed to work.
- It's for development and tests, not production traffic.

Full options: https://pglite.dev/docs/pglite-socket.md
