---
title: Move a PGlite database to Neon
description: Dump a PGlite database with pg_dump, load it into a Neon Postgres database, and point the app at Neon.
url: https://pglite.dev/prompts/move-to-neon.md
---

These are the official steps from the PGlite docs (https://pglite.dev) for moving a PGlite database to Neon's serverless Postgres. Do every step yourself. Ask the user before you change which database the app uses in production.

## 1. Find the PGlite database

Find the module that creates the PGlite instance, and its data directory (for example `./pgdata`). A database in the browser (`idb://` or `opfs-ahp://`) can't be dumped from the command line. Run the dump in the app instead and save the file, or recreate the data from migrations and seeds.

## 2. Dump it

Install the WASM `pg_dump`, at the release that matches the project's `@electric-sql/pglite`:

```bash
npm install --save-dev @electric-sql/pglite-tools
```

Write a one-off script, then run it with nothing else holding the data directory open:

```ts
import { writeFile } from "node:fs/promises";

import { PGlite } from "@electric-sql/pglite";
import { pgDump } from "@electric-sql/pglite-tools/pg_dump";

const pg = await PGlite.create("./pgdata");
const dump = await pgDump({ pg });
await writeFile("dump.sql", await dump.text());
await pg.close();
```

## 3. Get a Neon database

- **The user already has a Neon project:** ask which one, and use its connection string.
- **The user has no Neon account, or isn't around to sign in:** create a claimable database. Read https://neon.com/auth.md?utm_source=pglite&utm_medium=homepage&utm_campaign=pglite first and follow it. It covers `neon claim create --env-pull --referrer pglite`, which writes a `DATABASE_URL` to `.env`, and how the user claims the database later.

## 4. Check the versions

PGlite 0.6 runs Postgres 19. Run `select version();` against the Neon database. If Neon runs an older major version, the dump can contain statements it rejects. Load it, and fix any statement that fails, rather than giving up.

Check that the extensions the database uses exist on Neon:

```sql
select name from pg_available_extensions order by name;
```

## 5. Load the dump

```bash
psql "$DATABASE_URL" -f dump.sql
```

Then compare row counts for the main tables between PGlite and Neon.

## 6. Point the app at Neon

- Replace the PGlite client with a Postgres driver: `@neondatabase/serverless`, `pg`, or `postgres.js`, with `DATABASE_URL`.
- With Drizzle, Kysely, or another ORM, switch its driver and keep the queries and migrations.
- Keep PGlite for tests if the project likes it. The same migrations run on both.

## 7. Tell the user

Say where the data now lives, how to claim the database if it's a claimable one, and what still uses PGlite.
