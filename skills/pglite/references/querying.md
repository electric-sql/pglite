# Querying and Transactions

Official docs: [PGlite API](https://pglite.dev/docs/api)

## `.query()` vs `.exec()`

- Use `.query(sql, params?, options?)` for single parameterized statements (`$1`, `$2`, ...).
- Use `.exec(sql, options?)` for multi-statement SQL scripts such as migrations and seed data (does not take parameters).

- Use ``db.sql`...` `` for the same thing as `.query()` with interpolated values turned into parameters. Never build SQL by string concatenation; for dynamic identifiers use `identifier` from `@electric-sql/pglite/template`.

```ts
type User = { id: number; name: string }

const res = await db.query<User>('SELECT id, name FROM users WHERE id = $1', [1])
res.rows[0]?.name // string
res.affectedRows // rows changed by INSERT / UPDATE / DELETE, not rows returned

const same = await db.sql<User>`SELECT id, name FROM users WHERE id = ${1}`

const [, inserted] = await db.exec(`
  CREATE TABLE IF NOT EXISTS users (id serial PRIMARY KEY, name text);
  INSERT INTO users (name) VALUES ('Ada');
`) // one result object per statement
```

- The row type passed to `.query<T>()` is a cast only; nothing is validated at run time.
- `.query()` returns one `Results<T>` (`rows`, `fields`, `affectedRows`, `command`, `rowCount`); `.exec()` returns an array with one entry per statement.
- **`rowMode: 'array'`** returns rows as positional arrays instead of objects; use it when column names collide (for example `SELECT a.id, b.id`).

```ts
const res = await db.query<[number, string]>('SELECT id, name FROM users', [], {
  rowMode: 'array',
})
```

- **Default type mapping to know about:** `int8` parses to `bigint` when it exceeds the safe integer range, `numeric` stays a `string`, `json` / `jsonb` parse to objects, `timestamp` / `timestamptz` / `date` parse to `Date`, `bytea` to `Uint8Array`, and arrays to JS arrays.
- **Custom parsers / serializers** are keyed by Postgres type OID (use the exported `types` constants). Set them per instance in `PGlite.create({ parsers, serializers })` or per call in the query options; per-call entries override the instance ones.

```ts
import { PGlite, types } from '@electric-sql/pglite'

const db = await PGlite.create({
  parsers: { [types.NUMERIC]: (value: string) => Number(value) },
  serializers: { [types.NUMERIC]: (value: number | bigint) => value.toString() },
})
```

- **Bulk import / export:** `COPY ... FROM '/dev/blob'` with a `blob` query option reads from a `Blob` / `File`; `COPY ... TO '/dev/blob'` returns the data on `res.blob`.

## Transactions

- Use `await db.transaction(async (tx) => { ... })` for atomic multi-statement operations and automatic rollback on thrown errors.

```ts
const total = await db.transaction(async (tx) => {
  await tx.query('UPDATE accounts SET balance = balance - $1 WHERE id = $2', [10, 1])
  await tx.query('UPDATE accounts SET balance = balance + $1 WHERE id = $2', [10, 2])
  const res = await tx.query<{ sum: string }>('SELECT sum(balance) FROM accounts')
  return res.rows[0].sum
})
```

- **Commit / rollback:** the transaction commits when the callback resolves and its return value is passed through. It rolls back when the callback throws or rejects (the error is rethrown), or when `await tx.rollback()` is called; after `tx.rollback()` the `tx` object is closed and further calls throw.
- **Use `tx`, not `db`, inside the callback.** Queries, `exec`, and transactions on `db` queue behind the open transaction, so `await db.query(...)` inside a transaction callback waits on itself and deadlocks.
- **Caught statement errors leave the transaction aborted.** If a failed `tx.query()` is caught and the callback continues, later statements fail and `.transaction()` rejects with `TransactionAbortedError` (code `25P02`). To recover from an expected failure, wrap it in a savepoint: `SAVEPOINT s` → statement → `ROLLBACK TO SAVEPOINT s` on error.
- **No concurrency, so no isolation anomalies.** PGlite has one connection and runs one query or transaction at a time; everything else waits in a queue. `SET TRANSACTION ISOLATION LEVEL ...` is accepted but there is never a concurrent transaction to isolate from. Do not rely on PGlite tests to prove locking, `SELECT ... FOR UPDATE`, or serialization-retry logic that must hold on a multi-connection Postgres.
- **Keep transactions short.** A long-running callback blocks every other query in the app, including live query refreshes.
- Do not send `BEGIN` / `COMMIT` as separate `db.query()` calls; other queued queries can interleave between them. Use `db.transaction()` or a single `db.exec('BEGIN; ...; COMMIT;')`.

## `LISTEN` / `NOTIFY`

- Subscribe to Postgres notification channels via `db.listen(channel, callback)` and `db.unlisten(...)`.

```ts
const unsubscribe = await db.listen('jobs', (payload) => {
  console.log('job event:', payload)
})

await db.query(`NOTIFY jobs, 'created:42'`)
// or with a parameterized payload:
await db.query('SELECT pg_notify($1, $2)', ['jobs', 'created:42'])

await unsubscribe() // or: await db.unlisten('jobs')
```

- `db.listen()` returns an async unsubscribe function. Call it in teardown (React effect cleanup, `afterEach`, shutdown handler); `db.unlisten(channel)` without a callback removes every listener on that channel.
- Notifications stay inside the one PGlite instance: they are not delivered to other PGlite instances, other processes, or a cloud Postgres. For cross-tab delivery in the browser, share the instance through `PGliteWorker`.
- Channel names are lower-cased unless double-quoted (`db.listen('"MyChannel"')`), matching Postgres identifier rules.
- `db.onNotification((channel, payload) => ...)` receives notifications for all channels but does not issue `LISTEN`; run `LISTEN channel` yourself and remove the handler with `db.offNotification(...)`.
- To react to table changes in a UI, prefer [live queries](live-queries.md) over hand-written triggers plus `NOTIFY`.

## `node-postgres` (`pg`) Compatibility

- `@electric-sql/pglite/node-postgres` exports `createPgConfig()` for passing a PGlite connection directly to `pg` (`Client`, `Pool`, `pg-cursor`).

```ts
import { Pool } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { createPgConfig } from '@electric-sql/pglite/node-postgres'

const pglite = await PGlite.create('./pgdata')
const pool = new Pool(createPgConfig(pglite))

const { rows } = await pool.query('SELECT $1::text AS greeting', ['hello'])

await pool.end()
await pglite.close() // an instance you pass in is yours to close
```

- `createPgConfig()` accepts an existing `PGlite` instance, a `dataDir` string (plus options), a `PGliteOptions` object, or nothing (new in-memory database). Each call without an instance creates a **separate** database, so build the config once and share it.
- Node.js only; in the browser use the PGlite API directly.
- The pool size is fixed at `1`. `pool.connect()` callers queue behind each other, so always release clients and never hold one while awaiting another from the same pool.
- Results come back through `pg`'s own type parsers (for example `int8` as a string), not PGlite's `parsers` options.
- Host, port, user, and password on the config are placeholders; there is no network socket, SSL, or query cancellation. When a tool needs a real connection string instead of a `pg` config object, use `pglite-socket` (see [Tooling](tooling.md)).
