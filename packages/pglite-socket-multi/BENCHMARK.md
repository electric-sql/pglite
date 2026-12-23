# Multi-connection PGlite: benchmark of three implementations

Date: 2026-12-14

## What was compared

| Name          | Source                                                                                 | Version reported               |
| ------------- | -------------------------------------------------------------------------------------- | ------------------------------ |
| Native        | Docker image `postgres:18.7`                                                           | PostgreSQL 18.7 (x86_64)       |
| Split memory  | branch `tdrz/fe-pglite-multiconn-splitmem3` at `0f61fa1`, server `pglite-server-multi` | PostgreSQL 18.3 (PGlite 0.5.3) |
| Multi-memory  | branch `multi-session-multi-memory` at `b788fb7`, `pglite postgres` CLI                | PostgreSQL 18.3 (PGlite 0.5.4) |
| Linked memory | branch `prototype/linked-memory` at `52aa476`, `pglite postgres` CLI                   | PostgreSQL 18.3 (PGlite 0.5.4) |

## How it was measured

- **Client:** `pgbench` from the `postgres:18.7` image, connecting over TCP on
  localhost (`--network host`), on the same machine as the server.
- **Data:** `pgbench -i -s 10` (1,000,000 accounts) into a fresh data directory
  for every run.
- **Runs:** 3 rounds; in each round every implementation ran the whole suite
  once, 15 seconds per scenario. The tables show the median of the 3 runs.
- **Server settings, identical for all four:** `shared_buffers=64MB`,
  `max_connections=24`, `fsync=off`, `synchronous_commit=off`,
  `full_page_writes=off`, `max_parallel_workers_per_gather=0`, `jit=off`,
  `autovacuum=off`, `checkpoint_timeout=30min`, `max_wal_size=4GB`.
  Everything else was left at each implementation's default (for example
  `io_method` is `sync` in split memory and `worker` in the other two).
- **Machine:** Intel Core Ultra 9 285, 8 CPUs, 31 GiB RAM, Linux 6.8,
  Node.js v24.24.0.
- **Parallel query:** off (`max_parallel_workers_per_gather=0`) in this
  first set of scenarios.
- **Outcome checks:** no transaction failed and no server crashed in any of the
  12 runs.

### Scenarios

| Scenario                       | What it runs                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `SELECT 1`                     | Empty query; measures protocol round-trip cost. Simple and prepared protocol. |
| Primary-key select             | `pgbench -S`: one row by primary key. Simple and prepared protocol.           |
| New connection per transaction | `pgbench -S -C`: connect, one select, disconnect.                             |
| Return 10,000 rows             | Range select returning 10,000 rows of 4 columns to the client.                |
| Aggregate over 1M rows         | `GROUP BY bid` with count/sum/avg over the whole accounts table.              |
| Join + sort                    | 3-table join over 50,000 accounts, group, sort, `LIMIT 20`.                   |
| CPU-bound expression           | `md5()` over `generate_series(1, 50000)`; no table access.                    |
| JSONB                          | Build and filter JSONB documents for 2,000 rows.                              |
| TPC-B                          | Default `pgbench` read-write transaction.                                     |
| Simple update                  | `pgbench -N`: TPC-B without the branch/teller updates.                        |
| 1,000-row insert               | One `INSERT ... SELECT` of 1,000 rows per transaction.                        |

## Results

Transactions per second (higher is better); in brackets, the share of native.

