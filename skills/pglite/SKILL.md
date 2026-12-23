---
name: pglite
description: Adds, configures, and debugs PGlite (@electric-sql/pglite), real Postgres compiled to WASM that runs in the browser, Node.js, Bun, and Deno. Use when a project embeds Postgres in an app, a test suite, a worker, or an agent sandbox; when choosing PGlite persistence (memory, IndexedDB, OPFS, file system); when wiring PGlite into Vite, Next.js, or another bundler; when loading extensions such as pgvector or PostGIS; for live queries, React or Vue hooks, ORMs (Drizzle, Prisma, Kysely, Knex, TypeORM, node-postgres), or pglite-socket; for a database per test; and when moving a PGlite database to a Postgres server such as Neon.
metadata:
  source: https://github.com/electric-sql/pglite/tree/main/skills/pglite
---

# PGlite

PGlite is Postgres itself, compiled to WASM, with a TypeScript client. It is one embedded database with a single connection, in the same process as your code. There's no server to install or connect to.

Docs for agents: https://pglite.dev/llms.txt. Every page there is Markdown. A docs MCP server is at https://pglite.dev/mcp, with the tools `list_pages`, `get_page`, `search`, and `find_extensions`.

## When it fits

Use PGlite for:

- tests, with a fresh database per test;
- local-first and offline apps;
- in-browser demos and playgrounds;
- dev databases;
- sandboxes that give each agent or user its own Postgres.

Don't use PGlite as a production server for many concurrent clients. It runs one query at a time on one connection. Use a Postgres server such as Neon for that, and see "Moving to a Postgres server" below.

## Install

```bash
npm install @electric-sql/pglite
```

Companion packages pin an exact PGlite version as a peer dependency. This includes `@electric-sql/pglite-pgvector`, `-postgis`, `-react`, `-vue`, `-tools`, `-socket`, and `-sync`. Install releases that match the installed `@electric-sql/pglite`, and check with `npm view <package> peerDependencies`. A mismatch is the most common cause of "extension failed to load" errors.

## Create one database, once

```ts
import { PGlite } from "@electric-sql/pglite";

// Prefer create(): it resolves once the database is ready.
export const db = await PGlite.create("idb://my-app");
```

`new PGlite(dataDir)` also works, and queries wait for startup. Use `await db.waitReady` if you need to know when it's up.

Pick the storage with the `dataDir` prefix:

| `dataDir` | Where | Runtimes |
| --- | --- | --- |
| none, or `memory://` | In memory, gone on exit | All |
| `./path` or `file://path` | A directory on disk | Node.js, Bun, Deno |
| `idb://name` | IndexedDB | Browsers |
| `opfs-ahp://path` | OPFS, the fastest browser storage | Only inside a Web Worker, in Chrome and Firefox. Not Safari. |

Rules:

- **Keep one instance per `dataDir`, in one module, and import it.** PGlite isn't built for two instances on the same files. A browser app open in several tabs needs the multi-tab worker, which runs a single instance for all of them (`references/browser.md`).
- **Call `await db.close()` when you're done** (on exit, after tests, before a page unloads). Without it, the next open runs crash recovery, and `SERIAL` ids can skip ahead by up to 32.
- **`relaxedDurability: true`** returns results before IndexedDB finishes flushing. It's good for UIs. Don't use it where a lost last write matters.

## Query

```ts
// Parameterized: always pass values as params, never by string concatenation.
const { rows } = await db.query<{ id: number; task: string }>(
  "select id, task from todo where done = $1",
  [false]
);

// Tagged template: values become parameters.
const done = true;
await db.sql`update todo set done = ${done} where id = ${1}`;

// Several statements at once, with no params (migrations, seeds).
await db.exec(`
  create table if not exists todo (id serial primary key, task text, done bool default false);
`);

await db.transaction(async (tx) => {
  await tx.query("insert into todo (task) values ($1)", ["one"]);
  await tx.query("insert into todo (task) values ($1)", ["two"]);
});
```

`query` returns `{ rows, fields, affectedRows }`. Rows are objects by default; `{ rowMode: "array" }` returns arrays.

## Extensions

Pass the extension to `create`, then enable Postgres extensions in SQL:

