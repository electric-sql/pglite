# Live Queries and Framework Hooks

Official docs: [Live Queries](https://pglite.dev/docs/live-queries) · [React Hooks](https://pglite.dev/docs/framework-hooks/react) · [Vue Hooks](https://pglite.dev/docs/framework-hooks/vue) · [Multi-tab Worker](https://pglite.dev/docs/multi-tab-worker)

## Enabling the Live Extension

- Import `live` from `@electric-sql/pglite/live` and register it via `PGlite.create({ extensions: { live } })`.

- Use `PGlite.create(...)` (not `new PGlite(...)`) so TypeScript knows about `db.live`.

| Method | Callback receives | Use when |
| --- | --- | --- |
| `live.query` | Full result set, re-run on every change | Small results and narrow rows; windowed (`offset` / `limit`) lists |
| `live.incrementalQuery` | Full result set, rebuilt from a diff computed inside Postgres | Large results or wide rows; needs a unique `key` column |
| `live.changes` | Array of `INSERT` / `UPDATE` / `DELETE` change objects | Applying changes to another store or doing in-place DOM updates; needs a unique `key` column |

```ts
import { PGlite } from '@electric-sql/pglite'
import { live } from '@electric-sql/pglite/live'

const db = await PGlite.create({ extensions: { live } })

// live.query(sql, params, callback)
const todos = await db.live.query<{ id: number; title: string }>(
  'SELECT id, title FROM todos WHERE done = $1 ORDER BY id',
  [false],
  (res) => render(res.rows),
)
render(todos.initialResults.rows)

// live.incrementalQuery(sql, params, key, callback)
const incremental = await db.live.incrementalQuery(
  'SELECT * FROM todos ORDER BY id',
  [],
  'id',
  (res) => render(res.rows),
)

// live.changes(sql, params, key, callback)
const changes = await db.live.changes('SELECT * FROM todos ORDER BY id', [], 'id', (batch) => {
  for (const change of batch) {
    // change.__op__: 'INSERT' | 'UPDATE' | 'DELETE' | 'RESET'
    // change.__changed_columns__, change.__after__ (key of the preceding row)
  }
})

// cleanup
await todos.unsubscribe()
await incremental.unsubscribe()
await changes.unsubscribe()
```

- **Always unsubscribe.** Every live query keeps triggers and temporary objects alive inside Postgres and re-runs on each change to its tables; leaked subscriptions slow down every write. All three methods also accept an options object with `signal: AbortSignal` as an alternative to calling `unsubscribe()`.
- **Windowed queries:** pass `{ query, params, offset, limit, callback }` to `live.query`; results then include `totalCount`, and `await ret.refresh({ offset, limit })` moves the window without resubscribing.
- **Add a deterministic `ORDER BY`** so result order is stable across refreshes.
- The `key` column for `incrementalQuery` / `changes` must be unique in the result set (normally the primary key).
- Live queries only see changes made through the same PGlite instance; they are a client-side feature and have no equivalent on a cloud Postgres connection.

## Framework Integrations

- **React:** `@electric-sql/pglite-react` (`PGliteProvider`, `usePGlite`, `useLiveQuery`, `useLiveIncrementalQuery`)
- **Vue:** `@electric-sql/pglite-vue` (`providePGlite`, `injectPGlite`, `useLiveQuery`, `useLiveIncrementalQuery`)

React:

```tsx
import { PGlite } from '@electric-sql/pglite'
import { live } from '@electric-sql/pglite/live'
import { PGliteProvider, useLiveQuery, usePGlite } from '@electric-sql/pglite-react'

const db = await PGlite.create('idb://my-pgdata', { extensions: { live } })

export function App() {
  return (
    <PGliteProvider db={db}>
      <Todos />
    </PGliteProvider>
  )
}

function Todos() {
  const db = usePGlite()
  const todos = useLiveQuery<{ id: number; title: string }>(
    'SELECT id, title FROM todos WHERE done = $1 ORDER BY id',
    [false],
  )

  return (
    <>
      <button onClick={() => db.query('INSERT INTO todos (title) VALUES ($1)', ['New'])}>
        Add
      </button>
      <ul>{todos?.rows.map((todo) => <li key={todo.id}>{todo.title}</li>)}</ul>
    </>
  )
}
```

Vue:

```vue
<script setup lang="ts">
import { injectPGlite, useLiveQuery } from '@electric-sql/pglite-vue'

// an ancestor component called providePGlite(db)
const db = injectPGlite()
const { rows } = useLiveQuery<{ id: number; title: string }>(
  'SELECT id, title FROM todos WHERE done = $1 ORDER BY id',
  [false],
)
</script>

<template>
  <li v-for="todo in rows" :key="todo.id">{{ todo.title }}</li>
</template>
```

- **Results start out empty.** React's `useLiveQuery` returns `undefined` until the first result arrives (use `todos?.rows`); Vue's returns refs whose `rows` is `undefined` at first. Hooks subscribe on mount and unsubscribe on unmount, so no manual cleanup is needed.
- **Other hooks:** `useLiveIncrementalQuery(sql, params, key)` takes the extra `key` column; ``useLiveQuery.sql`...` `` accepts a tagged template. In Vue, the query, params, and key may be refs / watch sources and the query re-runs when they change.
- **Typed extension namespaces:** `makePGliteProvider<PGlite & PGliteInterfaceExtensions<{ live: typeof live }>>()` (React) and `makePGliteDependencyInjector<...>()` (Vue) return typed versions of the provider and `usePGlite` / `injectPGlite`.
- **SSR / hydration:** browser storage (`idb://`, `opfs-ahp://`) and Web Workers do not exist on the server. Create the instance only on the client (a `'use client'` component with a lazy or `useEffect`-driven init in Next.js; `<ClientOnly>` or `onMounted` in Nuxt), render a loading state until it is ready, and do not expect live query data in server-rendered HTML.
- **Create the instance once**, outside components or in a memoized module, so re-renders and React strict mode do not open the same `dataDir` twice.

## Multi-Tab Browser Apps

- Use `PGliteWorker` (`@electric-sql/pglite/worker`) to share one PGlite instance across multiple tabs without lock contention.

```ts
// pglite-worker.ts
import { PGlite } from '@electric-sql/pglite'
import { worker } from '@electric-sql/pglite/worker'
import { vector } from '@electric-sql/pglite-pgvector'

worker({
  async init(options) {
    return new PGlite({
      dataDir: options.dataDir,
      extensions: { vector }, // Postgres extensions are loaded in the worker
    })
  },
})
```

```ts
// main thread (every tab runs this)
import { PGliteWorker } from '@electric-sql/pglite/worker'
import { live } from '@electric-sql/pglite/live'

const db = await PGliteWorker.create(
  new Worker(new URL('./pglite-worker.ts', import.meta.url), { type: 'module' }),
  {
    dataDir: 'idb://my-pgdata',
    extensions: { live }, // client-side plugins such as live go here
  },
)
```

- **Leader election:** every tab starts a worker, but only the elected leader calls `init` and runs PGlite; the other tabs proxy their queries to it. When the leader tab closes, a new election runs and a new instance starts from the persisted `dataDir`, so use persistent storage (`idb://` or `opfs-ahp://`) rather than `memory://`.
- `db.isLeader` reports whether this tab hosts the database; `db.onLeaderChange(cb)` / `db.offLeaderChange(cb)` notify on re-election. Use these to run leader-only work (sync, background jobs) in exactly one tab.
- **Options:** the second argument takes the standard PGlite options plus `id` (tabs with the same `id` share one election; defaults to worker URL + `dataDir`) and `meta` (arbitrary data passed to `init`). `init` receives these options without `extensions`.
- **Where extensions go:** Postgres extensions (`vector`, contrib modules) belong in the worker's `new PGlite({ extensions })`; their namespaces are not exposed on the main thread. Plugin-only extensions such as `live` go in the `PGliteWorker` options. Live queries, the React / Vue hooks, and `LISTEN` / `NOTIFY` then work in every tab.
- **Bundling:** always construct the worker with `{ type: 'module' }`. In Vite set `worker: { format: 'es' }` and `optimizeDeps: { exclude: ['@electric-sql/pglite'] }` (or import the worker with `?worker`); see [Setup and Filesystems](setup-and-filesystems.md#bundler-configuration).
