# @electric-sql/pglite-socket

## 0.3.5

### Patch Changes

- Updated dependencies [ba29932]
- Updated dependencies [1e0ca02]
  - @electric-sql/pglite@0.6.4
  - @electric-sql/pglite-pgvector@0.2.0
  - @electric-sql/pglite-age@0.1.4
  - @electric-sql/pglite-pg_hashids@0.1.4
  - @electric-sql/pglite-pg_ivm@0.1.4
  - @electric-sql/pglite-pg_textsearch@0.1.4
  - @electric-sql/pglite-pg_uuidv7@0.1.4
  - @electric-sql/pglite-pgtap@0.1.4

## 0.3.4

### Patch Changes

- 10f1a35: Run the `pglite-server --run` command through a shell, so quoted arguments, `&&` and Windows `.cmd` shims such as `npm` work, and add `--exit-after-run` to shut the server down with the command's exit code when it finishes.

## 0.3.3

### Patch Changes

- 42cee29: Answer a `GSSENCRequest` with `N`, so a client that asks for GSSAPI encryption no longer hangs during startup
- Updated dependencies [435541a]
- Updated dependencies [1109eab]
  - @electric-sql/pglite@0.6.3
  - @electric-sql/pglite-age@0.1.3
  - @electric-sql/pglite-pg_hashids@0.1.3
  - @electric-sql/pglite-pg_ivm@0.1.3
  - @electric-sql/pglite-pg_textsearch@0.1.3
  - @electric-sql/pglite-pg_uuidv7@0.1.3
  - @electric-sql/pglite-pgtap@0.1.3
  - @electric-sql/pglite-pgvector@0.1.3

## 0.3.2

### Patch Changes

- Updated dependencies [0037c61]
- Updated dependencies [9f8a559]
- Updated dependencies [3004a3b]
- Updated dependencies [96b2f1f]
- Updated dependencies [fb28301]
  - @electric-sql/pglite@0.6.2
  - @electric-sql/pglite-age@0.1.2
  - @electric-sql/pglite-pg_hashids@0.1.2
  - @electric-sql/pglite-pg_ivm@0.1.2
  - @electric-sql/pglite-pg_textsearch@0.1.2
  - @electric-sql/pglite-pg_uuidv7@0.1.2
  - @electric-sql/pglite-pgtap@0.1.2
  - @electric-sql/pglite-pgvector@0.1.2

## 0.3.1

### Patch Changes

- a13d309: Pass the assigned TCP port in the child process's `DATABASE_URL` when `pglite-server` is started with `--port=0`.
- Updated dependencies [7ab610e]
- Updated dependencies [c3d7f20]
- Updated dependencies [76cc0e7]
- Updated dependencies [077a178]
- Updated dependencies [3d71d1f]
  - @electric-sql/pglite@0.6.1
  - @electric-sql/pglite-age@0.1.1
  - @electric-sql/pglite-pg_hashids@0.1.1
  - @electric-sql/pglite-pg_ivm@0.1.1
  - @electric-sql/pglite-pg_textsearch@0.1.1
  - @electric-sql/pglite-pg_uuidv7@0.1.1
  - @electric-sql/pglite-pgtap@0.1.1
  - @electric-sql/pglite-pgvector@0.1.1

## 0.3.0

### Minor Changes

- Updated dependencies [c8695fb]
  - @electric-sql/pglite@0.6.0
  - @electric-sql/pglite-age@0.1.0
  - @electric-sql/pglite-pg_hashids@0.1.0
  - @electric-sql/pglite-pg_ivm@0.1.0
  - @electric-sql/pglite-pg_textsearch@0.1.0
  - @electric-sql/pglite-pg_uuidv7@0.1.0
  - @electric-sql/pglite-pgtap@0.1.0
  - @electric-sql/pglite-pgvector@0.1.0

## 0.2.20

### Patch Changes

- 0239150: upgrade to PostgreSQL 18.7
- Updated dependencies [0239150]
  - @electric-sql/pglite@0.5.17
  - @electric-sql/pglite-age@0.0.18
  - @electric-sql/pglite-pg_hashids@0.0.18
  - @electric-sql/pglite-pg_ivm@0.0.18
  - @electric-sql/pglite-pg_textsearch@0.0.19
  - @electric-sql/pglite-pg_uuidv7@0.0.18
  - @electric-sql/pglite-pgtap@0.0.18
  - @electric-sql/pglite-pgvector@0.0.18

