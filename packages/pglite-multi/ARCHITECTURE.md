# Multi-instance PGlite: architecture

Status: 2026-12-16, frontend commit `7919cd6`, `postgres-pglite` commit
`ae405b7a0b`. PostgreSQL 18.3, Emscripten 3.1.74.

## Summary

Multi-instance PGlite runs a real Postgres server inside one Node.js process or
browser page: a postmaster, its background processes and one backend per connection. Sessions
run at the same time, with normal Postgres transactions, locks, notifications,
parallel query and logical replication.

- **Every Postgres process is a worker thread** running its own instance of the
  same WebAssembly module.
- **All of them live in one shared `WebAssembly.Memory`**, split into parts: one
  for Postgres' shared memory and one for each process.
- **The operating system is emulated in C, inside that memory**: processes,
  signals, pipes, sockets, semaphores and shared memory.

It works today on Node.js 24+ with the database in a directory on disk or in
memory, and [in browsers](#in-a-browser) in memory. On Node.js it
passes 227 of 230 Postgres regression tests. With one client over TCP it is about
as fast as classic PGlite, at 47–75% of native speed. With several clients it is
up to 3.8× as fast as classic, but reaches only 17–21% of native with 16. It is
not ready for release: the most important gaps are a missing guard against opening the same
database twice and an unverified memory-ordering risk on ARM (see
[What is left to do](#what-is-left-to-do)).

Single-user PGlite is a separate build and is not affected.

## How it fits together

```
 Node.js process
┌──────────────────────────────────────────────────────────────────────┐
│ main thread                                                          │
│   WorkerPostmaster   starts and stops workers, runs timers,          │
│                      notices crashed workers                         │
│   WorkerSession      query API     ┐ client end of a                 │
│   WorkerConnection   raw protocol  ┘ connection                      │
│   outgoing TCP sockets                                               │
│   PGLiteSocketMultiServer (pglite-socket-multi): incoming TCP        │
├──────────────┬──────────────┬──────────────┬─────────────────────────┤
│ worker       │ worker       │ worker       │ worker                  │
│ postmaster   │ checkpointer │ backend      │ backend ...             │
│ (wasm        │ (wasm        │ (wasm        │                         │
│  instance)   │  instance)   │  instance)   │                         │
├──────────────┴──────────────┴──────────────┴─────────────────────────┤
│ one shared WebAssembly.Memory                                        │
│   kernel │ Postgres shared memory │ process │ process │ process ...  │
└──────────────────────────────────────────────────────────────────────┘
        │ each worker reads and writes files directly (NODEFS)
        ▼
   data directory on disk
```

Where the code is:

| Part                                                | Location                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Public API, process and session handling            | `packages/pglite-multi/src/index.ts`                                                   |
| Main thread's view of the shared memory             | `packages/pglite-multi/src/kernel.ts`                                                  |
| What runs in each worker                            | `packages/pglite-multi/src/process.ts`                                                 |
| What differs on Node.js                             | `packages/pglite-multi/src/node.ts`, `worker.ts`                                       |
| What differs in a browser                           | `packages/pglite-multi/src/web.ts`, `worker-web.ts`, `callStack.ts`                    |
| TCP / Unix-socket server, `pglite-server-multi` CLI | `packages/pglite-socket-multi`                                                         |
| Emulated operating system                           | `postgres-pglite/pglite/src/pglitec/pglitec_multi*.{c,h}`                              |
| Build                                               | `postgres-pglite/build-pglite-multi.sh`, run in docker by `build-multi-with-docker.sh` |

### Memory layout

With the default options:

| Range                    | Size     | Content                                                                                             |
| ------------------------ | -------- | --------------------------------------------------------------------------------------------------- |
| 0 – 64 kB                | 64 kB    | Unused, so that null pointers land outside real data                                                |
| 64 kB – 16 MB            | 16 MB    | Kernel: process table, descriptors, pipes, sockets, 64 connections with two 64 kB ring buffers each |
| 16 MB – 256 MB           | 240 MB   | Postgres' shared memory: `shared_buffers`, lock tables, dynamic shared memory                       |
| 256 MB – 4 GB less 64 kB | ~3.75 GB | Process area: 59 units of 64 MB                                                                     |

A background process such as the checkpointer takes one unit (64 MB). A backend,
parallel worker, background worker or autovacuum worker takes two (128 MB).
Each process keeps its static data, stack and heap in its own units.

The server's own six processes use 7 units when idle. The remaining 52 hold **26
processes**, shared by client backends, parallel workers and autovacuum workers.
The layout can be changed with `memorySize`, `sharedMemorySize`,
`auxProcessMemory` and `backendMemory`.

### What happens when a client connects

1. The main thread reserves a connection in the kernel and wakes the postmaster.
2. The postmaster accepts it and asks for a child process, as it does natively.
3. The kernel assigns a process slot and free memory units. The main thread
   starts a worker for them.
4. The worker instantiates the module at that address, mounts the data directory
   and runs Postgres' `main()` with the arguments of a forked child.
5. From then on client and backend exchange bytes through the two ring buffers.
   Postgres handles the protocol itself, startup and authentication included.

## Main technical decisions

### One shared memory, not one memory per process

Postgres expects shared memory at the same address in every process. With a
single memory that is true by construction: attaching a segment costs nothing,
and locks and buffers are ordinary memory accesses.

The price is a hard limit: wasm32 can address 4 GB, and all processes together
must fit in it. There is also no hardware protection between processes.

### `EXEC_BACKEND` replaces `fork()`

WebAssembly has no `fork()`. Postgres already supports platforms without it
(Windows): with `EXEC_BACKEND` a child starts as a fresh program and reads its
state from a file and from shared memory. One call in `launch_backend.c` is
redirected to start a worker instead.

### The same module, placed at different addresses

A wasm module normally has its static data at a fixed address, so instances
sharing a memory would overwrite each other. The build is position independent
(`MAIN_MODULE`), so `process.ts` moves the memory base, stack pointer and heap
start of each instance to the memory of its process. Two additions complete the
separation:

- Each process gets its own block of thread-local storage.
- `sbrk()` is wrapped, so a heap that reaches the end of its units gets "out of
  memory" instead of running into the next process.

### The "kernel" is C code in shared memory

Processes signal, wake and talk to each other directly with atomics and futex
waits, without going through JavaScript. The main thread only does what a busy
worker cannot: start and kill threads, run timers, hold real sockets, and record
the death of a worker that crashed.

Postgres' calls reach this code in three ways: `-D` redefinitions
(`-Dkill=pgl_kill`), linker wrapping (`--wrap=sem_wait`) and, where neither
works, a small `#ifdef`.

### Signals are delivered at checkpoints

Nothing can interrupt running WebAssembly. A signal is marked pending, and the
target runs the handler when it waits, reads or writes, or reaches
`CHECK_FOR_INTERRUPTS()`. Sending a signal also sets the target's
`InterruptPending`, so query cancel and `statement_timeout` reach a backend that
is only computing.

### Fixed memory, reserved at start

The memory is created at full size and never grows, because growing would
invalidate the views every worker has on it. This reserves address space;
untouched pages use no RAM.

### A separate build

Shared memory needs other compiler flags for every object file, so this is a
second binary (`pnpm wasm:build:multi`), built in its own source tree. It keeps
single-user PGlite out of reach of these changes.

The prebuilt libraries in the builder image (ICU, libxml2 and others) were
compiled without atomics. They are linked anyway with `--no-check-features`.
That is safe here because every process has one thread and its own data, and only
Postgres' code touches what is shared.

### Few changes to Postgres

The changes in `src/` and `contrib/` are small guards:

| File                                                      | Change                                                                                 |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `launch_backend.c`                                        | Start a child through the kernel; read the parameter file with its real size on wasm32 |
| `checkpointer.c`, `xlog.c`, `posix_sema.c`                | Turn off shortcuts that are only right for single-user PGlite                          |
| `postgres.c`                                              | Remove local variables that hid global ones (also compiled in the single-user build)   |
| `stack_depth.c`                                           | Also check the call stack of the thread, see [In a browser](#in-a-browser)             |
| `port/emscripten.h`                                       | A memory barrier that survives the build, see below                                    |
| Makefiles of `libpqwalreceiver`, `dblink`, `postgres_fdw` | Link libpq with its own support libraries                                              |

### A custom memory barrier

`pg_memory_barrier()` compiled to `atomic.fence`, which `wasm-opt -O2` removes
from the final binary. Processes then missed wake-ups, and parallel hash joins,
sorts and index scans hung. The barrier is now an atomic exchange, which is
kept. The read and write barriers were not changed: see
[ARM](#correctness-and-safety).

### Files: direct access, real `fsync`

Each worker opens files on disk itself through NODEFS. Emscripten's `fsync()`
does nothing for such files, so it is replaced by a real one and `fsync=on`
means what it says. This is for the database: the installation files (share/,
lib/...) are unpacked into a volume in shared memory when the server starts,
which all processes mount, as in a browser.

### In memory: files in a second shared buffer

With `memory://`, the database is in a `SharedMemFS`
(`packages/pglite-multi/src/shared-memfs`): a file system in a growable
`SharedArrayBuffer` of its own, so files take nothing from the 4 GB of the
processes. Each worker mounts it and works on it directly. It does not depend on
multi-instance PGlite: classic PGlite takes it as its `fs` option.

- One lock protects names, sizes and block lists. Reading, and writing to
  existing blocks, takes no lock.
- An undo log lets the main thread take back what a killed worker left half done
  (`detach`, called when the worker is gone).
- On Node.js, the installation files (`share/`, `lib/`) still come from disk.

### In a browser

The wasm, the kernel and the session API are the same as on Node.js. `platform.ts`
lists what is not:

- **Files:** the database and the installation files are each in a
  `SharedVolume`. The page downloads and unpacks the latter once per server.
- **Noticing that a worker is gone:** browsers have no event for it, and
  `terminate()` returns before the thread has stopped. Each worker holds a Web
  Lock from before it touches the memory until its end; the page waits for the
  same lock.
- **Call stack:** about 1 MB, and not ours to choose. Some recursions (SQL
  functions, JSON, regular expressions) fill it while hardly using the stack that
  Postgres measures, and overflowing it crashes the process. So every 32nd
  `check_stack_depth()` tries whether 128 kB are left, by calling WebAssembly
  functions with 1000 parameters. The user gets the usual "stack depth limit
  exceeded".
- **Memory:** if the browser refuses to reserve 4 GB, smaller sizes are tried,
  down to 1 GB.

The page must be cross-origin isolated, because shared memory requires it:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

With Vite, exclude `@electric-sql/pglite` from `optimizeDeps`.

### Server settings chosen for this environment

| Setting                     | Value  | Reason                                                                       |
| --------------------------- | ------ | ---------------------------------------------------------------------------- |
| `io_method`                 | `sync` | I/O worker processes would take memory units                                 |
| `max_connections`           | 24     | Close to what fits in memory                                                 |
| `autovacuum_max_workers`    | 1      | Same                                                                         |
| `min_dynamic_shared_memory` | 16 MB  | Parallel query takes its memory from the main segment first                  |
| `max_stack_depth`           | 256 kB | Runaway recursion must end in an error before the process runs out of memory |

They are defaults: `startParams`, or `--set` on the command line, override them.

## Benchmarks: native, classic and multi-instance PGlite

"Classic PGlite" is the released kind: single-user mode, one backend on the
calling thread, no parallel workers.

Measured on 2026-12-16, all three on the same machine with the same settings,
among them `shared_buffers=64MB`, `fsync=off` and the `C` collation. Figures are
medians of 3 rounds, each on a new database.

- **Machine:** 8 CPUs (Intel Core Ultra 9 285), 31 GiB of RAM, Node.js 24.
- **Native:** the official `postgres:18.7` Docker image.
- **Classic PGlite:** 0.5.3, the local build of 2026-12-14, behind
  `pglite-socket` for the TCP tests.
- **Multi-instance PGlite:** a new build of the commits named at the top, behind
  `pglite-socket-multi` for the TCP tests.

Percentages are shares of native. The last column divides multi-instance by
classic: above 1× multi-instance is faster.

### Clients over TCP

`pgbench`, 1,000,000 accounts, 15 seconds per test, parallel query off.
Transactions per second, higher is better.

| Scenario                            | Clients |  Native | Classic PGlite | Multi-instance PGlite | Multi vs classic |
| ----------------------------------- | ------: | ------: | -------------: | --------------------: | ---------------: |
| `SELECT 1`                          |       1 |  36,813 |   22,670 (62%) |          18,167 (49%) |            0.80× |
| `SELECT 1`                          |       8 | 274,909 |   63,339 (23%) |          54,219 (20%) |            0.86× |
| Select by primary key               |       1 |  23,641 |   14,938 (63%) |          12,237 (52%) |            0.82× |
| Select by primary key               |       4 |  93,560 |   25,052 (27%) |          33,755 (36%) |            1.35× |
| Select by primary key               |       8 | 182,077 |   25,726 (14%) |          42,382 (23%) |            1.65× |
| Select by primary key               |      16 | 291,132 |    26,299 (9%) |          49,138 (17%) |            1.87× |
| Return 10,000 rows                  |       1 |     482 |      303 (63%) |             359 (75%) |            1.18× |
| Return 10,000 rows                  |       4 |   1,631 |      321 (20%) |           1,199 (74%) |            3.74× |
| Aggregate over 1M rows              |       1 |    16.9 |     8.58 (51%) |            8.98 (53%) |            1.05× |
| Aggregate over 1M rows              |       4 |    53.6 |     8.78 (16%) |            31.3 (58%) |            3.57× |
| Join + sort                         |       1 |     114 |     65.7 (58%) |            63.9 (56%) |            0.97× |
| Join + sort                         |       4 |     416 |     67.0 (16%) |             248 (60%) |            3.70× |
| JSONB                               |       1 |     243 |      165 (68%) |             157 (65%) |            0.95× |
| JSONB                               |       4 |     957 |      169 (18%) |             637 (67%) |            3.77× |
| TPC-B (read-write)                  |       1 |   4,038 |    2,193 (54%) |           1,913 (47%) |            0.87× |
| TPC-B (read-write)                  |       4 |  14,477 |    1,775 (12%) |           5,554 (38%) |            3.13× |
| TPC-B (read-write)                  |       8 |  23,737 |     1,792 (8%) |           6,198 (26%) |            3.46× |
| TPC-B (read-write)                  |      16 |  30,977 |     1,912 (6%) |           6,471 (21%) |            3.39× |
| 1,000-row insert                    |       1 |   1,018 |      615 (60%) |             642 (63%) |            1.04× |
| 1,000-row insert                    |       4 |     976 |      683 (70%) |             862 (88%) |            1.26× |
| New connection for each transaction |       1 |     479 |              — |             19.7 (4%) |                — |

Classic PGlite was not tested with a new connection for each transaction,
because its clients all share one backend.

### Inside one Node.js program

This is how classic PGlite is normally used: the program calls `db.query()`, one
query at a time, with no TCP in between. Native was called with the `pg` client
over TCP. Queries per second, higher is better.

| Scenario               | Native | Classic PGlite | Multi-instance PGlite | Multi vs classic |
| ---------------------- | -----: | -------------: | --------------------: | ---------------: |
| `SELECT 1`             | 30,768 |   11,967 (39%) |           4,860 (16%) |            0.41× |
| Select by primary key  | 18,731 |    8,278 (44%) |           3,886 (21%) |            0.47× |
| Update by primary key  | 16,656 |    7,566 (45%) |           3,812 (23%) |            0.50× |
| Insert one row         | 22,621 |   10,622 (47%) |           4,577 (20%) |            0.43× |
| Return 10,000 rows     |    364 |      30.1 (8%) |            37.4 (10%) |            1.24× |
| Aggregate over 1M rows |   15.2 |     8.72 (57%) |            8.66 (57%) |            0.99× |

### Short queries while another client is busy

Four clients select by primary key over TCP while a fifth one does something
else. Time per select, lower is better.

| Other client                    |        | Native | Classic PGlite | Multi-instance PGlite |
| ------------------------------- | ------ | -----: | -------------: | --------------------: |
| None                            | median | 0.3 ms |         0.5 ms |                0.5 ms |
|                                 | p99    | 0.7 ms |         0.9 ms |                1.1 ms |
| Repeats a query of about 0.6 s  | median | 0.2 ms |         639 ms |                0.5 ms |
|                                 | p99    | 0.5 ms |         656 ms |                1.1 ms |
| Keeps transactions open for 1 s | median | 0.3 ms |         0.7 ms |                0.6 ms |
|                                 | p99    | 0.6 ms |       1,025 ms |                1.1 ms |

### Parallel query

One client over TCP, 10 seconds per test. Queries per second. In square brackets
the speed-up over 0 workers. Classic PGlite has no workers, so the last column
always compares with its only result.

| Scenario                       | Workers |       Native | Classic PGlite | Multi-instance PGlite | Multi vs classic |
| ------------------------------ | ------: | -----------: | -------------: | --------------------: | ---------------: |
| CPU-heavy aggregate            |       0 |         1.73 |     1.57 (91%) |            1.58 (92%) |            1.00× |
| CPU-heavy aggregate            |       2 | 4.86 [2.82×] |              — |    3.82 [2.42×] (79%) |            2.43× |
| CPU-heavy aggregate            |       4 |  7.9 [4.58×] |              — |    5.29 [3.35×] (67%) |            3.36× |
| Sort, 1M rows                  |       0 |         1.62 |      1.6 (99%) |           1.62 (100%) |            1.01× |
| Sort, 1M rows                  |       2 | 3.64 [2.24×] |              — |    2.75 [1.70×] (76%) |            1.72× |
| Sort, 1M rows                  |       4 | 4.71 [2.91×] |              — |    3.43 [2.11×] (73%) |            2.14× |
| `CREATE INDEX`, 1M rows        |       0 |         1.51 |     1.48 (98%) |            1.46 (97%) |            0.99× |
| `CREATE INDEX`, 1M rows        |       2 | 3.11 [2.06×] |              — |    2.43 [1.66×] (78%) |            1.64× |
| `CREATE INDEX`, 1M rows        |       4 | 3.93 [2.60×] |              — |    2.71 [1.85×] (69%) |            1.83× |
| Hash join, 1M rows             |       0 |         4.75 |     3.07 (65%) |            3.04 (64%) |            0.99× |
| Hash join, 1M rows             |       2 | 10.3 [2.17×] |              — |    5.99 [1.97×] (58%) |            1.95× |
| Hash join, 1M rows             |       4 | 12.8 [2.69×] |              — |     8.4 [2.77×] (66%) |            2.73× |
| Plain aggregate, 1M rows       |       0 |         15.8 |     8.84 (56%) |            8.71 (55%) |            0.99× |
| Plain aggregate, 1M rows       |       2 | 36.3 [2.31×] |              — |    12.9 [1.48×] (35%) |            1.46× |
| Plain aggregate, 1M rows       |       4 | 52.1 [3.30×] |              — |    13.3 [1.53×] (26%) |            1.51× |
| Index range scan, 500,000 rows |       0 |         22.4 |     14.2 (63%) |            14.1 (63%) |            1.00× |
| Index range scan, 500,000 rows |       2 | 59.4 [2.65×] |              — |    16.4 [1.16×] (28%) |            1.16× |
| Index range scan, 500,000 rows |       4 | 74.2 [3.32×] |              — |    15.1 [1.07×] (20%) |            1.07× |
| Bitmap scan, 50,000 rows       |       0 |         21.0 |     12.8 (61%) |            13.2 (63%) |            1.03× |
| Bitmap scan, 50,000 rows       |       2 | 37.1 [1.77×] |              — |    14.8 [1.12×] (40%) |            1.16× |
| Bitmap scan, 50,000 rows       |       4 | 44.1 [2.10×] |              — |    14.0 [1.06×] (32%) |            1.10× |
| 500,000 rows through Gather    |       0 |         19.1 |     11.1 (58%) |            10.8 (57%) |            0.97× |
| 500,000 rows through Gather    |       2 | 28.3 [1.48×] |              — |    10.9 [1.01×] (38%) |            0.98× |
| 500,000 rows through Gather    |       4 | 31.9 [1.67×] |              — |    10.4 [0.97×] (33%) |            0.94× |

### Memory and start

|                                                 |       Native | Classic PGlite | Multi-instance PGlite |
| ----------------------------------------------- | -----------: | -------------: | --------------------: |
| Memory after start, as a server                 |       19 MiB |        447 MiB |               576 MiB |
| Memory after the whole run                      |      212 MiB |        550 MiB |             1,307 MiB |
| Open an existing database, first query included | not measured |          64 ms |                188 ms |
| Open one more session, first query included     | not measured |   not possible |                 53 ms |

### What the numbers say

- **One client over TCP: about the same as classic.** 0.80–0.87× for the
  shortest transactions, 0.95–1.18× for the rest. Both run at roughly half to
  three quarters of native speed.
- **Several clients: multi-instance is clearly ahead.** Classic does not get
  faster with more clients on most tests, because one backend serves them all.
  With 4 clients multi-instance reaches 3.1–3.8× classic on TPC-B and heavier
  reads, and 1.9–3.4× with 16 clients. The exception is `SELECT 1` with 8
  clients (0.86×).
- **Nobody waits for somebody else's query.** On classic, a long query or an open
  transaction stops every other client until it ends: 0.6 s and 1 s here. On
  multi-instance the others barely notice.
- **Inside one program, classic is about twice as fast for short queries**
  (0.08–0.13 ms against 0.19–0.25 ms). A classic call stays on the same thread; a
  multi-instance call goes to another thread and back.
- **But classic blocks the program while it works.** During a query of 0.6 s the
  main thread stood still for all of it. On multi-instance no stall could be
  told apart from the timer noise of the machine (30–80 ms).
- **Parallel query helps long queries.** With 4 workers, the queries that take
  300 ms or more run 1.8–3.4× as fast as on classic. Around 100 ms the gain is
  1.5× at most, or nothing.
- **Many clients are still far from native:** 17–21% with 16 clients. All client
  traffic passes through the main thread, which is the likely limit; this was
  not profiled.
- **New connections are slow:** about 51 ms each, against 2 ms. Use long-lived
  connections or a pool.
- **Returning many rows through `db.query()` is slow in both PGlite versions,**
  about 10% of native. The same 10,000 rows take 3 ms over TCP and 25 ms here, so
  most of the time is spent outside Postgres. The cause was not profiled.

**In short:** classic suits one program with short queries, quick start and
less memory. Multi-instance suits several clients, long queries, or a program
that must stay responsive.

### How far to trust them

- **Classic was not rebuilt.** It is the build of 2026-12-14, not one from the
  commits named at the top.
- **`md5()` flatters both PGlite versions.** It is faster in these builds than in
  the native image, and the CPU-heavy aggregate, the sort, `CREATE INDEX` and the
  bitmap scan call it for every row. Earlier, a plain integer sort took 1.4× as
  long on multi-instance as on native (422 ms against 300 ms).
- **Noise:** client and server shared the 8 CPUs. Differences under about 10%
  mean little. Memory after start varied most: 422–674 MiB on classic.
- **Memory is counted differently:** for native it is the Docker figure for the
  container, for PGlite the resident memory of the Node.js process.
- **Disk speed is not measured,** because `fsync` was off.
- **Versions differ slightly:** 18.7 native, 18.3 for both PGlite versions.

An older comparison with two other multi-connection implementations is in
[`BENCHMARK.md`](../pglite-socket-multi/BENCHMARK.md). Its native database
used another collation, so its sort and `CREATE INDEX` results do not compare
with the ones here.

## Test status

| Suite                                           | Result                                                      |
| ----------------------------------------------- | ----------------------------------------------------------- |
| Postgres regression tests, run serially         | 227 of 230 pass                                             |
| Postgres isolation tests                        | 116 of 119 pass                                             |
| PL/pgSQL, ECPG                                  | 13 of 13, 64 of 64 pass                                     |
| Contrib modules that have an installcheck suite | All pass                                                    |
| `pnpm test` in `packages/pglite-multi`          | 18 of 18 pass                                               |
| `pnpm test:web` in `packages/pglite-multi`      | 13 of 13 pass in Chromium 156, Firefox 157 and WebKit       |
| `pglite-socket-multi`                           | 26 of 26 pass                                               |
| Logical replication with native Postgres 18.7   | Works in both directions, also after restarts (manual test) |

The known failures:

- **`collate.icu.utf8`:** ICU collations are missing from the database, probably
  because PGlite ships a minimal ICU data set.
- **`json`, `jsonb`:** they expect a stack depth error that wasm does not reach,
  because a call uses very little of the stack that Postgres measures.
- **`subxid-overflow`** (isolation): the opposite case, most likely the 256 kB
  `max_stack_depth`.
- **`eval-plan-qual`, `insert-conflict-specconflict`** (isolation): the same
  output lines in a different order. The cause is not known.

**Only the Node.js tests of this package and `pglite-socket-multi` were repeated after the memory
barrier fix,** on a new build of the current commits. The other suites ran before
it. The two parallel queries that used to hang completed 80 times out of 80 with
the fix. The regression tests have not been run in parallel
mode, and Postgres' TAP tests were not run.

## Limitations

### Correctness and safety

- **Nothing stops two servers from opening the same data directory, and this can
  corrupt it.** Postgres prevents it with the process id in `postmaster.pid`.
  Here every postmaster has id 100, so the second server takes the file for its
  own leftover. In a test on 2026-12-16 a second server replaced the lock file
  of a running one and began crash recovery on its files.
- **ARM is untested and may be unsafe.** Postgres' read and write barriers still
  compile to the `atomic.fence` that the build removes. This is harmless on x86,
  which keeps that order by itself. ARM processors, Apple Silicon included, do
  not. All testing so far was on x86-64. This matters most in browsers: phones
  and recent Macs are ARM.
- **Processes are not isolated from each other.** A stray write in one backend or
  extension can damage another process. A detected crash is handled as in native
  Postgres: the server restarts all its processes and recovers.

### Capacity

- **About 26 client backends, parallel workers and autovacuum workers in total.**
  The socket server accepts 16 connections by default.
- **128 MB per backend, for everything it does.** A query with large `work_mem`
  needs can fail with "out of memory".
- **Shared memory is limited to 240 MB** by default, `shared_buffers` included.
- **High memory use:** 576 MiB right after start, 1.3 GiB after the benchmark.

### Platform and interface

- **Node.js 24+ and browsers.** No Bun or Deno support.
- **On disk (Node.js) or in memory only:** no IndexedDB or OPFS storage, so in a
  browser the database is gone with the page.
- **In a browser, connections to other hosts go through a WebSocket** (`dblink`,
  `postgres_fdw`, subscriptions), as a page has no TCP sockets. Something has to
  forward the bytes between that WebSocket and the host: the `webSocketUrl`
  option says where, by default `wss://<host>/v2` (Neon). Postgres itself does
  not encrypt such a connection (`sslmode=disable`), the WebSocket has to
  (`wss://`). Subscribing to a local Postgres 19 through a proxy works, see
  `examples/replication.html`; Neon has not been tried.
- **In a browser, stopping a busy worker can take 2 seconds:** Chromium waits that
  long before it ends a thread by force. It only matters after `SIGKILL`;
  processes normally end by themselves.
- **Not tried on phones.** Reserving 1 GB of shared memory may already be too much
  there. Browsers also slow down the timers of hidden tabs, so a
  `statement_timeout` or a deadlock check may come late (not tested).
- **No TLS, and no password by default.** PGlite creates databases with `trust`
  authentication, so anyone who can reach the port is a superuser. The server
  listens on 127.0.0.1 unless told otherwise.
- **Client addresses are hidden from Postgres.** Every connection looks local, so
  `pg_hba.conf` rules by host and `client_addr` do not work.
- **The session API covers less than single-user PGlite:** no `/dev/blob`, no
  PGlite extension plugins (the `extensions` option of the server only takes
  extensions that are an archive of files), and results are collected in memory
  before they are returned, even by the streaming methods.
- **A busy main thread delays everyone.** Client traffic, new processes and
  timers depend on it. Running the server in its own Node.js process avoids
  sharing it with an application.
- **Slow clients use memory without limit:** the socket server does not wait
  when a client reads more slowly than its backend sends.
- **A failed host name lookup** is reported as "Host is unreachable" with a
  made-up address.

### Extensions

- **Contrib:** included. `pg_stat_statements`, `pg_walinspect`,
  `pg_freespacemap`, `pg_logicalinspect` and `intagg` have not been tested.
- **The `extensions` option** adds the files of an extension archive to the
  installation (`src/extensions.ts`). A library in it that imports a plain
  memory, as single-user PGlite needs it, is rewritten to import a shared one:
  a few bytes of its import section. This is meant for extensions built once,
  with the flags of this server, and published in the plain form. pgvector
  built that way ran in both kinds of PGlite (manual test, with a server
  linked to export what pgvector calls).
- **Third-party extensions are not part of the committed build.** An experiment
  in the working tree (not committed, before the barrier fix) gave:

| Extension                                                     | Own test suite                                                                    |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| pgvector, pg_ivm, pg_textsearch, pgTAP, pg_hashids, pg_uuidv7 | All pass                                                                          |
| pgmq                                                          | 4 of 5; the other needs `pg_partman`, which is not available                      |
| AGE                                                           | 20 of 31; one failure was reproduced in single-user PGlite                        |
| PostGIS                                                       | Backend crashes early in the suite; raster and topology do not load by themselves |

## What is left to do

### Before anyone relies on it

1. **Refuse to open a data directory that is in use,** for example with a lock
   held by the real Node.js process. Also check the case of single-user and
   multi-instance PGlite on the same directory.
2. **Fix the read and write barriers** the same way as the full one, then test on
   ARM.
3. **Repeat the Postgres suites on a build of the current commits,** and the
   single-user tests. Add regression tests for the parallel hang and the `TCP_NODELAY`
   fix.
4. **Build and test it in CI.** No workflow does so today.
5. **Make the socket server wait for slow clients.**

### Performance

6. **Find out where the 51 ms of connection setup go.** Parallel workers start
   the same way, so this should help short parallel queries too.
7. **Profile the main thread with many clients.** If it is the limit, let
   workers own their sockets or move the relay to its own thread.
8. **Reduce memory use at start.**
9. **Speed up short queries and large results in the session API.** Short ones
   take about twice as long as on classic PGlite; large results are slow in both.

### Features

10. **Third-party extensions:** fix the PostGIS crashes, then finish and commit
    the build changes.
11. **Run the regression tests in parallel mode** and find the cause of the
    reordered isolation output.
12. **Close the gaps in the session API** listed above.
13. **Decide on TLS, authentication and client addresses** if the server is meant
    to be reachable from other machines.
14. **Keep a browser's database:** save it to OPFS or IndexedDB.

### Release

15. **Settle the public names.** The plan has `PGlitePostmaster`; the code has
    `WorkerPostmaster`, from the package `@electric-sql/pglite-multi`.
16. **The second binary ships in its own package,** `@electric-sql/pglite-multi`
    (about 15 MB: 10 MB of wasm and a 4.5 MB archive). It uses
    `@electric-sql/pglite` for the session interface and `initdb`, and adds nothing to that package's size.