```ts
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

const db = await PGlite.create({ extensions: { vector } });
await db.exec("create extension if not exists vector;");
```

- Contrib modules (`pgcrypto`, `pg_trgm`, `hstore`, `uuid-ossp`, …) ship inside `@electric-sql/pglite`. Import them from `@electric-sql/pglite/contrib/<name>`.
- Others (pgvector, PostGIS, Apache AGE, pgmq, pg_textsearch, …) are separate packages, versioned with PGlite.
- PGlite plugins (`live` and `electricSync`) add an API to the instance, such as `db.live`. They don't need `CREATE EXTENSION`.
- Every extension, with its import and SQL: https://pglite.dev/extensions.md, or the `find_extensions` MCP tool.

## Bundlers

PGlite loads its WASM and data with `new URL("…", import.meta.url)`. Most bundlers need one setting:

- **Vite:** `optimizeDeps: { exclude: ["@electric-sql/pglite"] }`. For workers, also set `worker: { format: "es" }`.
- **Next.js:** add `@electric-sql/pglite` and any extension packages to `transpilePackages`. Use PGlite only in client components or route handlers; for the browser, load it with a dynamic `import()` inside an effect. Some extension packages import `fs/promises` behind a Node check; in Turbopack, alias it for the browser (`references/bundlers.md`).
- **esbuild and others** that don't support `new URL(…, import.meta.url)`: serve `pglite.wasm`, `initdb.wasm`, and `pglite.data` yourself, and pass `pgliteWasmModule`, `initdbWasmModule`, and `fsBundle` to `create`.

Details and full configs: `references/bundlers.md`.

## Other parts

- **Tests:** a fresh in-memory database per test, or `clone()` of a seeded one. See `references/testing.md`.
- **Browser apps:** the multi-tab worker, OPFS, and live queries with React and Vue hooks. See `references/browser.md`.
- **ORMs and clients:** Drizzle, Prisma, Kysely, Knex, TypeORM, node-postgres, and pglite-socket (psql and any Postgres client). See `references/clients.md`.

## Moving to a Postgres server

PGlite and a Postgres server speak the same SQL, so an app can develop on PGlite and ship on a server. Dump with the WASM `pg_dump` from `@electric-sql/pglite-tools` and load the dump with `psql`. For Neon, `neon claim create --env-pull --referrer pglite` gives an agent a database without an account; the user claims it later. Steps and caveats: `references/neon.md`.

## Upgrading PGlite

A patch release (0.6.x) reads the same data directory. A minor release (0.5 → 0.6) can change Postgres's major version. Move the data with `pg_dump` from the old version into the new one, as https://pglite.dev/docs/upgrade.md describes. Don't point a new minor version at an old data directory.

## When something fails

- `Failed to fetch` for `pglite.wasm` or `pglite.data`: the bundler moved or inlined them. See `references/bundlers.md`.
- An extension fails to load, or `CREATE EXTENSION` says it isn't available: the extension package's version doesn't match PGlite's, or it wasn't passed in `extensions` when the instance was created.
- `opfs-ahp` errors on the main thread, or on Safari: OPFS needs a Web Worker and doesn't work on Safari. Use `idb://` there.
- Concurrent requests in a server seem to serialize: they do. PGlite has one connection. For a dev server that many clients share, use pglite-socket (`references/clients.md`).

## More references

Load only the one the task needs:

| Task | Reference |
| --- | --- |
| Installing, choosing a runtime, persistence and filesystems in depth | `references/setup-and-filesystems.md` |
| `.query()` vs `.exec()`, transactions, `LISTEN`/`NOTIFY`, the node-postgres adapter | `references/querying.md` |
| Live queries, React and Vue hooks, multi-tab apps | `references/live-queries.md` |
| Bundled `contrib/*` extensions, pgvector, PostGIS, dynamic loading | `references/extensions.md` |
| pglite-socket, `pgDump`, prepopulated FS | `references/tooling.md` |
| Drizzle, Prisma, Kysely and `pg` set up in detail | `references/orms.md` |
| Moving to cloud Postgres step by step, and dev-on-PGlite with prod-on-cloud | `references/moving-to-cloud-postgres.md` |
