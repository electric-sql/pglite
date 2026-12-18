# Tooling (`pglite-socket`, `pgDump`, Pre-populated FS)

Official docs: [PGlite Socket](https://pglite.dev/docs/pglite-socket) · [pglite-tools](https://pglite.dev/docs/pglite-tools) · [Pre-populated FS](https://pglite.dev/docs/prepopulatedfs) · [REPL Component](https://pglite.dev/docs/repl)

## `pglite-socket` (Postgres Wire Protocol)

- `@electric-sql/pglite-socket` exposes a PGlite instance over a TCP or Unix socket so standard Postgres clients (`psql`, GUI tools, ORMs) can connect.
- Connections are multiplexed onto PGlite's single underlying connection.

```ts
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

const db = await PGlite.create('./pgdata')
const server = new PGLiteSocketServer({
  db,
  port: 5432,
  host: '127.0.0.1',
  maxConnections: 10,
})
await server.start()

process.on('SIGINT', async () => {
  await server.stop()
  await db.close()
  process.exit(0)
})
```

- Server options: `db`, `port` (default `5432`), `host` (default `127.0.0.1`), `path` (Unix socket, takes precedence over host and port), `maxConnections` (default `1`), `inspect` (log wire traffic). Note the class name casing: `PGLiteSocketServer`.
- Stop the server before closing the database, and never open the same `dataDir` from a second PGlite instance while the server is running.

CLI (`pglite-server`), for giving any Postgres client or dev server a local database without writing code:

```bash
# in-memory database on 127.0.0.1:5432
npx pglite-server

# persistent database, custom port, extensions, several clients
npx pglite-server --db=./pgdata --port=5433 --max-connections=10 --extensions=vector,pgcrypto

# start the app with DATABASE_URL pointing at the server
npx pglite-server --db=./pgdata --run "npm run dev" --include-database-url

# one-off job (migrations, codegen) against a fresh database, exiting with the job's exit code
npx pglite-server --port=0 --include-database-url --exit-after-run --run "npm run migrate"
```

| Flag | Meaning |
| --- | --- |
| `-d, --db=PATH` | Data directory (default `memory://`) |
| `-p, --port=PORT` / `-h, --host=HOST` | TCP listen address (default `127.0.0.1:5432`) |
| `-u, --path=UNIX` | Unix socket path, e.g. `/tmp/.s.PGSQL.5432`; takes precedence over host and port |
| `-m, --max-connections=N` | Concurrent client connections (default `1`) |
| `-e, --extensions=LIST` | Comma-separated extensions: contrib / built-in names (`vector`, `pgcrypto`) or `@org/package/path:exportName` |
| `-r, --run=COMMAND` | Run a command once the server is up |
| `--include-database-url` | Set `DATABASE_URL` for the `--run` command |
| `--exit-after-run` | Shut down when the `--run` command exits, with its exit code |
| `--shutdown-timeout=MS` | Grace period for the subprocess on shutdown (default `5000`) |
| `-v, --debug=LEVEL` | Postgres debug level `0`-`5` |

- **Connection string:** `postgresql://postgres:postgres@127.0.0.1:5432/postgres`. With `--path`, it is `postgresql://postgres:postgres@/postgres?host=/tmp`.
- **SSL is not supported.** Use `PGSSLMODE=disable psql -h 127.0.0.1 -p 5432 -d postgres`, or `sslmode=disable` / `ssl: false` in clients that try TLS first.
- **Raise `--max-connections` for pooled clients.** The default of `1` rejects a second connection, which breaks ORMs and migration tools that open a pool or a second session; alternatively set the client's pool size to `1`.
- **Multiplexing is not real concurrency.** All clients share one Postgres session: session state (`SET`, temp tables, advisory locks) is not isolated per client the way it is on a real server, and a transaction held open by one client blocks the others. Fine for local development and tools; not a production server.
- Binding to `0.0.0.0` exposes an unauthenticated database to the network; keep the default `127.0.0.1` unless the user asks otherwise.

## `pgDump` (`@electric-sql/pglite-tools`)

- WASM build of `pg_dump` exported from `@electric-sql/pglite-tools/pg_dump`.
- Useful for PGlite version-to-version upgrades ([Upgrade Path](https://pglite.dev/docs/upgrade)) and exporting data to cloud Postgres ([Moving to Cloud Postgres](moving-to-cloud-postgres.md)).
- Caveat: runs `DEALLOCATE ALL;` on the single connection after each dump.

```ts
import { PGlite } from '@electric-sql/pglite'
import { pgDump } from '@electric-sql/pglite-tools/pg_dump'

const pg = await PGlite.create('./pgdata')
const dump = await pgDump({ pg, args: ['--schema-only'], fileName: 'schema.sql' })
const sql = await dump.text() // `dump` is a File

// restore into another PGlite instance
const restored = await PGlite.create()
await restored.exec(sql)
```

- **Options:** `pg` (the instance to dump), `args` (extra `pg_dump` flags), `fileName` (name of the returned `File`, default `dump.sql`).
- **Always appended, do not override:** `--inserts` (so the output can be replayed with `pg.exec()`), `-j 1`, `-f /tmp/out.sql`, `-U postgres`. Only plain SQL output is supported; custom / directory / tar formats (`-Fc`, `-Fd`, `-Ft`) are not.
- **Useful `args`:** `--schema-only`, `--data-only`, `--table=<name>`, `--exclude-table=<name>`, `--schema=<name>`, `--no-owner`, `--no-privileges` (use the last two when restoring into a managed Postgres), `--clean --if-exists` (emit `DROP` statements first), `--quote-all-identifiers`.
- **Restore caveats:**
  - Restore into an empty database, or dump with `--clean --if-exists`; otherwise existing objects cause errors.
  - The dump resets `search_path` for the session. After `exec`-ing a dump into PGlite, set it back (`SET search_path TO public;` or the value from `SHOW search_path` on the source) before running unqualified queries.
  - Load the same extensions in the target instance before restoring, since the dump contains `CREATE EXTENSION` statements.
  - `--inserts` produces one `INSERT` per row; large databases produce large dumps that are slow to replay. For PGlite-to-PGlite copies on the **same** version, `dumpDataDir()` / `loadDataDir` is much faster.
  - Run the dump while nothing else is using the instance, and re-prepare any prepared statements afterwards (`DEALLOCATE ALL`).
- Restoring into cloud Postgres uses `psql -f dump.sql`; see [Moving to Cloud Postgres](moving-to-cloud-postgres.md#4-restore-the-dump).

## Pre-populated FS

- Ship a pre-initialized Postgres data directory to skip `initdb` on startup for faster cold starts.

Ready-made empty database (`@electric-sql/pglite-prepopulatedfs`):

```ts
import { PGlite } from '@electric-sql/pglite'
import { dataDir } from '@electric-sql/pglite-prepopulatedfs'

const pg = await PGlite.create({ loadDataDir: await dataDir() })
```

- Keep `@electric-sql/pglite-prepopulatedfs` on the version released with the installed `@electric-sql/pglite`; the archive only works with the PGlite build it was created from.
- Worth it when many instances are created (one per test, per request, per sandbox); for a single long-lived instance the extra download outweighs the saved `initdb`.

Build your own, with schema and seed data already applied:

```ts
// build step (Node): create, migrate, seed, dump
import { writeFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const pg = await PGlite.create()
await pg.exec(schemaAndSeedSql)
const tarball = await pg.dumpDataDir('gzip')
await writeFile('public/pgdata.tar.gz', Buffer.from(await tarball.arrayBuffer()))
await pg.close()
```

```ts
// app startup (browser or server): load it instead of running initdb + migrations
const blob = await fetch('/pgdata.tar.gz').then((r) => r.blob())
const pg = await PGlite.create({ loadDataDir: blob })
```

- `loadDataDir` only works on an empty `dataDir`; PGlite throws `Database already exists, cannot load from tarball` otherwise. With persistent storage (`idb://`, a filesystem path), pass it on the first start only and open the database normally afterwards; schema changes after that still need migrations.
- Rebuild the tarball in the same build that upgrades PGlite, and load it with the same `extensions` used to build it. Data-directory tarballs are not portable to other PGlite versions or to regular Postgres; use `pgDump` for that.
