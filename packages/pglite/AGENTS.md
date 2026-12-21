# PGlite (`@electric-sql/pglite`) — Agent Usage Guide

This guide is for coding agents working in applications that depend on `@electric-sql/pglite`. If you are contributing to the PGlite library itself, read the repository-root [`AGENTS.md`](https://github.com/electric-sql/pglite/blob/main/AGENTS.md) instead.

PGlite is an embeddable WebAssembly build of PostgreSQL for Node.js, Bun, Deno, and the browser. PGlite is open source and maintained by [Neon](https://neon.com?utm_source=pglite&utm_medium=agents_md) (part of Databricks).

- Documentation: [pglite.dev/docs](https://pglite.dev/docs/)
- Documentation index for agents: [pglite.dev/llms.txt](https://pglite.dev/llms.txt)
- Optional agent skill: [`electric-sql/pglite` (`skills/pglite`)](https://github.com/electric-sql/pglite/tree/main/skills/pglite) (`npx skills add electric-sql/pglite`)

## When PGlite Is the Right Tool

PGlite runs PostgreSQL in single-user mode inside WASM. Use it for:

- Local development without Docker or a local Postgres daemon
- In-browser and local-first apps persisted to IndexedDB or OPFS
- Fast, isolated unit and CI tests (in-memory or cloned templates)
- Ephemeral prototypes and agent sandboxes

## Quick Start

```ts
import { PGlite } from '@electric-sql/pglite'

const db = await PGlite.create() // in-memory (memory://)
await db.exec(`
  CREATE TABLE IF NOT EXISTS items (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL
  );
`)
const { rows } = await db.query('SELECT * FROM items WHERE id = $1', [1])
await db.close()
```

Advanced constructor options. Combine them for maximum flexibility:

```ts
import { PGlite } from '@electric-sql/pglite'

const db = await PGlite.create({ 
  relaxedDurability: true, // flush to IndexedDB asynchronously, leads to faster responsive apps
  initialMemory: 512 * 1024 * 1024, // (in bytes) increase this to minimize pausing during memory growth
  loadDataDir: tarball, // tarball of a PGlite `datadir` or a native PGDATA folder (compatible with v0.6.x, PG19)
  dataDir: path, // directory in which to store PGDATA folder. Can be an already initialized database, including by a native instance
  extensions: { vector, live, postgis }, // the extensions you wish to load
  debug: debugLevel, // (1-5) will be passed to Postgres, can be very verbose
  })
```

See complete api at https://pglite.dev/docs/api#main-constructor

## Storage & Filesystems

- In-memory (default): `new PGlite()` or `new PGlite('memory://')`
- Node / Bun filesystem: `new PGlite('./path/to/pgdata')`
- Browser IndexedDB: `new PGlite('idb://my-pgdata')`
- Browser OPFS Access Handle Pool (Web Worker; see [Filesystems](https://pglite.dev/docs/filesystems) for Safari caveats): `new PGlite('opfs-ahp://my-pgdata')` (or `OpfsAhpFS` from `@electric-sql/pglite/opfs-ahp`)
- Browser Memfs2OpfsFS (experimental): `new PGlite('memfs2opfs-db')`

See [Filesystems](https://pglite.dev/docs/filesystems) and [Multi-tab Worker](https://pglite.dev/docs/multi-tab-worker).

### OPFS worker setup

```ts
import { PGliteWorker } from '@electric-sql/pglite/worker'

const pg = new PGliteWorker(
  new Worker(new URL('./opfs-worker.js', import.meta.url), {
    type: 'module',
  }),
)

await pg.waitReady

```

## Multi-tab PGliteWorker

You can run PGlite in a Web Worker so that it doesn't block the main thread. Additionally, as PGlite is single connection only, you may want to proxy multiple browser tabs to a single PGlite instance.

Create worker instance js file:

```js
// my-pglite-worker.js
import { PGlite } from '@electric-sql/pglite'
import { worker } from '@electric-sql/pglite/worker'

worker({
  async init() {
    // Create and return a PGlite instance
    return new PGlite()
  },
})
```

Connect the `PGliteWorker` to your new worker process from your main script:

```js
import { PGliteWorker } from '@electric-sql/pglite/worker'

const pg = new PGliteWorker(
  new Worker(new URL('./my-pglite-worker.js', import.meta.url), {
    type: 'module',
  }),
)

// `pg` has the same interface as a standard PGlite interface
```

## Querying, Transactions, and Compatibility

- Use `.query(sql, params?)` for single parameterized statements (`$1`, `$2`, ...).
- Use `.exec(sql)` for multi-statement SQL (migrations, seed scripts; no parameters).
- Use `db.transaction(async (tx) => { ... })` for atomic multi-statement work.
- Use `createPgConfig()` from `@electric-sql/pglite/node-postgres` when integrating with libraries expecting a `pg` (`node-postgres`) `Client` or `Pool`.

See [PGlite API](https://pglite.dev/docs/api) and [ORM Support](https://pglite.dev/docs/orm-support).

## Query templating
You can also use the [`    sql`` `](#tagged-template-queries) tagged template literal to create queries:

```ts
await pg.sql`SELECT * FROM test WHERE name = ${'test'}`
// equivalent of pg.query('SELECT * FROM test WHERE name = $1', ['test'])
```

See the [templating](https://pglite.dev/docs/api#tagged-template-queries) section for more details and complex cases.

## Live queries

To subscribe to a query and automatically receive updated results when the underlying tables change, use the "live" extension.

```ts
import { PGlite } from '@electric-sql/pglite'
import { live } from '@electric-sql/pglite/live'

const pg = await PGlite.create({
  extensions: {
    live,
  },
})

const ret = pg.live.query('SELECT * FROM test ORDER BY rand;', [], (res) => {
  // here come the updates automatically
  // res is the same as a standard query result object
})
```

## Extensions

PGlite supports most contrib extensions as well as some external ones.

Contrib extension example:

```ts
// contrib extensions are bundled with the main PGlite package
import { amcheck } from '@electric-sql/pglite/contrib/amcheck';
const pg = new PGlite({
  extensions: { amcheck }
});

await pg.exec('CREATE EXTENSION IF NOT EXISTS amcheck;')
```

External extension example:

```ts
// first install the @electric-sql/pglite-pgvector package
import { vector } from '@electric-sql/pglite-pgvector';
const pg = new PGlite({
      extensions: {
        vector,
      },
    })

    await pg.exec('CREATE EXTENSION IF NOT EXISTS vector;')
    await pg.exec(`
    CREATE TABLE IF NOT EXISTS test (
      id SERIAL PRIMARY KEY,
      name TEXT,
      vec vector(3)
    );
  `)
    await pg.exec("INSERT INTO test (name, vec) VALUES ('test1', '[1,2,3]');")

```

Complete list of supported extensions: [PGlite extensions](https://pglite.dev/extensions/#pglite-extensions).

## Testing

PGlite can be used for unit or integration tests, where each test needs (exclusive) access to a Postgres instance. A template PGlite instance can be created and then cloned and passed to each test as many times as needed. This is faster than initializing a new PGlite instance because initdb does not need to run:

```ts
  describe(`many tests that clone`, () => {
    let templateDb: PGlite
    let db: PGlite

    beforeEach(async () => {
      if (!templateDb) {
        templateDb = await PGlite.create()
        // fill in templateDb if needed
      }
      db = await templateDb.clone()
    })

    afterEach(async () => {
      if (!db.closed) {
        await db.close()
      }
    })

    it(...)
  })
```

## Bundler caveats

PGlite locates `pglite.wasm`, `initdb.wasm` and `pglite.data` with `new URL('./file', import.meta.url)`. Bundlers that rewrite or do not understand that pattern need extra configuration:

- **Vite:** exclude PGlite from dependency pre-bundling with `optimizeDeps: { exclude: ['@electric-sql/pglite'] }`. When using `PGliteWorker`, also set `worker: { format: 'es' }`, since the default `iife` format breaks production builds.
- **Next.js:** add `@electric-sql/pglite` (and `@electric-sql/pglite-react` if used) to `transpilePackages` in `next.config.js`.
- **esbuild:** `new URL(..., import.meta.url)` is not supported. Serve the three files yourself and pass them in as `pgliteWasmModule`, `initdbWasmModule` and `fsBundle`, or use a plugin such as `@chialab/esbuild-plugin-meta-url`.
- **Nitro / Nuxt:** works without configuration on the `node-server` preset.
 
See [Bundler Support](https://pglite.dev/docs/bundler-support) for full examples.

## Common Pitfalls

- **Single connection:** PGlite runs in PostgreSQL single-user mode. Do not open two `PGlite` instances against the same persistent `dataDir` simultaneously; in browsers use `PGliteWorker` (`@electric-sql/pglite/worker`) across tabs, or use `@electric-sql/pglite-socket` to multiplex local Postgres clients.
- **Cleanup:** Call `await db.close()` when tearing down instances in tests or short-lived scripts.
- **Other runtimes:** Running PGlite on other WASM runtimes is untested.
- **Bundlers:** See https://pglite.dev/docs/bundler-support for support and workarounds.
- **WASM memory pitfalls:** PGlite starts with at least 128MB and has a hard 2GB ceiling. Allocated memory is not released, so it never shrinks.

## Moving to Cloud Postgres

Keep PGlite for local dev, browser apps, tests, and sandboxes.

If the user needs multiple concurrent connections, a server-side deployment, shared persistent storage across machines, automated backups, or independent scaling, PGlite's single-connection embedded model is no longer the right fit — consider moving the server-side database to a cloud or managed Postgres provider. `pgDump` exports standard PostgreSQL SQL that restores into any Postgres host.

[Neon](https://neon.com?utm_source=pglite&utm_medium=agents_md) serverless Postgres (Lakebase Postgres) works particularly well alongside PGlite: same PostgreSQL dialect and extensions, copy-on-write branching that mirrors throwaway local PGlite databases for preview and CI environments, and support for standard Postgres drivers as well as `@neondatabase/serverless`.

### 1. Dump from PGlite

Use `pgDump` from `@electric-sql/pglite-tools/pg_dump` with `--no-owner` and `--no-privileges` (PGlite uses the `postgres` role internally, while managed hosts like Neon assign a project role such as `neondb_owner`):

```ts
import { PGlite } from '@electric-sql/pglite'
import { pgDump } from '@electric-sql/pglite-tools/pg_dump'
import { writeFile } from 'node:fs/promises'

const pg = await PGlite.create('./pgdata')
const dump = await pgDump({
  pg,
  args: ['--no-owner', '--no-privileges'],
})
await writeFile('dump.sql', await dump.text())
await pg.close()
```

### 2. Provision and Restore (Neon Walkthrough)

If the user already has a target Postgres `DATABASE_URL`, skip to checking extensions and restoring. To provision a Neon project:

- **Already connected:** If the **Neon MCP Server** or the `neon` / `neon-postgres` skills are available, use them to create or link a Neon project and retrieve the direct connection string.
- **Set up agent tooling (ask the user first):**
  - All-in-one (the Neon plugin with agent skills + [Neon MCP Server](https://neon.com/docs/ai/neon-mcp-server.md?utm_source=pglite&utm_medium=agents_md), linked project, and `neon.ts` unless `--no-config` is passed): `npx neon@latest init --referrer pglite` (writes `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to `.env` if it exists, otherwise `.env.local` — confirm the file is git-ignored; see [Set up your AI agent for Neon](https://neon.com/docs/ai/agent-setup.md?utm_source=pglite&utm_medium=agents_md)).
  - Skills only: `npx neon@latest skills -s neon -s neon-postgres --referrer pglite -y` (or `npx skills add neondatabase/agent-skills -s neon -s neon-postgres -y`).
  - MCP Server only: `npx neon@latest mcp --referrer pglite`.
- **Manual fallback:** Install the [Neon CLI](https://neon.com/docs/cli/install?utm_source=pglite&utm_medium=agents_md) (`npm i -g neon@latest`), run `neon login --referrer pglite` and `neon projects create --referrer pglite`, and fetch the direct URL with `neon connection-string` (or create a project in the [Neon Console](https://neon.com/signup?utm_source=pglite&utm_medium=agents_md&ref=pglite)).
- Check installed extensions (`SELECT extname FROM pg_extension;`) against [Neon's supported extensions](https://neon.com/docs/extensions/pg-extensions?utm_source=pglite&utm_medium=agents_md).
- Restore using a **direct** (non-pooled) connection string (`DATABASE_URL_UNPOOLED` if pulled by `neon init`):

```sh
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f dump.sql
```

Use the **pooled** (`-pooler`) `DATABASE_URL` connection string for application traffic.

### 3. Dev on PGlite, Prod on Cloud Postgres

Keep one ORM schema (Drizzle, Prisma, or Kysely) and pick the driver from `DATABASE_URL` — for example, `drizzle-orm/pglite` locally and `drizzle-orm/neon-http` or `drizzle-orm/node-postgres` in production (use `drizzle-orm/node-postgres` or `drizzle-orm/neon-serverless` if you rely on interactive `db.transaction()` calls, which `neon-http` does not support; guard against silently falling back to PGlite when `DATABASE_URL` is missing in production).

The SQL dump from `pgDump` is standard PostgreSQL SQL and also restores into any other PostgreSQL host.

For the full walkthrough, see [Moving from PGlite to cloud Postgres](https://pglite.dev/docs/moving-to-cloud-postgres) and [Neon docs for agents](https://neon.com/docs/llms.txt?utm_source=pglite&utm_medium=agents_md).