## 0.2.19

### Patch Changes

- Updated dependencies [4f9737a]
- Updated dependencies [26a6e21]
- Updated dependencies [10378a7]
- Updated dependencies [1cb5ca1]
  - @electric-sql/pglite@0.5.16
  - @electric-sql/pglite-age@0.0.17
  - @electric-sql/pglite-pg_hashids@0.0.17
  - @electric-sql/pglite-pg_ivm@0.0.17
  - @electric-sql/pglite-pg_textsearch@0.0.18
  - @electric-sql/pglite-pg_uuidv7@0.0.17
  - @electric-sql/pglite-pgtap@0.0.17
  - @electric-sql/pglite-pgvector@0.0.17

## 0.2.18

### Patch Changes

- Updated dependencies [649dc0e]
- Updated dependencies [fe8bdc2]
- Updated dependencies [7c62782]
- Updated dependencies [84ce5ae]
  - @electric-sql/pglite@0.5.15
  - @electric-sql/pglite-age@0.0.16
  - @electric-sql/pglite-pg_hashids@0.0.16
  - @electric-sql/pglite-pg_ivm@0.0.16
  - @electric-sql/pglite-pg_textsearch@0.0.17
  - @electric-sql/pglite-pg_uuidv7@0.0.16
  - @electric-sql/pglite-pgtap@0.0.16
  - @electric-sql/pglite-pgvector@0.0.16

## 0.2.17

### Patch Changes

- c6ee288: Stop a handler that `stop()` already detached from touching the database again. A client socket that closed in the same event-loop turn as `stop()` queued its own detach, which ran after `db.close()` and failed with an unhandled `TypeError: Cannot read properties of undefined (reading '_IsTransactionBlock')`.
- Updated dependencies [1cf7e86]
- Updated dependencies [48dd3fb]
- Updated dependencies [268929b]
  - @electric-sql/pglite@0.5.14
  - @electric-sql/pglite-age@0.0.15
  - @electric-sql/pglite-pg_hashids@0.0.15
  - @electric-sql/pglite-pg_ivm@0.0.15
  - @electric-sql/pglite-pg_textsearch@0.0.16
  - @electric-sql/pglite-pg_uuidv7@0.0.15
  - @electric-sql/pglite-pgtap@0.0.15
  - @electric-sql/pglite-pgvector@0.0.15

## 0.2.16

### Patch Changes

- Updated dependencies [c7dc39e]
- Updated dependencies [8364675]
- Updated dependencies [a4cfd4d]
- Updated dependencies [2db5d2d]
  - @electric-sql/pglite@0.5.13
  - @electric-sql/pglite-age@0.0.14
  - @electric-sql/pglite-pg_hashids@0.0.14
  - @electric-sql/pglite-pg_ivm@0.0.14
  - @electric-sql/pglite-pg_textsearch@0.0.15
  - @electric-sql/pglite-pg_uuidv7@0.0.14
  - @electric-sql/pglite-pgtap@0.0.14
  - @electric-sql/pglite-pgvector@0.0.14

## 0.2.15

### Patch Changes

- e0585be: Release a connection slot when its handler ends in an error (for example `ECONNRESET` or an idle timeout). Previously only a clean `close` removed the handler, so `maxConnections` filled up and new connections were refused until the server restarted.
- Updated dependencies [0641b37]
- Updated dependencies [e752dbe]
- Updated dependencies [c31130c]
- Updated dependencies [0641b37]
  - @electric-sql/pglite@0.5.12
  - @electric-sql/pglite-age@0.0.13
  - @electric-sql/pglite-pg_hashids@0.0.13
  - @electric-sql/pglite-pg_ivm@0.0.13
  - @electric-sql/pglite-pg_textsearch@0.0.14
  - @electric-sql/pglite-pg_uuidv7@0.0.13
  - @electric-sql/pglite-pgtap@0.0.13
  - @electric-sql/pglite-pgvector@0.0.13

## 0.2.14

### Patch Changes

