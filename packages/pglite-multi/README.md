# pglite-multi

Multi-instance PGlite: a Postgres server with a postmaster and one backend
process per connection, inside one Node.js process or one browser page.
Sessions run at the same time, with normal Postgres transactions, locks,
notifications, parallel query and logical replication.

`@electric-sql/pglite` is a single-user Postgres with one connection. This
package is a separate build of Postgres and does not change it. It uses
`@electric-sql/pglite` for the query interface of a session and for `initdb`,
so install both:

```
npm install @electric-sql/pglite @electric-sql/pglite-multi
```

How it works is described in [ARCHITECTURE.md](./ARCHITECTURE.md).

## Usage

```ts
import { WorkerPostmaster } from '@electric-sql/pglite-multi'

// Node.js: the database is a directory on disk, or 'memory://'
const postmaster = await WorkerPostmaster.create('./pgdata')

const a = await postmaster.createSession() // a backend process of its own
const b = await postmaster.createSession() // another one

await a.exec('CREATE TABLE t (id int PRIMARY KEY, name text)')
await Promise.all([
  a.query('SELECT pg_sleep(1)'),
  b.query("INSERT INTO t VALUES (1, 'while a is busy')"),
])

await postmaster.close()
```

A session has the query interface of a `PGlite` (`query`, `exec`, `sql`,
`transaction`, `listen`...). `createConnection()` gives the bytes of the
Postgres protocol instead, which is what
[`@electric-sql/pglite-socket-multi`](../pglite-socket-multi) uses to let
`psql` and other clients connect over TCP.

### Options of `WorkerPostmaster.create(dataDir, options)`

- `database`, `username`: of the sessions (default `postgres`)
- `startParams`: server settings, such as `['-c', 'wal_level=logical']`
- `fs`: a `SharedMemFS` to use as the database, with `memory://`. It is exported
  here and can also be the `fs` of a single-user `PGlite`
- `onLog`: called with every line the server logs; `debug` prints them
- `webSocketUrl`: in a browser, where connections to other hosts go (see below)
- `memorySize`, `sharedMemorySize`, `backendMemory`, `auxProcessMemory`: how
  the memory is divided, which also decides how many processes fit

## In a browser

```ts
const postmaster = await WorkerPostmaster.create('memory://')
```

- **The page has to be cross-origin isolated:** it must be served with
  `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. The memory of the server is a
  `SharedArrayBuffer`, which a page only gets with these.
- **The database is in memory** and is gone when the page is closed.
- **Connections to other hosts** (a subscription, `dblink`, `postgres_fdw`) go
  through a WebSocket, as a page has no TCP sockets: `webSocketUrl`, by default
  `wss://<host>/v2` (Neon). Use `sslmode=disable` in the connection string, the
  WebSocket encrypts.
- **Without a bundler,** the page needs an import map for
  `@electric-sql/pglite` and `@electric-sql/pglite/basefs`, as in the
  examples. An import map does not reach workers, so creating the server inside
  a worker needs a bundler.

Two pages to try, in [examples](./examples):

```
cd packages
npx serve -c pglite-multi/examples/serve.json
```

Then open `/pglite-multi/examples/` (two sessions at work) or
`/pglite-multi/examples/replication` (subscribes to a publication of a remote
server).

## Limits

- Node.js 24 or later, or a current Chromium, Firefox or WebKit.
- The number of processes is bounded by the memory, about 25 to 30 by default,
  of which Postgres needs about six for itself.
- A backend has a fixed amount of memory (`backendMemory`, 128 MB by default).
- The contrib extensions are included. Third-party extensions are not.

## Development

The WASM build is a separate one. At the root of the repository:

```
pnpm wasm:build:multi   # builds postgres-pglite, copies the result to ./release
pnpm --filter @electric-sql/pglite build
pnpm --filter @electric-sql/pglite-multi build
```

Then, here: `pnpm test` (Node.js) and `pnpm test:web` (browsers, with
Playwright; `BROWSERS=chromium,firefox,webkit` chooses which).
