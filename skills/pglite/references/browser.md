# PGlite in the browser

## Storage

- `idb://name` (IndexedDB) works in every modern browser. It stores whole files, so each write flushes a file. `relaxedDurability: true` returns results before the flush finishes.
- `opfs-ahp://path` is faster, but only inside a Web Worker, and only in Chrome and Firefox. Safari's limit on sync access handles is too low for it.
- Call `db.close()` before the page unloads, or run `CHECKPOINT` after writes that matter. Otherwise the next open runs crash recovery and `SERIAL` ids can skip ahead.

## Several tabs: the multi-tab worker

Two tabs opening the same `dataDir` corrupt it. The worker elects one tab as the leader to run PGlite, and the other tabs send their queries to it.

```ts
// pglite-worker.ts
import { PGlite } from "@electric-sql/pglite";
import { worker } from "@electric-sql/pglite/worker";

worker({
  async init(options) {
    return PGlite.create({ dataDir: options.dataDir });
  },
});
```

```ts
// db.ts
import { PGliteWorker } from "@electric-sql/pglite/worker";

export const db = new PGliteWorker(
  new Worker(new URL("./pglite-worker.ts", import.meta.url), {
    type: "module",
  }),
  { dataDir: "idb://my-app" }
);
```

- `PGliteWorker` has the same query API as `PGlite`, plus `isLeader` and `onLeaderChange`.
- Postgres extensions load in the worker's `init`. Plugins such as `live` can be passed to `PGliteWorker` on the main thread too.
- With Vite, see `bundlers.md` for `worker.format`.

## Live queries

```ts
import { PGlite } from "@electric-sql/pglite";
import { live } from "@electric-sql/pglite/live";

const db = await PGlite.create({ extensions: { live } });

const { unsubscribe } = await db.live.query(
  "select * from todo order by id",
  [],
  (result) => render(result.rows)
);
```

- `live.query` re-runs the query when its tables change. Use it for small results.
- `live.incrementalQuery(query, params, key, callback)` sends only the changed rows, by a key column. Use it for large results.
- `live.changes` streams inserts, updates, and deletes.

## React and Vue

```tsx
import { PGliteProvider, useLiveQuery } from "@electric-sql/pglite-react";

<PGliteProvider db={db}>
  <Todos />
</PGliteProvider>;

const Todos = () => {
  const todos = useLiveQuery<{ id: number; task: string }>(
    "select * from todo",
    []
  );
  return todos?.rows.map((todo) => <p key={todo.id}>{todo.task}</p>);
};
```

- `usePGlite()` returns the instance.
- `useLiveIncrementalQuery(query, params, key)` is the incremental form.
- Vue has the same hooks in `@electric-sql/pglite-vue` (`providePGlite`, `injectPGlite`, `useLiveQuery`).
- The instance must be created with the `live` extension.

## Sync with a server

`@electric-sql/pglite-sync` (alpha) syncs Postgres tables from Electric into PGlite: `db.electric.syncShapeToTable(...)`. See https://pglite.dev/docs/sync.md.
