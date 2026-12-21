# @electric-sql/pglite-sync

## 0.7.5

### Patch Changes

- Updated dependencies [ba29932]
  - @electric-sql/pglite@0.6.4

## 0.7.4

### Patch Changes

- 2cd700c: Always quote string values when the initial sync uses `initialInsertMethod: 'csv'`, so that text such as `\N` or a carriage return is stored unchanged.

## 0.7.3

### Patch Changes

- Updated dependencies [435541a]
- Updated dependencies [1109eab]
  - @electric-sql/pglite@0.6.3

## 0.7.2

### Patch Changes

- Updated dependencies [0037c61]
- Updated dependencies [9f8a559]
- Updated dependencies [3004a3b]
- Updated dependencies [96b2f1f]
- Updated dependencies [fb28301]
  - @electric-sql/pglite@0.6.2

## 0.7.1

### Patch Changes

- Updated dependencies [7ab610e]
- Updated dependencies [c3d7f20]
- Updated dependencies [76cc0e7]
- Updated dependencies [077a178]
- Updated dependencies [3d71d1f]
  - @electric-sql/pglite@0.6.1

## 0.7.0

### Minor Changes

- Updated dependencies [c8695fb]
  - @electric-sql/pglite@0.6.0

## 0.6.18

### Patch Changes

- 0239150: upgrade to PostgreSQL 18.7
- Updated dependencies [0239150]
  - @electric-sql/pglite@0.5.17

## 0.6.17

### Patch Changes

- Updated dependencies [4f9737a]
- Updated dependencies [26a6e21]
- Updated dependencies [10378a7]
- Updated dependencies [1cb5ca1]
  - @electric-sql/pglite@0.5.16

## 0.6.16

### Patch Changes

- Updated dependencies [649dc0e]
- Updated dependencies [fe8bdc2]
- Updated dependencies [7c62782]
- Updated dependencies [84ce5ae]
  - @electric-sql/pglite@0.5.15

## 0.6.15

### Patch Changes

- Updated dependencies [1cf7e86]
- Updated dependencies [48dd3fb]
- Updated dependencies [268929b]
  - @electric-sql/pglite@0.5.14

## 0.6.14

### Patch Changes

- Updated dependencies [c7dc39e]
- Updated dependencies [8364675]
- Updated dependencies [a4cfd4d]
- Updated dependencies [2db5d2d]
  - @electric-sql/pglite@0.5.13

## 0.6.13

### Patch Changes

- Updated dependencies [0641b37]
- Updated dependencies [e752dbe]
- Updated dependencies [c31130c]
- Updated dependencies [0641b37]
  - @electric-sql/pglite@0.5.12

## 0.6.12

### Patch Changes

- Updated dependencies [5573bb0]
- Updated dependencies [2372f39]
- Updated dependencies [4321a41]
  - @electric-sql/pglite@0.5.11

## 0.6.11

### Patch Changes

- Updated dependencies [367ee2f]
- Updated dependencies [cb06c21]
- Updated dependencies [78012ca]
  - @electric-sql/pglite@0.5.10

## 0.6.10

### Patch Changes

- Updated dependencies [389b731]
- Updated dependencies [389b731]
  - @electric-sql/pglite@0.5.9

## 0.6.9

### Patch Changes

- Updated dependencies [c771db3]
  - @electric-sql/pglite@0.5.8

## 0.6.8

### Patch Changes

- Updated dependencies [2f9cf75]
  - @electric-sql/pglite@0.5.7

## 0.6.7

### Patch Changes

- Updated dependencies [69b7d87]
- Updated dependencies [6c14380]
  - @electric-sql/pglite@0.5.6

## 0.6.6

### Patch Changes

- Updated dependencies [a290741]
- Updated dependencies [6b6f28d]
- Updated dependencies [354f4ae]
- Updated dependencies [219af1e]
- Updated dependencies [20839a7]
- Updated dependencies [7e784a4]
  - @electric-sql/pglite@0.5.5

## 0.6.5

### Patch Changes

- Updated dependencies [7e0d6d1]
  - @electric-sql/pglite@0.5.4