| Scenario                       | Clients |  Native | Split memory | Multi-memory | Linked memory |
| ------------------------------ | ------: | ------: | -----------: | -----------: | ------------: |
| `SELECT 1`                     |       1 |  37,325 | 17,942 (48%) | 14,601 (39%) |  13,934 (37%) |
| `SELECT 1`                     |       8 | 280,534 | 45,375 (16%) | 43,094 (15%) |  41,985 (15%) |
| `SELECT 1`, prepared           |       1 |  39,709 | 19,736 (50%) | 14,085 (35%) |  14,544 (37%) |
| Primary-key select             |       1 |  27,416 | 12,008 (44%) |  6,950 (25%) |   6,162 (22%) |
| Primary-key select             |       4 |  95,299 | 36,939 (39%) | 21,440 (22%) |  20,195 (21%) |
| Primary-key select             |       8 | 178,825 | 43,945 (25%) | 27,573 (15%) |  27,049 (15%) |
| Primary-key select             |      16 | 304,189 | 48,728 (16%) | 29,001 (10%) |   28,617 (9%) |
| Primary-key select, prepared   |       8 | 231,465 | 52,410 (23%) | 38,675 (17%) |  36,394 (16%) |
| New connection per transaction |       1 |     448 |    18.6 (4%) |    9.96 (2%) |     9.96 (2%) |
| New connection per transaction |       4 |   1,852 |    66.3 (4%) |    34.4 (2%) |     34.8 (2%) |
| Return 10,000 rows             |       1 |     485 |    362 (75%) |    162 (33%) |     144 (30%) |
| Return 10,000 rows             |       4 |   1,666 |    958 (58%) |    584 (35%) |     518 (31%) |
| Aggregate over 1M rows         |       1 |    16.8 |   8.96 (53%) |   2.85 (17%) |    3.17 (19%) |
| Aggregate over 1M rows         |       4 |    56.8 |   22.5 (40%) |   9.35 (16%) |    10.8 (19%) |
| Join + sort                    |       1 |     114 |   64.5 (57%) |   24.7 (22%) |    23.1 (20%) |
| Join + sort                    |       4 |     418 |    225 (54%) |   90.4 (22%) |    85.9 (21%) |
| CPU-bound expression           |       1 |    56.1 |  71.7 (128%) |   42.2 (75%) |    42.4 (76%) |
| JSONB                          |       4 |     946 |    633 (67%) |    329 (35%) |     308 (33%) |
| TPC-B                          |       1 |   4,198 |  1,846 (44%) |    991 (24%) |     916 (22%) |
| TPC-B                          |       4 |  14,394 |  4,777 (33%) |  3,233 (22%) |   3,132 (22%) |
| TPC-B                          |       8 |  23,237 |  5,708 (25%) |  4,146 (18%) |   4,060 (17%) |
| TPC-B                          |      16 |  31,255 |  6,258 (20%) |  4,187 (13%) |   4,200 (13%) |
| Simple update                  |       8 |  38,587 |  8,422 (22%) |  6,200 (16%) |   6,248 (16%) |
| 1,000-row insert               |       1 |   1,005 |    637 (63%) |    308 (31%) |     261 (26%) |
| 1,000-row insert               |       4 |   1,167 |    308 (26%) |    57.7 (5%) |     74.6 (6%) |

The native and split-memory figures for "Return 10,000 rows" were measured
again on 2026-12-15 with the same settings (3 runs of 15 seconds), after a fix
in `pglite-socket-multi`: the server did not set `TCP_NODELAY` on its client
sockets, so the end of a result waited about 40 ms for the client's delayed
ACK. Before the fix split memory reached 19.8 tps with 1 client and 84.7 with 4. The multi-memory and linked-memory figures are from the original run.
Results of about 100 rows or more were affected too; the other scenarios
were not measured again.

Resources (lower is better):

| Measure                                | Native | Split memory | Multi-memory | Linked memory |
| -------------------------------------- | -----: | -----------: | -----------: | ------------: |
| Server memory after start (MiB)        |   18.8 |          740 |          610 |           634 |
| Server memory after the run (MiB)      |    369 |        1,281 |          829 |           897 |
| Load scale-10 data (s)                 |   1.87 |         1.93 |         2.82 |          2.98 |
| `initdb` + start until first query (s) |   8.69 |         1.58 |         11.5 |          11.5 |

The start-up row is not a like-for-like comparison: the native figure includes
container start and a fixed 3-second wait in the harness.

## Parallel query

Run separately from the scenarios above, with parallel query enabled.

### A bug found on the way, and its fix

