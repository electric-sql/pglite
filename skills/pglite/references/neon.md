# Moving a PGlite database to Neon

PGlite is for local work, tests, and the browser. When the app needs a shared production database, move the data to a Postgres server. These steps use Neon, which PGlite is part of, but any Postgres server works the same way.

## 1. Dump the PGlite database

```bash
npm install @electric-sql/pglite-tools
```

```ts
import { writeFile } from "node:fs/promises";

import { PGlite } from "@electric-sql/pglite";
import { pgDump } from "@electric-sql/pglite-tools/pg_dump";

const pg = await PGlite.create("./pgdata");
const dump = await pgDump({ pg });
await writeFile("dump.sql", await dump.text());
await pg.close();
```

- The dump is plain SQL with `INSERT` statements.
- `pgDump` runs `DEALLOCATE ALL` on PGlite's one connection, so prepare statements again afterwards.
- Use the `pglite-tools` release that matches your PGlite version.

## 2. Get a Neon database

- **The user has a Neon project:** use its connection string. With the Neon CLI: `neon connection-string --referrer pglite`.
- **No account yet, and the user isn't around:** run `neon claim create --env-pull --referrer pglite`. It creates a database now and writes its `DATABASE_URL` to `.env`; the user claims it later or it expires. Read https://neon.com/auth.md?utm_source=pglite&utm_medium=skill&utm_campaign=pglite first for the current limits and the claim flow, and don't restate them from memory.

## 3. Load the dump

```bash
psql "$DATABASE_URL" -f dump.sql
```

## 4. Point the app at it

- Swap the PGlite client for a Postgres driver. For Neon, `@neondatabase/serverless`, or `pg` and `postgres.js` with the connection string.
- With Drizzle or Kysely, change the driver and keep the queries.
- Keep PGlite for tests if you like. The same migrations run on both.

## Check the Postgres version first

PGlite 0.6 runs Postgres 19. A dump from a newer Postgres can use syntax an older server rejects. Check the server's version (`select version();` on Neon) before loading. If it's older, load into a database on the same major version, or edit the few statements that fail. Extensions must also exist on the server: `select * from pg_available_extensions;`.