## 0.6.4

### Patch Changes

- af37b02: Fix move-in messages from tagged_subqueries not being synced

  This fixes two issues with move-in messages from Electric's `tagged_subqueries` feature:

  1. **LSN filtering bypass**: Move-in messages don't include an LSN header because they originate from direct database queries rather than the PostgreSQL replication stream. Previously, these messages were being filtered out as "already seen" because the missing LSN defaulted to 0. This fix checks for the `is_move_in` header and bypasses LSN filtering for these messages.
  2. **Duplicate key handling**: Move-in data can overlap with data from the initial sync (e.g., when a row "moves in" to match a subquery that it already matched during initial sync). This fix uses `ON CONFLICT DO UPDATE` for move-in inserts to handle these duplicates gracefully, updating the row with the latest data instead of erroring.

## 0.6.3

### Patch Changes

- Updated dependencies [2ccbb4c]
  - @electric-sql/pglite@0.5.3

## 0.6.2

### Patch Changes

- Updated dependencies [21fc995]
- Updated dependencies [0720cb6]
- Updated dependencies [e09535f]
- Updated dependencies [a4e163a]
  - @electric-sql/pglite@0.5.2

## 0.6.1

### Patch Changes

- Updated dependencies [930e2d0]
  - @electric-sql/pglite@0.5.1

## 0.6.0

### Minor Changes

- Updated dependencies [93d50aa]
- Updated dependencies [93d50aa]
  - @electric-sql/pglite@0.5.0

## 0.5.6

### Patch Changes

- Updated dependencies [2aa4d1a]
- Updated dependencies [2095d4e]
- Updated dependencies [e937669]
- Updated dependencies [54ed6dc]
- Updated dependencies [817d073]
  - @electric-sql/pglite@0.4.6

## 0.5.5

### Patch Changes

- Updated dependencies [c6bddde]
  - @electric-sql/pglite@0.4.5

## 0.5.4

### Patch Changes

- Updated dependencies [b88c5c3]
  - @electric-sql/pglite@0.4.4

## 0.5.3

### Patch Changes

- Updated dependencies [2ae666f]
- Updated dependencies [fb95e66]
- Updated dependencies [65fc101]
  - @electric-sql/pglite@0.4.3

## 0.5.2

### Patch Changes

- Updated dependencies [41632c4]
  - @electric-sql/pglite@0.4.2

## 0.5.1

### Patch Changes

- Updated dependencies [37fb39e]
  - @electric-sql/pglite@0.4.1

## 0.5.0

### Minor Changes

- Updated dependencies [d848955]
  - @electric-sql/pglite@0.4.0

## 0.4.2

### Patch Changes

- Updated dependencies [3dfa40f]
  - @electric-sql/pglite@0.3.16

## 0.4.1

### Patch Changes

- Updated dependencies [45bff97]
- Updated dependencies [5ec474f]
  - @electric-sql/pglite@0.3.15

## 0.4.0

### Minor Changes

- 408500c: Allow passing in onError to 'syncShapesToTables'

### Patch Changes

- Updated dependencies [8785034]
- Updated dependencies [90cfee8]
  - @electric-sql/pglite@0.3.14

## 0.3.17

### Patch Changes

- Updated dependencies [ad3d0d8]
  - @electric-sql/pglite@0.3.13

## 0.3.16

### Patch Changes

- Updated dependencies [ce0e74e]
  - @electric-sql/pglite@0.3.12

## 0.3.15

### Patch Changes

- Updated dependencies [9a104b9]
  - @electric-sql/pglite@0.3.11

## 0.3.14

### Patch Changes

- Updated dependencies [ad765ed]
  - @electric-sql/pglite@0.3.10

## 0.3.13

### Patch Changes

- Updated dependencies [e40ccad]
  - @electric-sql/pglite@0.3.9

## 0.3.12

### Patch Changes

- da3cdf3: bump the version of the electric client used by the sync plugin

## 0.3.11

### Patch Changes

- Updated dependencies [f12a582]
- Updated dependencies [bd263aa]
  - @electric-sql/pglite@0.3.8

