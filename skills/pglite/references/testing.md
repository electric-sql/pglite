# Testing with PGlite

Official docs: [Getting Started](https://pglite.dev/docs/) · [PGlite API](https://pglite.dev/docs/api) · [Pre-populated FS](https://pglite.dev/docs/prepopulatedfs)

## Fresh In-Memory Database Per Test

- Instantiate `new PGlite()` (default `memory://`) inside test setup hooks for fast, isolated Postgres without Docker or port conflicts.
- Always call `await db.close()` in teardown (`afterEach` / `afterAll`) to free WASM memory.

```ts
// Vitest (Jest is identical apart from the import)
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'

let db: PGlite

beforeEach(async () => {
  db = await PGlite.create()
  await db.exec(`CREATE TABLE users (id serial PRIMARY KEY, name text NOT NULL);`)
})

afterEach(async () => {
  await db.close()
})

it('inserts a user', async () => {
  await db.query('INSERT INTO users (name) VALUES ($1)', ['Ada'])
  const res = await db.query<{ name: string }>('SELECT name FROM users')
  expect(res.rows).toEqual([{ name: 'Ada' }])
})
```

- **Inject the database into the code under test** (pass the `PGlite` instance, or an ORM wrapped around it, as a parameter or via a factory) instead of importing a module-level production client.
- **Pick the isolation level by cost:** a fresh instance per test is the most isolated but pays the startup cost each time; one instance per file (`beforeAll` / `afterAll`) plus a reset between tests is faster. Reset with `TRUNCATE ... RESTART IDENTITY CASCADE`, or by dropping and recreating the schema.
- **Memory:** every open instance holds its own WASM heap (tens of MB and up). Close each instance in teardown, do not keep instances in module scope across files, and lower test-runner parallelism if CI workers run out of memory.
- **Jest:** run database tests in the `node` test environment, not `jsdom`; split UI tests that need a DOM into separate files.
- **Timeouts:** the first instance in a process compiles the WASM module, so allow a few seconds in `beforeAll` / the first `beforeEach` on slow CI runners.
- Tests on PGlite run one query at a time on one connection; they cannot reproduce lock contention, deadlocks, or pool exhaustion.

## Schema Templating and Cloning

- Use `db.clone()` or `db.dumpDataDir()` + `PGlite.create({ loadDataDir })` to run migrations once and clone the migrated database state per test.
- **`db.clone()` is the default choice.** Its common use case is a template instance that is cloned many times, for example unit tests that all start from the same schema and initial data: set the template up once (migrations plus seed rows), then give each test its own clone.
- **`clone()` is faster than `dumpDataDir()` + `loadDataDir`**, since it copies the data directory straight into the new instance instead of packing and unpacking a tarball. Use the dump/load route only when the snapshot has to leave the process (shared across test files or workers, or cached on disk).

```ts
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { PGlite, type PGliteInterface } from '@electric-sql/pglite'

let template: PGlite
let db: PGliteInterface

beforeAll(async () => {
  template = await PGlite.create()
  await runMigrations(template) // once per file
  await seedInitialData(template) // rows every test starts from
})

beforeEach(async () => {
  db = await template.clone() // independent in-memory copy
})

afterEach(() => db.close())
afterAll(() => template.close())
```

To share one migrated snapshot across test files or workers, dump it once and load it everywhere:

```ts
// global setup (runs once, in its own process): build the snapshot and write it to disk
import { writeFile } from 'node:fs/promises'

const template = await PGlite.create()
await runMigrations(template)
const snapshot = await template.dumpDataDir('none') // File / Blob tarball
await writeFile('.tmp/pgdata.tar', Buffer.from(await snapshot.arrayBuffer()))
await template.close()
```

```ts
// test file: read it once, start every test from it
import { readFile } from 'node:fs/promises'

const snapshot = new Blob([await readFile('.tmp/pgdata.tar')])

beforeEach(async () => {
  db = await PGlite.create({ loadDataDir: snapshot })
})
```

- **Why it is faster:** a clone or `loadDataDir` start skips `initdb` and the migration run, which dominate per-test setup. PGlite's own benchmark of starting from a ready data directory versus running `initdb` measured about 263 ms versus 886 ms (3.4x) on an Apple M1; measure in the target project before quoting numbers.
- **No migrations, just faster startup:** `@electric-sql/pglite-prepopulatedfs` ships a ready-made empty data directory (`loadDataDir: await dataDir()`); see [Tooling](tooling.md#pre-populated-fs).
- **Caveats:**
  - Snapshots are tied to the PGlite version that produced them; rebuild them at test start rather than committing them to the repository.
  - Pass the same `extensions` when loading a snapshot as when it was created.
  - `clone()` and `dumpDataDir()` run a `CHECKPOINT` first; passing `false` (`clone(false)`, `dumpDataDir('none', false)`) is faster but `SERIAL` columns in the copy can skip up to 32 values, which breaks tests asserting exact ids.
  - Pass `'none'` as the compression argument for local test snapshots; gzip only pays off when the tarball is shipped over the network.
  - Do not use the template instance in tests; treat it as read-only so every clone starts from the same state.

## CI Patterns

- PGlite tests run in standard Node/Bun CI runners with no Postgres service container required.
- For end-to-end tests against production-like multi-connection Postgres or preview environments, pair local PGlite tests with [cloud branching](moving-to-cloud-postgres.md#6-cloud-branching-for-prs-and-previews).
