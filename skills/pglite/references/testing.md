# Testing with PGlite

Give every test its own Postgres, in memory, with the real schema. There's no Docker, no shared database, and nothing to clean up.

## A fresh database per test

```ts
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach } from "vitest";

let db: PGlite;

beforeEach(async () => {
  db = await PGlite.create(); // in memory
  await db.exec(schemaSql); // your migrations, as SQL
});

afterEach(async () => {
  await db.close();
});
```

## Faster: clone a seeded database

Migrate and seed once, then `clone()` per test. A clone is an independent copy, so writes in one test don't reach another.

```ts
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";

let template: PGlite;
let db: PGlite;

beforeAll(async () => {
  template = await PGlite.create();
  await template.exec(schemaSql);
  await template.exec(seedSql);
});

beforeEach(async () => {
  db = await template.clone();
});

afterEach(async () => {
  await db.close();
});

afterAll(async () => {
  await template.close();
});
```

`clone()` runs a `CHECKPOINT` first, so sequences continue where the template stopped. `clone(false)` skips it and is faster, but `SERIAL` values in the clone can jump by up to 32.

## Fixtures from a file

`await db.dumpDataDir()` returns a tarball of the database. Save it, then start from it with `PGlite.create({ loadDataDir: blob })`. It only loads into the same PGlite minor version.

## With an ORM

Pass the test's instance to the ORM's PGlite driver; see `clients.md`. For tools that need a connection string (migration CLIs, other processes), run pglite-socket and point them at it.

## In CI

- PGlite tests run in standard Node/Bun CI runners with no Postgres service container required.
- For end-to-end tests against production-like multi-connection Postgres or preview environments, pair local PGlite tests with [cloud branching](moving-to-cloud-postgres.md#6-cloud-branching-for-prs-and-previews).