- Updated dependencies [5573bb0]
- Updated dependencies [2372f39]
- Updated dependencies [4321a41]
  - @electric-sql/pglite@0.5.11
  - @electric-sql/pglite-age@0.0.12
  - @electric-sql/pglite-pg_hashids@0.0.12
  - @electric-sql/pglite-pg_ivm@0.0.12
  - @electric-sql/pglite-pg_textsearch@0.0.13
  - @electric-sql/pglite-pg_uuidv7@0.0.12
  - @electric-sql/pglite-pgtap@0.0.12
  - @electric-sql/pglite-pgvector@0.0.12

## 0.2.13

### Patch Changes

- Updated dependencies [367ee2f]
- Updated dependencies [cb06c21]
- Updated dependencies [78012ca]
  - @electric-sql/pglite@0.5.10
  - @electric-sql/pglite-age@0.0.11
  - @electric-sql/pglite-pg_hashids@0.0.11
  - @electric-sql/pglite-pg_ivm@0.0.11
  - @electric-sql/pglite-pg_textsearch@0.0.12
  - @electric-sql/pglite-pg_uuidv7@0.0.11
  - @electric-sql/pglite-pgtap@0.0.11
  - @electric-sql/pglite-pgvector@0.0.11

## 0.2.12

### Patch Changes

- Updated dependencies [389b731]
- Updated dependencies [389b731]
  - @electric-sql/pglite@0.5.9
  - @electric-sql/pglite-age@0.0.10
  - @electric-sql/pglite-pg_hashids@0.0.10
  - @electric-sql/pglite-pg_ivm@0.0.10
  - @electric-sql/pglite-pg_textsearch@0.0.11
  - @electric-sql/pglite-pg_uuidv7@0.0.10
  - @electric-sql/pglite-pgtap@0.0.10
  - @electric-sql/pglite-pgvector@0.0.10

## 0.2.11

### Patch Changes

- Updated dependencies [c771db3]
  - @electric-sql/pglite@0.5.8
  - @electric-sql/pglite-age@0.0.9
  - @electric-sql/pglite-pg_hashids@0.0.9
  - @electric-sql/pglite-pg_ivm@0.0.9
  - @electric-sql/pglite-pg_textsearch@0.0.10
  - @electric-sql/pglite-pg_uuidv7@0.0.9
  - @electric-sql/pglite-pgtap@0.0.9
  - @electric-sql/pglite-pgvector@0.0.9

## 0.2.10

### Patch Changes

- Updated dependencies [2f9cf75]
  - @electric-sql/pglite@0.5.7
  - @electric-sql/pglite-age@0.0.8
  - @electric-sql/pglite-pg_hashids@0.0.8
  - @electric-sql/pglite-pg_ivm@0.0.8
  - @electric-sql/pglite-pg_textsearch@0.0.9
  - @electric-sql/pglite-pg_uuidv7@0.0.8
  - @electric-sql/pglite-pgtap@0.0.8
  - @electric-sql/pglite-pgvector@0.0.8

## 0.2.9

### Patch Changes

- Updated dependencies [69b7d87]
- Updated dependencies [6c14380]
  - @electric-sql/pglite@0.5.6
  - @electric-sql/pglite-age@0.0.7
  - @electric-sql/pglite-pg_hashids@0.0.7
  - @electric-sql/pglite-pg_ivm@0.0.7
  - @electric-sql/pglite-pg_textsearch@0.0.8
  - @electric-sql/pglite-pg_uuidv7@0.0.7
  - @electric-sql/pglite-pgtap@0.0.7
  - @electric-sql/pglite-pgvector@0.0.7

## 0.2.8

### Patch Changes

- Updated dependencies [a290741]
- Updated dependencies [6b6f28d]
- Updated dependencies [354f4ae]
- Updated dependencies [219af1e]
- Updated dependencies [20839a7]
- Updated dependencies [7e784a4]
  - @electric-sql/pglite@0.5.5
  - @electric-sql/pglite-age@0.0.6
  - @electric-sql/pglite-pg_hashids@0.0.6
  - @electric-sql/pglite-pg_ivm@0.0.6
  - @electric-sql/pglite-pg_textsearch@0.0.7
  - @electric-sql/pglite-pg_uuidv7@0.0.6
  - @electric-sql/pglite-pgtap@0.0.6
  - @electric-sql/pglite-pgvector@0.0.6

## 0.2.7

### Patch Changes