## 0.3.10

### Patch Changes

- Updated dependencies [0936962]
  - @electric-sql/pglite@0.3.7

## 0.3.9

### Patch Changes

- Updated dependencies [6898469]
- Updated dependencies [469be18]
- Updated dependencies [64e33c7]
  - @electric-sql/pglite@0.3.6

## 0.3.8

### Patch Changes

- Updated dependencies [6653899]
- Updated dependencies [5f007fc]
  - @electric-sql/pglite@0.3.5

## 0.3.7

### Patch Changes

- 38a55d0: fix cjs/esm misconfigurations
- Updated dependencies [1fcaa3e]
- Updated dependencies [38a55d0]
- Updated dependencies [aac7003]
- Updated dependencies [8ca254d]
  - @electric-sql/pglite@0.3.4

## 0.3.6

### Patch Changes

- Updated dependencies [ea2c7c7]
  - @electric-sql/pglite@0.3.3

## 0.3.5

### Patch Changes

- 0655bff: batch inserts by by a max query size of 50mb

## 0.3.4

### Patch Changes

- Updated dependencies [e2c654b]
  - @electric-sql/pglite@0.3.2

## 0.3.3

### Patch Changes

- ad27e7c: Improve insert management for pglite-sync
- Updated dependencies [713364e]
  - @electric-sql/pglite@0.3.1

## 0.3.2

### Patch Changes

- 317fd36: Specify a peer dependency range on @electric-sql/pglite
- Updated dependencies [97e52f7]
- Updated dependencies [4356024]
- Updated dependencies [0033bc7]
  - @electric-sql/pglite@0.3.0

## 0.3.1

### Patch Changes

- 3ee6846: New `initialInsertMethod` option that can specify `insert`, `csv` or `json` as the method used to handle the initial sync. The supersedes the `useCopy` option which is now deprecated and will be removed in a future version.

## 0.3.0

### Minor Changes

- f50b5f8: Support for multi shape transactional sync via a new `syncShapesToTables` api. This ensures that all changes from Postgres that were part of the same transaction are applied together as a single transaction to the local PGlite database.

  Note: The `commitGranularity` and `commitThrottle` options have been removed due to incompatibility with the new transactional sync mechanism.

## 0.2.20

### Patch Changes

- c489ec0: Correctly persist the offset during initial sync

## 0.2.19

### Patch Changes

- 67bf759: shapeKey in syncShapeToTable is now mandatory but nullable; passing null will not persist the shape
- b3640ee: Update the sync plugin to work with the latest Electric sync server
- Updated dependencies [6bdd74e]
- Updated dependencies [f94d591]
  - @electric-sql/pglite@0.2.17

## 0.2.18

### Patch Changes

- Updated dependencies [c36fd09]
- Updated dependencies [e037883]
- Updated dependencies [d6b981b]
- Updated dependencies [17e7664]
- Updated dependencies [118ba3e]
- Updated dependencies [d93c1bb]
- Updated dependencies [ddd4a68]
- Updated dependencies [f3f1103]
- Updated dependencies [67fb2aa]
  - @electric-sql/pglite@0.2.16

## 0.2.17

### Patch Changes

- 46c102c: Add options for the `commitGranularity` parameter in the `syncShapeToTable` function, enabling the user to choose how often the sync should commit.
- c3d98d5: Export return type of `syncShapeToTable`
- 515a155: Bump the version of the Electric sync client
- Updated dependencies [fa13714]
  - @electric-sql/pglite@0.2.15

## 0.2.16

### Patch Changes

- d1dd12b: Bump the supported version of the ElectricSQL sync server to the latest version
- Updated dependencies [6547374]
- Updated dependencies [6547374]
- Updated dependencies [df5c290]
- Updated dependencies [1784d04]
- Updated dependencies [ae36974]
- Updated dependencies [75f9f6d]
- Updated dependencies [ce212cf]
  - @electric-sql/pglite@0.2.14

## 0.2.14

### Patch Changes

