# pglite-socket-multi

A network server for multi-session PGlite. Every client that connects gets a
Postgres backend process of its own, running in a Node.js worker, as with a
real Postgres server. Clients run at the same time.

It is the multi-session counterpart of `@electric-sql/pglite-socket`, which
multiplexes all clients over the single connection of a single-user PGlite.
Here the server does nothing with the protocol: it passes the client's bytes
to its backend and the backend's bytes to the client. Startup, authentication,
the choice of user and database, transactions, COPY, notifications and
cancellation are handled by Postgres itself.

## Usage

```ts
import { WorkerPostmaster } from '@electric-sql/pglite/multiproc'
import { PGLiteSocketMultiServer } from '@electric-sql/pglite-socket-multi'

// the database lives in a directory on disk
const postmaster = await WorkerPostmaster.create('./pgdata')

const server = new PGLiteSocketMultiServer({ postmaster, port: 5432 })
await server.start()

// ... psql "postgresql://postgres@127.0.0.1:5432/postgres"

await server.stop()
await postmaster.close()
```

### Options

- `postmaster`: the `WorkerPostmaster` clients connect to
- `port` (default 5432), `host` (default 127.0.0.1); port 0 picks a free port,
  see `getServerConn()`
- `path`: a Unix socket path, instead of host and port
- `maxConnections` (default 6): connections beyond this number are refused
- `inspect`, `debug`: print the traffic / log what the server does

### Events

`listening`, `connection` (with `backendPid`), `error`, `close`

## Command line

```
pglite-server-multi --db ./pgdata --port 5432
```

Run `pglite-server-multi --help` for the options.

## Limits

- Node.js only, and the database must be a directory on disk.
- The number of connections is bounded by the number of Postgres processes a
  multi-session PGlite can hold (see `maxConnections`).
- A query that neither waits nor does I/O cannot be cancelled.
- No TLS: clients must connect with `sslmode=disable` or `prefer`.
