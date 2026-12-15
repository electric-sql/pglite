# Live Queries and Framework Hooks

> **Note:** This reference provides the structure and official doc pointers for PGlite live queries. Expand each section with concrete patterns and caveats as needed.

Official docs: [Live Queries](https://pglite.dev/docs/live-queries) · [React Hooks](https://pglite.dev/docs/framework-hooks/react) · [Vue Hooks](https://pglite.dev/docs/framework-hooks/vue) · [Multi-tab Worker](https://pglite.dev/docs/multi-tab-worker)

## Enabling the Live Extension

- Import `live` from `@electric-sql/pglite/live` and register it via `PGlite.create({ extensions: { live } })`.

<!-- TODO(pglite): Add live.query, live.incrementalQuery, and live.changes examples with unsubscribe cleanup -->

## Framework Integrations

- **React:** `@electric-sql/pglite-react` (`PGliteProvider`, `usePGlite`, `useLiveQuery`, `useLiveIncrementalQuery`)
- **Vue:** `@electric-sql/pglite-vue` (`providePGlite`, `injectPGlite`, `useLiveQuery`, `useLiveIncrementalQuery`)

<!-- TODO(pglite): Add React and Vue component examples and SSR/hydration caveats -->

## Multi-Tab Browser Apps

- Use `PGliteWorker` (`@electric-sql/pglite/worker`) to share one PGlite instance across multiple tabs without lock contention.

<!-- TODO(pglite): Add PGliteWorker leader election and worker bundling notes -->
