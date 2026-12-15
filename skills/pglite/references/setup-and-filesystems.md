# Setup and Filesystems

> **Note:** This reference provides the structure and official doc pointers for PGlite setup and storage. Expand each section with concrete patterns and caveats as needed.

Official docs: [Getting Started](https://pglite.dev/docs/) · [Filesystems](https://pglite.dev/docs/filesystems) · [Bundler Support](https://pglite.dev/docs/bundler-support) · [Multi-tab Worker](https://pglite.dev/docs/multi-tab-worker)

## Installation

- Node.js / Bun / Deno: `npm install @electric-sql/pglite` (or `bun install` / `deno add npm:@electric-sql/pglite`)
- Browser: package manager import (`@electric-sql/pglite`) or CDN ESM import

## Initialization Patterns

- `new PGlite()` vs `await PGlite.create(dataDir?, options?)`
- Waiting for readiness (`await db.waitReady`) and closing cleanly (`await db.close()`)

<!-- TODO(pglite): Add initialization options (debug, relaxedDurability, initialMemory, loadDataDir) and lifecycle caveats -->

## Storage & Virtual Filesystems

| Environment | Storage Option | `dataDir` / FS | Notes |
| --- | --- | --- | --- |
| Any | Ephemeral in-memory | `memory://` (default) | Fast, discarded on close/reload |
| Node / Bun / Deno | Native filesystem | `./path/to/pgdata` | Persists across restarts via NodeFS |
| Browser | IndexedDB | `idb://my-pgdata` | Works on main thread and workers |
| Browser (Worker) | OPFS Access Handle Pool | `opfs-ahp://my-pgdata` (or `OpfsAhpFS` from `@electric-sql/pglite/opfs-ahp`) | Higher performance; requires Web Worker |

<!-- TODO(pglite): Add OPFS-AHP worker setup, relaxedDurability guidance, and multi-tab locking/PGliteWorker details -->

## Bundler Configuration

- Vite, Next.js, Webpack, and WASM asset handling

<!-- TODO(pglite): Add common bundler pitfalls (e.g., Vite optimizeDeps.exclude for @electric-sql/pglite) -->
