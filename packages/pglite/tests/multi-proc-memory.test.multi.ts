import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PGlite } from '../dist/index.js'
import { SharedMemFS } from '../dist/fs/shared-memfs/index.js'
import { WorkerPostmaster } from '../dist/multiproc/index.js'

/** Multi-session PGlite with the database in memory (SharedMemFS) */
describe('multi-process in memory', () => {
  let postmaster: WorkerPostmaster

  beforeAll(async () => {
    postmaster = await WorkerPostmaster.create('memory://')
  }, 120_000)

  afterAll(async () => {
    await postmaster?.close()
    expect(postmaster.fs!.volume.check()).toEqual([])
  }, 60_000)

  it('shares the database between sessions', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    await a.exec(
      'CREATE TABLE shared_t (v int); INSERT INTO shared_t VALUES (1)',
    )
    expect((await b.query('SELECT v FROM shared_t')).rows).toEqual([{ v: 1 }])
    await a.exec('DROP TABLE shared_t')
    await expect(b.query('SELECT v FROM shared_t')).rejects.toThrow(
      /does not exist/,
    )
    await a.close()
    await b.close()
  })

  it('lets many sessions create, fill and drop tables at once', async () => {
    const sessions = await Promise.all(
      Array.from({ length: 8 }, () => postmaster.createSession()),
    )
    await Promise.all(
      sessions.map(async (db, i) => {
        for (let round = 0; round < 10; round++) {
          await db.exec(`
            CREATE TABLE t${i} (id int PRIMARY KEY, v text);
            INSERT INTO t${i} SELECT n, repeat('${i}', 100) FROM generate_series(1, 2000) n;
            CREATE TEMP TABLE tmp AS SELECT * FROM t${i} ORDER BY v, id DESC;
          `)
          const { rows } = await db.query(
            `SELECT count(*)::int AS n, min(v) = max(v) AS same FROM t${i} JOIN tmp USING (id, v)`,
          )
          expect(rows).toEqual([{ n: 2000, same: true }])
          if (round % 3 === i % 3) await db.exec('CHECKPOINT')
          await db.exec(`DROP TABLE t${i}; DROP TABLE tmp`)
        }
      }),
    )
    await Promise.all(sessions.map((db) => db.close()))
  }, 60_000)

  it('runs parallel queries that spill to files', async () => {
    const db = await postmaster.createSession()
    await db.exec(`
      CREATE TABLE big AS SELECT i AS id, i % 1000 AS g, md5(i::text) AS v
        FROM generate_series(1, 200000) i;
      ANALYZE big;
      SET work_mem = '1MB'; SET parallel_setup_cost = 0;
      SET parallel_tuple_cost = 0; SET min_parallel_table_scan_size = 0;
      SET enable_mergejoin = off; SET enable_nestloop = off;
    `)
    const query =
      'SELECT count(*)::int AS n, max(a.v) = max(b.v) AS same FROM big a JOIN big b USING (id, v)'
    const plan = await db.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (ANALYZE, COSTS OFF) ${query}`,
    )
    const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n')
    expect(text).toMatch(/Workers Launched: [1-9]/)
    expect(text).toMatch(/Parallel Hash Join/)
    expect(text).not.toMatch(/Batches: 1 /)
    expect((await db.query(query)).rows).toEqual([{ n: 200_000, same: true }])
    await db.exec('DROP TABLE big')
    await db.close()
  }, 60_000)

  it('recovers when a backend is killed while it writes', async () => {
    const db = await postmaster.createSession()
    await db.exec('CREATE TABLE kept AS SELECT generate_series(1, 1000) AS v')
    for (let i = 0; i < 5; i++) {
      const victim = await postmaster.createSession()
      const writing = victim
        .exec(
          `CREATE TABLE lost${i} AS SELECT n, repeat('x', 500) FROM generate_series(1, 1000000) n`,
        )
        .catch(() => 'failed')
      await new Promise((resolve) => setTimeout(resolve, 100 + i * 37))
      postmaster.signal('SIGKILL', victim.backendPid)
      expect(await writing).toBe('failed')
      // the server starts all over, as any Postgres does
      let next
      for (let attempt = 0; !next && attempt < 100; attempt++) {
        next = await postmaster.createSession().catch(() => undefined)
        if (!next) await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const { rows } = await next!.query(
        `SELECT count(*)::int AS n, to_regclass('lost${i}') AS lost FROM kept`,
      )
      expect(rows).toEqual([{ n: 1000, lost: null }])
      await next!.close()
    }
  }, 120_000)
})

describe('a database in memory', () => {
  it('goes from PGlite to multi-process PGlite and back', async () => {
    const fs = new SharedMemFS()
    const pg = await PGlite.create({ fs })
    await pg.exec('CREATE TABLE t AS SELECT 1 AS v')
    await pg.close()

    const postmaster = await WorkerPostmaster.create('memory://', { fs })
    const db = await postmaster.createSession()
    await db.exec('INSERT INTO t VALUES (2)')
    await postmaster.close()
    expect(fs.volume.check()).toEqual([])

    const again = await PGlite.create({ fs })
    expect((await again.query('SELECT v FROM t ORDER BY v')).rows).toEqual([
      { v: 1 },
      { v: 2 },
    ])
    await again.close()
  }, 60_000)
})