- f4f8a42: Filter out update messages that don't modify any columns
- 3d8efbb: Bump dependencies to address Dependabot alerts
- 1685b91: Set an `electric.syncing` config flag in Postgres during a sync transaction to enable user defined triggers to chose how to run during a sync.
- 61f638e: Change to do a `DELETE FROM` rather than a `TRUNCATE` on `must-refetch` so that custom merge logic can be applied with triggers.
- 61f638e: Add a `useCopy` option to `syncShapeToTable`, when `true` performs a `COPY TO` for the initial sync.
- Updated dependencies [5e39036]
- Updated dependencies [3d8efbb]
- Updated dependencies [1844b10]
- Updated dependencies [79e6082]
- Updated dependencies [16d2296]
- Updated dependencies [cf50f47]
- Updated dependencies [bd1b3b9]
- Updated dependencies [5e39036]
- Updated dependencies [16d2296]
- Updated dependencies [e9bd9a7]
- Updated dependencies [c442c88]
  - @electric-sql/pglite@0.2.13

## 0.2.13

### Patch Changes

- Updated dependencies [1495625]
- Updated dependencies [d3905cf]
- Updated dependencies [1f036dc]
- Updated dependencies [52ddcb0]
  - @electric-sql/pglite@0.2.12

## 0.2.12

### Patch Changes

- Updated dependencies [2aed553]
  - @electric-sql/pglite@0.2.11

## 0.2.11

### Patch Changes

- Updated dependencies [3113d56]
- Updated dependencies [23cd31a]
  - @electric-sql/pglite@0.2.10

## 0.2.10

### Patch Changes

- Updated dependencies [20008c2]
- Updated dependencies [a5712a8]
  - @electric-sql/pglite@0.2.9

## 0.2.9

### Patch Changes

- 95b41a1: Clear uncommitted aggregated messages upon receiving `must-refetch` message

## 0.2.8

### Patch Changes

- 821a7c5: Commit `ShapeStream` message batches transactionally.
  Implement `shapeKey` option to `syncShapeToTable` to persist stream.
  Implement `metadataSchema` option to `electricSync` configuration to specify where stream metadata is peristed.
  Implement in-memory lock to disallow multiple shapes on single table.
  Fix `must-refetch` handling by truncating underlying table on refetch.
  [BREAKING] Move `ShapeStreamOptions` as separate property of `SyncShapeToTableOptions` rather than extension
- 6e116c6: Implement naive resumability which truncates the synced table on restart.
- Updated dependencies [53ec60e]
- Updated dependencies [880b60d]
- Updated dependencies [058ed7c]
- Updated dependencies [2831c34]
- Updated dependencies [880b60d]
- Updated dependencies [880b60d]
- Updated dependencies [4aeb677]
- Updated dependencies [19b3529]
  - @electric-sql/pglite@0.2.8

## 0.2.7

### Patch Changes

- Updated dependencies [5e65236]
- Updated dependencies [5e65236]
  - @electric-sql/pglite@0.2.7

## 0.2.6

### Patch Changes

- Updated dependencies [09b356c]
- Updated dependencies [4238595]
- Updated dependencies [ef57e10]
  - @electric-sql/pglite@0.2.6

## 0.2.5

### Patch Changes

- dd271b3: Fix #232 by making the options passed to the sync plugin optional
- 79b5a7b: Fix the pglite-sync package dependencies
- Updated dependencies [fcb101c]
- Updated dependencies [3ee5e60]
- Updated dependencies [0dc34af]
  - @electric-sql/pglite@0.2.5

## 0.2.4

### Patch Changes

- 76d1908: Fix typo in `unsubscribe` API (was previously `unsuscribe`).
- e9a2677: Change `action` header to `operation` to match the Electric API.
- Updated dependencies [113aa56]
  - @electric-sql/pglite@0.2.4

## 0.2.3

### Patch Changes

- Updated dependencies [d8ef285]
  - @electric-sql/pglite@0.2.3

## 0.2.2

### Patch Changes

- b7917db: Fix pglite-sync package which incorrectly pointed to ./build not ./dist
- Updated dependencies [be41880]
  - @electric-sql/pglite@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [2cc39ff]
  - @electric-sql/pglite@0.2.1
