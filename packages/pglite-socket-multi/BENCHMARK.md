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
  Node.js v22.23.5.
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
| Return 10,000 rows             |       1 |     480 |    19.8 (4%) |    162 (34%) |     144 (30%) |
| Return 10,000 rows             |       4 |   1,630 |    84.7 (5%) |    584 (36%) |     518 (32%) |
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

Resources (lower is better):

| Measure                                | Native | Split memory | Multi-memory | Linked memory |
| -------------------------------------- | -----: | -----------: | -----------: | ------------: |
| Server memory after start (MiB)        |   18.8 |          740 |          610 |           634 |
| Server memory after the run (MiB)      |    369 |        1,281 |          829 |           897 |
| Load scale-10 data (s)                 |   1.87 |         1.93 |         2.82 |          2.98 |
| `initdb` + start until first query (s) |   8.69 |         1.58 |         11.5 |          11.5 |

The start-up row is not a like-for-like comparison: the native figure includes
container start and a fixed 3-second wait in the harness.

## Conclusions

- **Split memory is the fastest of the three in almost every scenario.** It is
  roughly 1.3–2× faster than the other two on point queries and TPC-B, and
  2.5–3× faster on scans, joins and JSONB.
- **Split memory loses on large result sets.** Returning 10,000 rows runs at
  about 20 tps against 160 for multi-memory, 7–8× slower. The cause has not
  been investigated; it is the obvious thing to fix next.
- **Multi-memory and linked memory perform the same.** They are within noise of
  each other on nearly every scenario.
- **Against native, single client:** split memory reaches 45–65% of native for
  most work and beats it on the pure-CPU expression; the other two reach
  20–40%.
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
- Parallel query was disabled for all four, so native is not shown at its best
  on the scan and join scenarios.
- The multi-memory branch needed a local build-script patch (PostGIS `libtool`
  `MAKEFLAGS`) to build.
- The linked-memory build script failed at a late copy step after producing the
  packages, so its own verification steps did not run; its server and CLI
  packages were built separately against that core.
- Split memory was measured from a build snapshot of commit `0f61fa1` plus one
  small uncommitted option (`env`), which does not affect query execution.

## Raw data and scripts

The per-run measurements, pgbench and server logs, and the harness scripts are
not part of this repository.
