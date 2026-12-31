# psql over WebSockets

Runs the real `psql`, compiled to WASM, in the browser and connects it to a remote Postgres over a
WebSocket.

Browsers can't open TCP connections, so something has to forward the bytes between a WebSocket and
Postgres. Any proxy that forwards binary messages as they are should do, such as
[websockify](https://github.com/novnc/websockify) or
[wsproxy](https://github.com/neondatabase/wsproxy). Some hosted databases have an endpoint built in,
for example Neon at `wss://<host>/v2`.

## Try it

The old VitePress docs had a browser playground for this package at `/psql/` (`docs/psql`, from #1297). The
new pglite.dev site doesn't include it, and `/psql` redirects to the REPL. The playground's code is in the
repo's history before #1326.

`psql.js` and `psql.wasm` need to be in `./release`. They are built by `pnpm wasm:build` in the
root of the repository. If you already have a WASM build, `pnpm wasm:copy-psql` is enough.

## Use it

```ts
import { Psql } from '@electric-sql/psql-websockets'

const { psql, greeting } = await Psql.connect({
  webSocketUrl: 'ws://localhost:5433',
  connectionString: 'postgresql://user:password@localhost/mydb',
})
const { output, prompt } = await psql.run('\\d')
psql.close()
```

## Good to know

- Use `wss://` for anything that isn't local. `psql` itself doesn't encrypt the connection, so with
  `ws://` the data, and possibly the password, can be read on the way. For the same reason, it can't
  connect to a server that insists on Postgres' own SSL behind the proxy.
- The page holds the database password. Don't ship a page with a connection string in it.
- All connections of a session go to the same WebSocket URL, so `\c` can change the database or the
  user, but not the host.
- `COPY ... FROM STDIN` with typed in data doesn't work yet. Running queries can't be cancelled, and
  there is no shell, pager or editor (`\!`, `\e`).
- `psql` waits for the network and for input using emscripten's ASYNCIFY, see
  `postgres-pglite/src/bin/psql/Makefile`.