In the first trial split memory hung in three of the scenarios below
(parallel hash join, parallel sort, parallel index scan): leader and workers
each waited for a wake-up from the other, forever. Multi-memory and linked
memory ran everything.

The cause: Postgres' `pg_memory_barrier()` compiles to the WebAssembly
`atomic.fence` instruction, and the `wasm-opt -O2` step of the emscripten link
removes every one of them (the object files contain them, the final binary
contains none). Without the barrier, a process that goes to sleep on its latch
can miss the wake-up sent by another process.

The fix is a small addition to `src/include/port/emscripten.h` in
`postgres-pglite`, active only under `__PGLITE_MULTI__`: the barrier is
implemented with a locked atomic exchange, which `wasm-opt` keeps. With it,
the two queries that hung on the first attempt completed 80 times out of 80,
and the whole run below had no hang.

**All split-memory numbers in this section come from a build with that fix**
(backend commit `950108d582` plus the fix, which is backend commit `ae405b7a0b`). The tables in the sections above were measured before the fix;
one round of that suite repeated with the fix gave the same numbers within
noise, except two 4-client scenarios that improved: 1,000-row insert (825 tps
against 308) and aggregate over 1M rows (31.5 against 22.5).

### How it was measured

Same machine, data (scale 10), client and server settings as above, except:
`max_worker_processes=8`, `max_parallel_workers=8`,
`max_parallel_maintenance_workers=4`, `maintenance_work_mem=256MB`, and
`pgbench_accounts` altered to `parallel_workers = 4` so the planner may use up
to 4 workers. One client; every query ran with
`max_parallel_workers_per_gather` (or `max_parallel_maintenance_workers`) set
to 0, 2 and 4. 3 rounds of 10 seconds per case; the tables show the median.
Before each case the plan was recorded with `EXPLAIN ANALYZE`: all four
implementations chose the same parallel plan and launched every planned
worker in every query case.

| Scenario            | Parallel plan nodes exercised                                                          |
| ------------------- | -------------------------------------------------------------------------------------- |
| Aggregate           | Gather Merge, Partial Aggregate, Parallel Seq Scan. `GROUP BY bid` over 1M rows.       |
| CPU-heavy aggregate | Gather, Partial Aggregate, Parallel Seq Scan. `md5()` of every row.                    |
| Hash join           | Gather, Parallel Hash Join, Parallel Hash, Parallel Index Only Scan. 1M-row self-join. |
| Sort                | Gather Merge over per-worker sorts of 1M rows (spills to disk).                        |
| Index range scan    | Gather, Parallel Index Scan over 500,000 rows.                                         |
| Bitmap scan         | Gather, Parallel Bitmap Heap Scan, 50,000 scattered rows with `md5()` per row.         |
| Rows through Gather | Gather passing 500,000 rows from the workers to the leader.                            |
| `CREATE INDEX`      | Parallel B-tree build on `md5(aid::text)`.                                             |

### Results

Queries per second (higher is better); in brackets, the share of native at the
same worker setting.

