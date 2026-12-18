# Setup and Filesystems

Official docs: [Getting Started](https://pglite.dev/docs/) · [Filesystems](https://pglite.dev/docs/filesystems) · [Bundler Support](https://pglite.dev/docs/bundler-support) · [Multi-tab Worker](https://pglite.dev/docs/multi-tab-worker)

## Installation

- Node.js / Bun / Deno: `npm install @electric-sql/pglite` (or `bun install` / `deno add npm:@electric-sql/pglite`)
- Browser: package manager import (`@electric-sql/pglite`) or CDN ESM import

## Initialization Patterns

- `new PGlite()` vs `await PGlite.create(dataDir?, options?)`
- Waiting for readiness (`await db.waitReady`) and closing cleanly (`await db.close()`)
- Prefer `await PGlite.create(...)`: it resolves once the database is ready and types the extension namespaces (`db.live`, ...) on the instance. `new PGlite(...)` returns immediately and does not type extension namespaces; queries wait for readiness on their own, so an explicit `await db.waitReady` is only needed to surface startup errors early.

```ts
import { PGlite } from '@electric-sql/pglite'

const db = await PGlite.create('./pgdata', {
  relaxedDurability: false,
  debug: 0,
})
// ...
await db.close()
```

Commonly used options (second argument, or the only argument with `dataDir` inside it):

| Option | Use |
| --- | --- |
| `dataDir` | Storage location when not passed as the first argument (see the table below) |
| `fs` | A filesystem instance (`MemoryFS`, `NodeFS`, `IdbFs`, `OpfsAhpFS`, `Memfs2OpfsFS`) instead of a `dataDir` prefix |
| `extensions` | `{ namespace: extension }` map; see [Extensions](extensions.md) |
| `relaxedDurability` | Return query results without waiting for the flush to storage; mainly for `idb://` |
| `loadDataDir` | `Blob` / `File` tarball from `db.dumpDataDir()` to start from instead of running `initdb` |
| `initialMemory` | Initial WASM memory in bytes; raise it for large databases to avoid memory-growth pauses |
| `debug` | Postgres debug level `1`-`5`, logged to the console |
| `username` / `database` | Role and database to connect as (default `postgres` / `postgres`) |
| `parsers` / `serializers` | Per-type-OID value conversion; see [Querying](querying.md) |
| `startParams` / `postgresqlconf` | Extra Postgres start parameters (spread `PGlite.defaultStartParams` first) or `postgresql.conf` lines |
| `pgliteWasmModule` / `initdbWasmModule` / `fsBundle` | Pre-fetched WASM modules and FS bundle, for bundlers and edge runtimes that cannot resolve them automatically |

Lifecycle caveats:

- **One instance per `dataDir`.** PGlite is single-user: never open the same data directory from two instances or processes at once. Create the instance once per process (module-level singleton) and reuse it; in dev servers with hot reload, cache it on `globalThis`.
- **Always `await db.close()`** on shutdown (`SIGINT` / `SIGTERM` handlers in Node, `pagehide` in the browser). An unclosed persistent database is recovered from its write-ahead log on the next start, and `SERIAL` columns can skip up to 32 values.
- **`loadDataDir` needs an empty `dataDir`** (it throws if a database already exists there), and its tarballs are PGlite-specific, tied to the PGlite version that produced them. Use `pgDump` to move data between PGlite versions or to another Postgres (see [Tooling](tooling.md)).
- **Extensions are fixed at startup.** They cannot be added to a running instance, and a persisted database must be reopened with the same `extensions` it was created with.

## Storage & Virtual Filesystems

| Environment | Storage Option | `dataDir` / FS | Notes |
| --- | --- | --- | --- |
| Any | Ephemeral in-memory | `memory://` (default) | Fast, discarded on close/reload |
| Node / Bun / Deno | Native filesystem | `./path/to/pgdata` | Persists across restarts via NodeFS |
| Browser | IndexedDB | `idb://my-pgdata` | Works on main thread and workers |
| Browser (Worker) | OPFS Access Handle Pool | `opfs-ahp://my-pgdata` (or `OpfsAhpFS` from `@electric-sql/pglite/opfs-ahp`) | Higher performance; requires Web Worker |
| Browser | In-memory, flushed to OPFS (experimental) | `memfs2opfs://my-pgdata` (or `Memfs2OpfsFS` from `@electric-sql/pglite/memfs2opfs`) | Works on main thread and workers, including Safari; whole database held in memory |

- **Default browser choice: `idb://`.** It works in Chrome, Firefox, and Safari. `opfs-ahp://` works in Chrome and Firefox only (Safari caps open sync access handles below what Postgres needs).
- **`idb://` loads the whole database into memory** on start and writes changed files back to IndexedDB after each query. Set `relaxedDurability: true` to return results immediately and flush asynchronously; this keeps UIs responsive at the cost of losing the last writes if the tab dies mid-flush. Leave it off where every acknowledged write must be durable.
- **`opfs-ahp://` only works inside a Web Worker.** Create the instance in a worker and talk to it through `PGliteWorker`:

```ts
// pglite-worker.ts
import { PGlite } from '@electric-sql/pglite'
import { worker } from '@electric-sql/pglite/worker'

worker({
  async init(options) {
    return new PGlite({ dataDir: options.dataDir })
  },
})
```

```ts
// main thread
import { PGliteWorker } from '@electric-sql/pglite/worker'

const db = await PGliteWorker.create(
  new Worker(new URL('./pglite-worker.ts', import.meta.url), { type: 'module' }),
  { dataDir: 'opfs-ahp://my-pgdata' },
)
```

- **`Memfs2OpfsFS` (`memfs2opfs://`) is an experimental alternative to `opfs-ahp://`.** Like `idb://`, it loads the whole database into memory on start and serves reads from memory, then flushes changed files to OPFS after each query (honouring `relaxedDurability`). Unlike `opfs-ahp://` it does not need a Web Worker, it keeps no pool of open access handles, and the OPFS directory mirrors the normal Postgres data directory layout. It also works in Safari, where `opfs-ahp://` does not, which makes it a good alternative for OPFS persistence across Chrome, Firefox, and Safari in spite of being experimental. Tell the user it is experimental when suggesting it; `idb://` stays the default.

```ts
import { PGlite } from '@electric-sql/pglite'
import { Memfs2OpfsFS } from '@electric-sql/pglite/memfs2opfs'

const db = await PGlite.create({
  fs: new Memfs2OpfsFS('my-pgdata', { maxConcurrentWrites: 16 }),
})
```

- **Multiple tabs:** two tabs must not open the same `idb://`, `opfs-ahp://`, or `memfs2opfs://` database directly; each would run its own Postgres over the same files. Use `PGliteWorker` for any persistent browser database that can be opened in more than one tab; it elects one leader tab to run PGlite and proxies the others to it. See [Live Queries](live-queries.md#multi-tab-browser-apps).
- **Unclean tab close:** call `db.close()` before unload, or run `CHECKPOINT` after writes that matter (not after every query on `idb://`, since it rewrites every changed file).

## Bundler Configuration

PGlite locates `pglite.wasm`, `initdb.wasm`, and `pglite.data` with `new URL('./file', import.meta.url)`. Most failures at startup in a bundled app are the bundler rewriting or dropping those assets.

- **Vite:** exclude PGlite from dependency pre-bundling, and emit workers as ES modules when using `PGliteWorker`:

```ts
// vite.config.ts
import { defineConfig } from 'vite'

export default defineConfig({
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  worker: { format: 'es' },
})
```

- **Next.js:** add `@electric-sql/pglite` (and `@electric-sql/pglite-react` if used) to `transpilePackages` in `next.config.js`. Browser-only storage (`idb://`, `opfs-ahp://`) must be created in client components, never during server rendering.
- **esbuild and other bundlers without `new URL(..., import.meta.url)` support:** copy the three files from `node_modules/@electric-sql/pglite/dist/` to a served directory and pass them in explicitly:

```ts
const [pgliteWasmModule, initdbWasmModule, fsBundle] = await Promise.all([
  WebAssembly.compileStreaming(fetch('/pglite.wasm')),
  WebAssembly.compileStreaming(fetch('/initdb.wasm')),
  fetch('/pglite.data').then((r) => r.blob()),
])
const db = await PGlite.create({ pgliteWasmModule, initdbWasmModule, fsBundle })
```

- **Nitro / Nuxt server routes:** work with the `node-server` preset without extra configuration.
- **Extension packages** ship their own bundle files resolved the same way; apply the same exclusions to them (for example `@electric-sql/pglite-pgvector`) if their assets fail to load.
