---
'@electric-sql/pglite-react': patch
---

Compare array and plain object parameters of `useLiveQuery` and `useLiveIncrementalQuery` by value when they hold only primitive values. An array written inline, such as `useLiveQuery('... WHERE id = ANY($1)', [[1, 2]])`, no longer re-renders the component endlessly.