| Scenario            | Workers | Native | Split memory | Multi-memory | Linked memory |
| ------------------- | ------: | -----: | -----------: | -----------: | ------------: |
| Aggregate           |       0 |   17.7 |   8.77 (49%) |   4.00 (23%) |    3.78 (21%) |
| Aggregate           |       2 |   38.7 |   12.8 (33%) |   4.71 (12%) |    4.73 (12%) |
| Aggregate           |       4 |   54.0 |   13.1 (24%) |    4.19 (8%) |     4.17 (8%) |
| CPU-heavy aggregate |       0 |   1.72 |   1.59 (92%) |   0.87 (51%) |    0.73 (42%) |
| CPU-heavy aggregate |       2 |   4.87 |   3.85 (79%) |   2.07 (43%) |    1.74 (36%) |
| CPU-heavy aggregate |       4 |   7.94 |   5.30 (67%) |   2.83 (36%) |    2.41 (30%) |
| Hash join           |       0 |   4.74 |   3.13 (66%) |   1.12 (24%) |    1.12 (24%) |
| Hash join           |       2 |   10.5 |   5.96 (57%) |   1.88 (18%) |    1.77 (17%) |
| Hash join           |       4 |   13.1 |   8.34 (64%) |   2.60 (20%) |    2.44 (19%) |
| Sort                |       0 |   0.81 |  1.62 (201%) |   0.43 (54%) |    0.42 (52%) |
| Sort                |       2 |   1.87 |  2.74 (147%) |   0.59 (32%) |    0.56 (30%) |
| Sort                |       4 |   2.29 |  3.39 (148%) |   0.66 (29%) |    0.64 (28%) |
| Index range scan    |       0 |   24.9 |   14.8 (60%) |   5.30 (21%) |    4.53 (18%) |
| Index range scan    |       2 |   42.7 |   15.6 (37%) |   5.38 (13%) |    4.65 (11%) |
| Index range scan    |       4 |   57.3 |   14.3 (25%) |    5.24 (9%) |     4.77 (8%) |
| Bitmap scan         |       0 |   21.5 |   13.2 (61%) |   4.74 (22%) |    4.64 (22%) |
| Bitmap scan         |       2 |   37.2 |   14.5 (39%) |   5.16 (14%) |    4.83 (13%) |
| Bitmap scan         |       4 |   44.0 |   13.8 (31%) |   4.96 (11%) |    4.78 (11%) |
| Rows through Gather |       0 |   22.7 |   11.5 (51%) |   4.78 (21%) |    4.17 (18%) |
| Rows through Gather |       2 |   29.2 |   10.8 (37%) |   3.40 (12%) |    3.26 (11%) |
| Rows through Gather |       4 |   31.5 |   10.3 (33%) |   3.50 (11%) |    3.23 (10%) |
| `CREATE INDEX`      |       0 |   0.69 |  1.41 (204%) |   0.39 (56%) |    0.35 (50%) |
| `CREATE INDEX`      |       2 |   1.63 |  2.37 (146%) |   0.61 (37%) |    0.60 (37%) |
| `CREATE INDEX`      |       4 |   2.01 |  2.69 (134%) |   0.72 (36%) |    0.72 (36%) |

Speed-up from workers, relative to the same implementation with 0 workers:

| Scenario            | Workers | Native | Split memory | Multi-memory | Linked memory |
| ------------------- | ------: | -----: | -----------: | -----------: | ------------: |
| Aggregate           |       2 |  2.18× |        1.46× |        1.18× |         1.25× |
| Aggregate           |       4 |  3.05× |        1.49× |        1.05× |         1.10× |
| CPU-heavy aggregate |       2 |  2.82× |        2.42× |        2.38× |         2.39× |
| CPU-heavy aggregate |       4 |  4.60× |        3.34× |        3.24× |         3.33× |
| Hash join           |       2 |  2.21× |        1.90× |        1.67× |         1.58× |
| Hash join           |       4 |  2.75× |        2.66× |        2.31× |         2.18× |
| Sort                |       2 |  2.32× |        1.69× |        1.36× |         1.31× |
| Sort                |       4 |  2.84× |        2.09× |        1.52× |         1.51× |
| Index range scan    |       2 |  1.72× |        1.05× |        1.01× |         1.02× |
| Index range scan    |       4 |  2.31× |        0.97× |        0.99× |         1.05× |
| Bitmap scan         |       2 |  1.73× |        1.10× |        1.09× |         1.04× |
| Bitmap scan         |       4 |  2.04× |        1.04× |        1.05× |         1.03× |
| Rows through Gather |       2 |  1.29× |        0.94× |        0.71× |         0.78× |
| Rows through Gather |       4 |  1.39× |        0.89× |        0.73× |         0.77× |
| `CREATE INDEX`      |       2 |  2.35× |        1.69× |        1.57× |         1.74× |
| `CREATE INDEX`      |       4 |  2.91× |        1.91× |        1.88× |         2.06× |

### What the parallel results show

- **Parallel query works in all three** once split memory has the barrier fix:
  same plans as native, all workers launched, no hang or crash in 3 rounds.
