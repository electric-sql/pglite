# Multi-instance PGlite: architecture

Status: 2026-12-16, frontend commit `7919cd6`, `postgres-pglite` commit
`ae405b7a0b`. PostgreSQL 18.3, Emscripten 3.1.74.

## Summary

Multi-instance PGlite runs a real Postgres server inside one Node.js process: a
postmaster, its background processes and one backend per connection. Sessions
run at the same time, with normal Postgres transactions, locks, notifications,
parallel query and logical replication.

- **Every Postgres process is a worker thread** running its own instance of the
  same WebAssembly module.
- **All of them live in one shared `WebAssembly.Memory`**, split into parts: one
  for Postgres' shared memory and one for each process.
- **The operating system is emulated in C, inside that memory**: processes,
  signals, pipes, sockets, semaphores and shared memory.

It works today on Node.js 24+ with the database in a directory on disk. It
passes 227 of 230 Postgres regression tests. With one client it typically runs
at 44–75% of native speed, with 16 clients at 16–20%. It is not ready for
release: the most important gaps are a missing guard against opening the same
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
   data directory on disk + unpacked installation files (share/, lib/)
```

Where the code is:

| Part                                                | Location                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Public API, process and session handling            | `packages/pglite/src/multiproc/index.ts`                                               |
| Main thread's view of the shared memory             | `packages/pglite/src/multiproc/kernel.ts`                                              |
| What runs in each worker                            | `packages/pglite/src/multiproc/worker.ts`                                              |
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
(`MAIN_MODULE`), so `worker.ts` moves the memory base, stack pointer and heap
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
means what it says. The installation files are unpacked once to a temporary
directory that all processes mount.

### Server settings chosen for this environment

| Setting                     | Value  | Reason                                                                       |
| --------------------------- | ------ | ---------------------------------------------------------------------------- |
| `io_method`                 | `sync` | I/O worker processes would take memory units                                 |
| `max_connections`           | 24     | Close to what fits in memory                                                 |
| `autovacuum_max_workers`    | 1      | Same                                                                         |
| `min_dynamic_shared_memory` | 16 MB  | Parallel query takes its memory from the main segment first                  |
| `max_stack_depth`           | 256 kB | Runaway recursion must end in an error before the process runs out of memory |

They are defaults: `startParams`, or `--set` on the command line, override them.

## Benchmarks against native

Measured on 2026-12-14 and 15 with `pgbench` over local TCP against the official
`postgres:18.7` image. The machine has 8 CPUs (Intel Core Ultra 9 285), 31 GiB
of RAM and Node.js 24.24.0. Data: 1,000,000 accounts (scale 10). Settings were
the same on both sides, with `shared_buffers=64MB` and `fsync=off`. Figures are
medians of 3 runs of 15 seconds (10 seconds for parallel query).

The complete set, including two other PGlite implementations, is in
[`BENCHMARK.md`](../../../pglite-socket-multi/BENCHMARK.md).

### Queries and transactions

Parallel query off. Transactions per second, higher is better.

| Scenario                            | Clients |  Native | Multi-instance PGlite | Share of native |
| ----------------------------------- | ------: | ------: | --------------------: | --------------: |
| `SELECT 1`                          |       1 |  37,325 |                17,942 |             48% |
| `SELECT 1`                          |       8 | 280,534 |                45,375 |             16% |
| Select by primary key               |       1 |  27,416 |                12,008 |             44% |
| Select by primary key               |       4 |  95,299 |                36,939 |             39% |
| Select by primary key               |       8 | 178,825 |                43,945 |             25% |
| Select by primary key               |      16 | 304,189 |                48,728 |             16% |
| Return 10,000 rows                  |       1 |     485 |                   362 |             75% |
| Return 10,000 rows                  |       4 |   1,666 |                   958 |             58% |
| Aggregate over 1M rows              |       1 |    16.8 |                  8.96 |             53% |
| Aggregate over 1M rows              |       4 |    56.8 |                  22.5 |             40% |
| Join + sort                         |       1 |     114 |                  64.5 |             57% |
| Join + sort                         |       4 |     418 |                   225 |             54% |
| JSONB                               |       4 |     946 |                   633 |             67% |
| TPC-B (read-write)                  |       1 |   4,198 |                 1,846 |             44% |
| TPC-B (read-write)                  |       4 |  14,394 |                 4,777 |             33% |
| TPC-B (read-write)                  |       8 |  23,237 |                 5,708 |             25% |
| TPC-B (read-write)                  |      16 |  31,255 |                 6,258 |             20% |
| 1,000-row insert                    |       1 |   1,005 |                   637 |             63% |
| 1,000-row insert                    |       4 |   1,167 |                   308 |             26% |
| New connection for each transaction |       1 |     448 |                  18.6 |              4% |
| New connection for each transaction |       4 |   1,852 |                  66.3 |              4% |

| Resource                   |  Native | Multi-instance PGlite |
| -------------------------- | ------: | --------------------: |
| Memory after start         |  19 MiB |               740 MiB |
| Memory after the whole run | 369 MiB |             1,281 MiB |

### Parallel query

One client. Queries per second, and in brackets the speed-up over 0 workers.

| Scenario                       | Workers |       Native | Multi-instance PGlite | Share of native |
| ------------------------------ | ------: | -----------: | --------------------: | --------------: |
| CPU-heavy aggregate            |       0 |         1.72 |                  1.59 |             92% |
| CPU-heavy aggregate            |       4 | 7.94 (4.60×) |          5.30 (3.34×) |             67% |
| Hash join, 1M rows             |       0 |         4.74 |                  3.13 |             66% |
| Hash join, 1M rows             |       4 | 13.1 (2.75×) |          8.34 (2.66×) |             64% |
| Plain aggregate, 1M rows       |       0 |         17.7 |                  8.77 |             49% |
| Plain aggregate, 1M rows       |       4 | 54.0 (3.05×) |          13.1 (1.49×) |             24% |
| Index range scan, 500,000 rows |       0 |         24.9 |                  14.8 |             60% |
| Index range scan, 500,000 rows |       4 | 57.3 (2.31×) |          14.3 (0.97×) |             25% |
| Bitmap scan, 50,000 rows       |       0 |         21.5 |                  13.2 |             61% |
| Bitmap scan, 50,000 rows       |       4 | 44.0 (2.04×) |          13.8 (1.04×) |             31% |
| 500,000 rows through Gather    |       0 |         22.7 |                  11.5 |             51% |
| 500,000 rows through Gather    |       4 | 31.5 (1.39×) |          10.3 (0.89×) |             33% |

### What the numbers say

- **One client:** 44–75% of native for most work.
- **Many clients:** throughput flattens early. From 1 to 16 clients, selects by
  primary key gain 11× on native and 4× here. All client traffic passes through
  the main thread, which is the likely limit; this was not profiled.
- **New connections are slow:** about 54 ms each, against 2 ms. Use long-lived
  connections or a pool.
- **Parallel query helps long queries only.** At about 300 ms and up it gains
  2.7–3.3× with 4 workers. At 60–120 ms it gains 1.5× at most, and some queries get slower.

### How far to trust them

- **Three scenarios are left out of the tables** because they appear to show
  PGlite beating native: sort (201% without workers), `CREATE INDEX` (204%) and
  an `md5()` loop (128%). The two databases used different collations (`C` here,
  `en_US.utf8` in native), and `md5()` itself is faster in this build. With the
  same collation the sort is a tie (663 ms against 656 ms), and a plain integer
  sort takes 1.4× as long as native (422 ms against 300 ms).
- **`md5()` also flatters the CPU-heavy aggregate and the bitmap scan**, which
  call it for every row.
- **The first table predates the memory barrier fix**, except "Return 10,000
  rows", which was measured again after a `TCP_NODELAY` fix and also used a
  build without the barrier fix. One later round with the barrier fix matched
  within noise, except at 4 clients: 1,000-row insert reached 825 (against 308)
  and the aggregate 31.5 (against 22.5). The parallel table includes the fix.
- **Noise:** client and server shared the 8 CPUs, and the machine had other
  load. Differences under about 20% mean little.
- **Disk speed is not measured,** because `fsync` was off.
- **Versions differ slightly:** 18.7 native, 18.3 here.

## Test status

| Suite                                           | Result                                                      |
| ----------------------------------------------- | ----------------------------------------------------------- |
| Postgres regression tests, run serially         | 227 of 230 pass                                             |
| Postgres isolation tests                        | 116 of 119 pass                                             |
| PL/pgSQL, ECPG                                  | 13 of 13, 64 of 64 pass                                     |
| Contrib modules that have an installcheck suite | All pass                                                    |
| `pnpm test:multi`                               | 12 of 12 pass                                               |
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

**These suites ran before the memory barrier fix and were not repeated since.**
After the fix, only the parallel queries were checked: the two that used to hang
completed 80 times out of 80. The regression tests have not been run in parallel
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
  not. All testing so far was on x86-64.
- **Processes are not isolated from each other.** A stray write in one backend or
  extension can damage another process. A detected crash is handled as in native
  Postgres: the server restarts all its processes and recovers.

### Capacity

- **About 26 client backends, parallel workers and autovacuum workers in total.**
  The socket server accepts 16 connections by default.
- **128 MB per backend, for everything it does.** A query with large `work_mem`
  needs can fail with "out of memory".
- **Shared memory is limited to 240 MB** by default, `shared_buffers` included.
- **High memory use:** 740 MiB right after start.

### Platform and interface

- **Node.js 24+ only.** No browser, Bun or Deno support.
- **On-disk databases only:** no in-memory, IndexedDB or OPFS storage.
- **No TLS, and no password by default.** PGlite creates databases with `trust`
  authentication, so anyone who can reach the port is a superuser. The server
  listens on 127.0.0.1 unless told otherwise.
- **Client addresses are hidden from Postgres.** Every connection looks local, so
  `pg_hba.conf` rules by host and `client_addr` do not work.
- **The session API covers less than single-user PGlite:** no `/dev/blob`, no
  PGlite extension plugins (`extensions` option), and results are collected in
  memory before they are returned, even by the streaming methods.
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
3. **Rebuild from the current commits and repeat every suite,** single-user
   included. Add regression tests for the parallel hang and the `TCP_NODELAY`
   fix.
4. **Build and test it in CI.** No workflow does so today.
5. **Make the socket server wait for slow clients.**

### Performance

6. **Find out where the 54 ms of connection setup go.** Parallel workers start
   the same way, so this should help short parallel queries too.
7. **Profile the main thread with many clients.** If it is the limit, let
   workers own their sockets or move the relay to its own thread.
8. **Reduce memory use at start.**
9. **Compare with single-user PGlite.** This was part of the plan and has not
   been measured.

### Features

10. **Third-party extensions:** fix the PostGIS crashes, then finish and commit
    the build changes.
11. **Run the regression tests in parallel mode** and find the cause of the
    reordered isolation output.
12. **Close the gaps in the session API** listed above.
13. **Decide on TLS, authentication and client addresses** if the server is meant
    to be reachable from other machines.
14. **Browser support.** It needs a file system that several workers can share,
    which IndexedDB storage is not today, and a replacement for Node's
    `worker_threads`.

### Release

15. **Settle the public names.** The plan has `PGlitePostmaster` from
    `@electric-sql/pglite/postmaster`; the code has `WorkerPostmaster` from
    `@electric-sql/pglite/multiproc`.
16. **Decide how to ship the second binary.** It adds about 14 MB (9.8 MB of
    wasm and a 4.5 MB archive) to the `pglite` package if it goes there.