- Updated dependencies [7e0d6d1]
  - @electric-sql/pglite@0.5.4
  - @electric-sql/pglite-age@0.0.5
  - @electric-sql/pglite-pg_hashids@0.0.5
  - @electric-sql/pglite-pg_ivm@0.0.5
  - @electric-sql/pglite-pg_textsearch@0.0.6
  - @electric-sql/pglite-pg_uuidv7@0.0.5
  - @electric-sql/pglite-pgtap@0.0.5
  - @electric-sql/pglite-pgvector@0.0.5

## 0.2.6

### Patch Changes

- 29f5617: Handle PostgreSQL CancelRequest wire protocol messages

  Added support for the CancelRequest message that some clients and connection proxies send during the connection startup phase. PGlite has no backend process to cancel, so the request is consumed and silently ignored (the protocol expects no response), which prevents it from being misinterpreted as a malformed startup/typed message. This complements the existing SSLRequest handling.

## 0.2.5

### Patch Changes

- Updated dependencies [14ba7bf]
  - @electric-sql/pglite-pg_textsearch@0.0.5

## 0.2.4

### Patch Changes

- Updated dependencies [2ccbb4c]
  - @electric-sql/pglite@0.5.3
  - @electric-sql/pglite-age@0.0.4
  - @electric-sql/pglite-pg_hashids@0.0.4
  - @electric-sql/pglite-pg_ivm@0.0.4
  - @electric-sql/pglite-pg_textsearch@0.0.4
  - @electric-sql/pglite-pg_uuidv7@0.0.4
  - @electric-sql/pglite-pgtap@0.0.4
  - @electric-sql/pglite-pgvector@0.0.4

## 0.2.3

### Patch Changes

- 7f6ee05: Handle the `SSLRequest` startup packet per the PostgreSQL wire protocol: when SSL is not available, respond with `N` so the client may continue with a cleartext `StartupMessage`. Improves interoperability with JDBC clients such as DBeaver that probe TLS first without requiring manual SSL mode tweaks. See https://www.postgresql.org/docs/current/protocol-message-formats.html .

## 0.2.2

### Patch Changes

- Updated dependencies [21fc995]
- Updated dependencies [0720cb6]
- Updated dependencies [e09535f]
- Updated dependencies [a4e163a]
  - @electric-sql/pglite@0.5.2
  - @electric-sql/pglite-age@0.0.3
  - @electric-sql/pglite-pg_hashids@0.0.3
  - @electric-sql/pglite-pg_ivm@0.0.3
  - @electric-sql/pglite-pg_textsearch@0.0.3
  - @electric-sql/pglite-pg_uuidv7@0.0.3
  - @electric-sql/pglite-pgtap@0.0.3
  - @electric-sql/pglite-pgvector@0.0.3

## 0.2.1

### Patch Changes

- Updated dependencies [930e2d0]
  - @electric-sql/pglite@0.5.1
  - @electric-sql/pglite-age@0.0.2
  - @electric-sql/pglite-pg_hashids@0.0.2
  - @electric-sql/pglite-pg_ivm@0.0.2
  - @electric-sql/pglite-pg_textsearch@0.0.2
  - @electric-sql/pglite-pg_uuidv7@0.0.2
  - @electric-sql/pglite-pgtap@0.0.2
  - @electric-sql/pglite-pgvector@0.0.2

## 0.2.0

### Minor Changes

- 93d50aa: Upgrade to Postgres 18.3; move other extensions to their own npm packages;
- Updated dependencies [93d50aa]
- Updated dependencies [93d50aa]
  - @electric-sql/pglite@0.5.0
  - @electric-sql/pglite-age@0.0.1
  - @electric-sql/pglite-pg_hashids@0.0.1
  - @electric-sql/pglite-pg_ivm@0.0.1
  - @electric-sql/pglite-pg_textsearch@0.0.1
  - @electric-sql/pglite-pg_uuidv7@0.0.1
  - @electric-sql/pglite-pgtap@0.0.1
  - @electric-sql/pglite-pgvector@0.0.1

## 0.1.6

### Patch Changes

- 791fbc7: Fix `PGLiteSocketServer` `maxConnections` JSDoc default — the constructor defaults to `1` (matching the CLI default and help text); only the JSDoc claimed `100`.
- Updated dependencies [2aa4d1a]
- Updated dependencies [2095d4e]
- Updated dependencies [e937669]
- Updated dependencies [54ed6dc]
- Updated dependencies [817d073]
  - @electric-sql/pglite@0.4.6

## 0.1.5