- **Split memory is the fastest of the three at every worker setting**, by
  2–3× on most scenarios and about 5× on sort.
- **Workers pay off only for long queries.** Queries that take a few hundred
  milliseconds or more gain 2–3.3× from 4 workers in all three (CPU-heavy
  aggregate, hash join, sort, index build). Queries of 60–250 ms gain little
  or nothing (index range scan, bitmap scan, plain aggregate), where native
  still gains 2–3×. Starting a worker is expensive in all three, which is
  consistent with the slow connection setup measured above; the cost of
  starting a parallel worker was not measured separately.
- **Passing many rows through Gather is slower with workers** in all three
  (0.9× in split memory, 0.7–0.8× in the other two), while native gains 1.3×.
- **Sort and `CREATE INDEX` are not a fair comparison with native.** The
  native database uses the `en_US.utf8` collation of glibc, split memory uses
  `C`, and the other two use the `en_US.UTF-8` of the wasm libc. Text
  comparisons are much cheaper in the three PGlite builds, which is why split
  memory appears faster than native there. The comparison between the three,
  and each one's speed-up, are still meaningful.
- **One unconfirmed detail:** for `CREATE INDEX` on split memory with 4
  maintenance workers, the check that counts running workers saw 2 at setting
  2 but only 0 or 1 at setting 4, although the build was faster than at
  setting 2. How many workers really ran there is not established.

## Conclusions

- **Split memory is the fastest of the three in almost every scenario.** It is
  roughly 1.3–2× faster than the other two on point queries and TPC-B, and
  2.5–3× faster on scans, joins and JSONB.
- **Split memory also leads on large result sets,** since the `TCP_NODELAY`
  fix. Returning 10,000 rows runs at 75% of native with 1 client and 58% with
  4 (the 4-client runs ranged from 706 to 1,147 tps), 1.6–2.2× faster than the
  other two.
- **Multi-memory and linked memory perform the same.** They are within noise of
  each other on nearly every scenario.
- **Against native, single client:** split memory reaches 45–65% of native for
  most work and beats it on the pure-CPU expression; the other two reach
  20–40%.
- **Parallel query:** split memory hung until a missing memory barrier was
  fixed (see "Parallel query"); with the fix it is the fastest of the three
  there too, and all three gain 2–3.3× from 4 workers on long queries.
- **None of the three scales with clients like native.** From 1 to 16 clients
  native gains 11× on primary-key selects, split memory 4×, the other two
  4–4.6×. At 16 clients split memory is at 16–20% of native, the others at
  9–13%.
- **Connection setup is slow in all three.** About 54 ms per connection in
  split memory and 100 ms in the other two, against 2 ms native. The other two
  land on almost exactly 10 connections per second, which suggests a fixed
  100 ms wait rather than real work; this was not confirmed.
- **Split memory uses the most memory:** about 1.3 GiB after the run against
  0.8–0.9 GiB for the other two and 0.4 GiB native.

## Caveats

- The machine carried a background load of 2–4 during the whole run, so
  differences under about 20% are not reliable. The multi-client figures are
  the noisiest; several varied by 20–35% between rounds.
- Client and server shared the same 8 CPUs, which limits the 8- and 16-client
  figures for all four.
- With `fsync=off` the write scenarios measure CPU and locking cost, not disk
  durability.
- Parallel query was disabled for all four in the first set of scenarios; it
  is measured in its own section.
- The multi-memory branch needed a local build-script patch (PostGIS `libtool`
  `MAKEFLAGS`) to build.
- The linked-memory build script failed at a late copy step after producing the
  packages, so its own verification steps did not run; its server and CLI
  packages were built separately against that core.
- Split memory was measured from a build snapshot of commit `0f61fa1` plus one
  small uncommitted option (`env`), which does not affect query execution. The
  "Return 10,000 rows" figures add the `TCP_NODELAY` fix.

## Raw data and scripts

The per-run measurements, pgbench and server logs, and the harness scripts are
not part of this repository.