### Patch Changes

- Updated dependencies [c6bddde]
  - @electric-sql/pglite@0.4.5

## 0.1.4

### Patch Changes

- Updated dependencies [b88c5c3]
  - @electric-sql/pglite@0.4.4

## 0.1.3

### Patch Changes

- Updated dependencies [2ae666f]
- Updated dependencies [fb95e66]
- Updated dependencies [65fc101]
  - @electric-sql/pglite@0.4.3

## 0.1.2

### Patch Changes

- Updated dependencies [41632c4]
  - @electric-sql/pglite@0.4.2

## 0.1.1

### Patch Changes

- Updated dependencies [37fb39e]
  - @electric-sql/pglite@0.4.1

## 0.1.0

### Minor Changes

- Updated dependencies [d848955]
  - @electric-sql/pglite-postgis@0.0.1
  - @electric-sql/pglite@0.4.0

## 0.0.22

### Patch Changes

- Updated dependencies [3dfa40f]
  - @electric-sql/pglite@0.3.16

## 0.0.21

### Patch Changes

- 8a03647: Fix: Message buffering, connection handling, and concurrent connection support;

## 0.0.20

### Patch Changes

- 54a4873: allow extensions to be loaded via '-e/--extensions <list>' cmd line parameter'
- 45bff97: added pgcrypto extension
- Updated dependencies [45bff97]
- Updated dependencies [5ec474f]
  - @electric-sql/pglite@0.3.15

## 0.0.19

### Patch Changes

- Updated dependencies [8785034]
- Updated dependencies [90cfee8]
  - @electric-sql/pglite@0.3.14

## 0.0.18

### Patch Changes

- Updated dependencies [ad3d0d8]
  - @electric-sql/pglite@0.3.13

## 0.0.17

### Patch Changes

- Updated dependencies [ce0e74e]
  - @electric-sql/pglite@0.3.12

## 0.0.16

### Patch Changes

- Updated dependencies [9a104b9]
  - @electric-sql/pglite@0.3.11

## 0.0.15

### Patch Changes

- Updated dependencies [ad765ed]
  - @electric-sql/pglite@0.3.10

## 0.0.14

### Patch Changes

- e40ccad: Upgrade emsdk
- Updated dependencies [e40ccad]
  - @electric-sql/pglite@0.3.9

## 0.0.13

### Patch Changes

- bd263aa: fix oom; other fixes
- Updated dependencies [f12a582]
- Updated dependencies [bd263aa]
  - @electric-sql/pglite@0.3.8

## 0.0.12

### Patch Changes

- Updated dependencies [0936962]
  - @electric-sql/pglite@0.3.7

## 0.0.11

### Patch Changes

- Updated dependencies [6898469]
- Updated dependencies [469be18]
- Updated dependencies [64e33c7]
  - @electric-sql/pglite@0.3.6

## 0.0.10

### Patch Changes

- Updated dependencies [6653899]
- Updated dependencies [5f007fc]
  - @electric-sql/pglite@0.3.5

## 0.0.9

### Patch Changes

- 38a55d0: fix cjs/esm misconfigurations
- Updated dependencies [1fcaa3e]
- Updated dependencies [38a55d0]
- Updated dependencies [aac7003]
- Updated dependencies [8ca254d]
  - @electric-sql/pglite@0.3.4

## 0.0.8

### Patch Changes

- Updated dependencies [ea2c7c7]
  - @electric-sql/pglite@0.3.3

## 0.0.7

### Patch Changes

- 5a47f4d: better handling of closing the socket
- 6f8dd08: with the `npx pglite-server` command, add the ability to pass a command to run after the server is ready, along with passing a new DATABASE_URL environment variable to the command. This allows for a command like `npx pglite-server -r "npm run dev:inner" --include-database-url` to run a dev server that uses the pglite server as the database.

## 0.0.6

### Patch Changes

- Updated dependencies [e2c654b]
  - @electric-sql/pglite@0.3.2

## 0.0.5

### Patch Changes

- f975f77: Updated README
- d9b52d5: allows unix socket connections

## 0.0.4

### Patch Changes

- 027baed: missing shebang

## 0.0.3

### Patch Changes

- 1c2dc84: fix pglite-socket exports

## 0.0.2

### Patch Changes

- Updated dependencies [713364e]
  - @electric-sql/pglite@0.3.1
