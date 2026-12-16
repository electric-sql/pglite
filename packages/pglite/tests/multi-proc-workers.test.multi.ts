import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  WorkerPostmaster,
  type WorkerSession,
} from '../dist/multiproc/index.js'

/**
 * Multi-session PGlite where the postmaster and every backend run in a
 * worker of their own, on a database directory on disk.
 */
describe('multi-process in workers', () => {
  let dataDir: string
  let postmaster: WorkerPostmaster

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-workers-'))
    postmaster = await WorkerPostmaster.create(dataDir)
  }, 120_000)

  afterAll(async () => {
    await postmaster?.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }, 60_000)

  it('runs a query in a backend worker', async () => {
    const db = await postmaster.createSession()
    const res = await db.query<{ one: number }>('SELECT 1 AS one')
    expect(res.rows).toEqual([{ one: 1 }])
    await db.close()
    expect(db.closed).toBe(true)
  })

  it('gives every session its own backend process', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    const pidA = (
      await a.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    ).rows[0].pid
    const pidB = (
      await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    ).rows[0].pid
    expect(pidA).not.toEqual(pidB)
    expect(pidA).toEqual(a.backendPid)
    expect(pidB).toEqual(b.backendPid)
    await a.close()
    await b.close()
  })

  it('has room again as soon as sessions are closed', async () => {
    for (let round = 0; round < 10; round++) {
      const sessions = await Promise.all(
        Array.from({ length: 15 }, () => postmaster.createSession()),
      )
      await Promise.all(sessions.map((s) => s.close()))
    }
  })

  it('shares the database between sessions', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    await a.exec(`
      CREATE TABLE shared_t (id SERIAL PRIMARY KEY, name TEXT);
      INSERT INTO shared_t (name) VALUES ('from a');
    `)
    await b.query(`INSERT INTO shared_t (name) VALUES ('from b')`)
    const res = await a.query('SELECT name FROM shared_t ORDER BY id')
    expect(res.rows).toEqual([{ name: 'from a' }, { name: 'from b' }])
    await a.close()
    await b.close()
  })

  it('isolates uncommitted work of a transaction', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    await a.exec('CREATE TABLE iso_t (v INT)')
    await a.exec('BEGIN')
    await a.exec('INSERT INTO iso_t VALUES (1)')
    const before = await b.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM iso_t',
    )
    expect(before.rows[0].n).toBe(0)
    await a.exec('COMMIT')
    const after = await b.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM iso_t',
    )
    expect(after.rows[0].n).toBe(1)
    await a.close()
    await b.close()
  })

  it('makes a session wait for a row locked by another one', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    await a.exec(`
      CREATE TABLE lock_t (id INT PRIMARY KEY, v INT);
      INSERT INTO lock_t VALUES (1, 0);
    `)

    await a.exec('BEGIN')
    await a.exec('UPDATE lock_t SET v = 1 WHERE id = 1')

    // b has to wait for a's row lock, in the middle of its query
    let bDone = false
    const bUpdate = b
      .query('UPDATE lock_t SET v = v + 10 WHERE id = 1')
      .then(() => {
        bDone = true
      })

    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(bDone).toBe(false)

    // a stays usable while b waits
    const seenByA = await a.query<{ v: number }>('SELECT v FROM lock_t')
    expect(seenByA.rows[0].v).toBe(1)

    await a.exec('COMMIT')
    await bUpdate
    expect(bDone).toBe(true)

    const res = await a.query<{ v: number }>('SELECT v FROM lock_t')
    expect(res.rows[0].v).toBe(11)
    await a.close()
    await b.close()
  })

  it('runs queries of two sessions at the same time', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    const started = performance.now()
    await Promise.all([
      a.query('SELECT pg_sleep(1)'),
      b.query('SELECT pg_sleep(1)'),
    ])
    const elapsed = performance.now() - started
    // one after the other would take 2 seconds
    expect(elapsed).toBeLessThan(1800)
    await a.close()
    await b.close()
  })

  it('delivers notifications from one session to another', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    const received: string[] = []
    await a.listen('chan', (payload) => received.push(payload))
    await b.query(`NOTIFY chan, 'hello'`)
    // the listening backend sends the notification when it is next active
    await a.query('SELECT 1')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(received).toEqual(['hello'])
    await a.close()
    await b.close()
  })

  it('reports errors and keeps the session usable', async () => {
    const db = await postmaster.createSession()
    await expect(db.query('SELECT * FROM does_not_exist')).rejects.toThrow(
      'relation "does_not_exist" does not exist',
    )
    const res = await db.query<{ two: number }>('SELECT 2 AS two')
    expect(res.rows).toEqual([{ two: 2 }])
    await db.close()
  })

  // An ERROR does a siglongjmp() to the sigsetjmp() of PostgresMain()
  // (postgres.c): the backend aborts the transaction and goes on reading
  // queries, the session and the server stay usable.
  it('recovers from errors (main longjmp)', async () => {
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()

    // errors raised at different depths: executor, parser, catalog lookup
    await expect(a.query('SELECT 1/0')).rejects.toThrow('division by zero')
    await expect(a.query('SELEC 1')).rejects.toThrow('syntax error')
    // raised inside an extension (plpgsql.so), caught in the main module
    await expect(
      a.exec(`DO $$ BEGIN RAISE EXCEPTION 'boom'; END $$`),
    ).rejects.toThrow('boom')
    await expect(a.query('SELECT * FROM no_such_table')).rejects.toThrow(
      'does not exist',
    )

    // the same backend process still answers
    const after = await a.query<{ v: number; pid: number }>(
      'SELECT 41 + 1 AS v, pg_backend_pid() AS pid',
    )
    expect(after.rows[0].v).toBe(42)
    expect(after.rows[0].pid).toBe(a.backendPid)

    // an error inside a transaction aborts it; the work is rolled back
    await a.exec('CREATE TABLE longjmp_t (id int PRIMARY KEY)')
    await a.exec('BEGIN')
    await a.exec('INSERT INTO longjmp_t VALUES (1)')
    await expect(a.exec('INSERT INTO longjmp_t VALUES (1)')).rejects.toThrow(
      'duplicate key',
    )
    await expect(a.query('SELECT 1')).rejects.toThrow(
      'current transaction is aborted',
    )
    await a.exec('ROLLBACK')
    const count = await a.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM longjmp_t',
    )
    expect(count.rows[0].n).toBe(0)

    // many errors in a row
    for (let i = 0; i < 20; i++) {
      await expect(a.query('SELECT 1/0')).rejects.toThrow('division by zero')
    }
    await a.exec('INSERT INTO longjmp_t VALUES (1)')

    // the other session was not disturbed and sees the committed row
    const other = await b.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM longjmp_t',
    )
    expect(other.rows[0].n).toBe(1)

    // nor was the server: a new session can still be opened
    const c = await postmaster.createSession()
    expect((await c.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([
      { one: 1 },
    ])

    await a.close()
    await b.close()
    await c.close()
  })

  // A parallel query: the backend (the leader) asks the postmaster for
  // background workers, each one a process in a worker of its own. They scan
  // the table together and hand their rows to the leader through a dynamic
  // shared memory segment (the Gather node).
  it('runs a parallel query with gather workers', async () => {
    const db = await postmaster.createSession()
    await db.exec(`
      CREATE TABLE gather_t AS
        SELECT g AS id, g % 10 AS k, md5(g::text) AS t
        FROM generate_series(1, 200000) g;
      ANALYZE gather_t;
    `)
    // make the planner choose a parallel plan for a table of this size
    await db.exec(`
      SET max_parallel_workers_per_gather = 2;
      SET parallel_setup_cost = 0;
      SET parallel_tuple_cost = 0;
      SET min_parallel_table_scan_size = 0;
    `)

    // Heavy for every row (a hash of 1600 characters), so that the query
    // lasts much longer than it takes to start the workers: here is where
    // several processes pay off.
    const sql = `SELECT k, count(*)::int AS n,
                        sum(length(md5(repeat(t, 50))))::int AS len
                 FROM gather_t GROUP BY k ORDER BY k`

    // the plan has a Gather node, and the workers it planned were launched
    const explained = await db.query<{ 'QUERY PLAN': any }>(
      `EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON, COSTS OFF, TIMING OFF) ${sql}`,
    )
    const gathers: any[] = []
    const scans: any[] = []
    const collect = (node: any) => {
      if (String(node['Node Type']).startsWith('Gather')) gathers.push(node)
      if (node['Node Type'] === 'Seq Scan') scans.push(node)
      for (const child of node.Plans ?? []) collect(child)
    }
    collect(explained.rows[0]['QUERY PLAN'][0].Plan)
    expect(gathers).toHaveLength(1)
    expect(gathers[0]['Workers Planned']).toBe(2)
    expect(gathers[0]['Workers Launched']).toBe(2)

    // the scan was shared: each worker read part of the table itself
    expect(scans).toHaveLength(1)
    expect(scans[0]['Parallel Aware']).toBe(true)
    const perWorker: number[] = scans[0].Workers.map(
      (w: any) => w['Actual Rows'] * w['Actual Loops'],
    )
    expect(perWorker).toHaveLength(2)
    for (const rows of perWorker) expect(rows).toBeGreaterThan(0)

    // The same query with and without workers: the same result, sooner
    // with workers.
    const timed = async (workers: number) => {
      await db.exec(`SET max_parallel_workers_per_gather = ${workers}`)
      const start = performance.now()
      const res = await db.query(sql)
      return { rows: res.rows, ms: performance.now() - start }
    }
    const serial = await timed(0)
    const parallel = await timed(2)
    expect(parallel.rows).toHaveLength(10)
    expect(parallel.rows).toEqual(serial.rows)
    console.log(
      `gather: ${serial.ms.toFixed(0)} ms without workers, ` +
        `${parallel.ms.toFixed(0)} ms with 2 workers`,
    )
    expect(parallel.ms).toBeLessThan(serial.ms)

    // an error raised in a worker reaches the leader, and the session
    // stays usable
    await db.exec(`
      SET max_parallel_workers_per_gather = 2;
      SET debug_parallel_query = on;
    `)
    await expect(
      db.query('SELECT 1 / (id - 5) FROM gather_t WHERE id < 10'),
    ).rejects.toThrow('division by zero')
    await db.exec('SET debug_parallel_query = off')
    const after = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM gather_t',
    )
    expect(after.rows[0].n).toBe(200000)

    await db.exec('DROP TABLE gather_t')
    await db.close()
  }, 60_000)
})

describe('multi-process in workers, restart', () => {
  it('keeps the data when the server is closed and started again', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-workers-'))
    try {
      let postmaster = await WorkerPostmaster.create(dataDir)
      let db: WorkerSession = await postmaster.createSession()
      await db.exec(`
        CREATE TABLE kept (v TEXT);
        INSERT INTO kept VALUES ('still here');
      `)
      await postmaster.close()
      expect(postmaster.closed).toBe(true)

      postmaster = await WorkerPostmaster.create(dataDir)
      db = await postmaster.createSession()
      const res = await db.query('SELECT v FROM kept')
      expect(res.rows).toEqual([{ v: 'still here' }])
      await postmaster.close()
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 180_000)
})

/**
 * A backend that dies takes nothing else with it for good: the postmaster
 * stops the other processes, runs crash recovery and accepts connections
 * again. Recovery is where the startup process asks whether the postmaster
 * is alive (the postmaster death pipe), once per WAL record replayed.
 */
describe('multi-process in workers, crash of a backend', () => {
  // unbounded recursion overflows the JS stack, which kills the backend
  const CRASH_SQL = `CREATE FUNCTION crash_me() RETURNS int LANGUAGE sql AS 'SELECT crash_me()'; SELECT crash_me()`

  async function settled(p: Promise<unknown>, ms: number) {
    await Promise.race([
      p.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, ms)),
    ])
  }

  async function countRows(
    pm: WorkerPostmaster,
    timeoutMs: number,
  ): Promise<number> {
    const deadline = Date.now() + timeoutMs
    let lastError: unknown
    while (Date.now() < deadline) {
      let db: WorkerSession | undefined
      try {
        db = await pm.createSession()
        const res = await db.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM crash_t',
        )
        return res.rows[0].n
      } catch (e) {
        // not accepting connections yet (recovery)
        lastError = e
        await new Promise((resolve) => setTimeout(resolve, 500))
      } finally {
        await db?.close().catch(() => {})
      }
    }
    throw new Error(`the server did not come back: ${lastError}`)
  }

  it('recovers and accepts sessions again', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-workers-'))
    let postmaster = await WorkerPostmaster.create(dataDir)
    try {
      const victim = await postmaster.createSession()
      const bystander = await postmaster.createSession()
      await bystander.exec(`
        CREATE TABLE crash_t (v INT);
        INSERT INTO crash_t VALUES (1), (2), (3);
      `)

      // the backend of this session dies
      await settled(victim.exec(CRASH_SQL), 10_000)

      // the same server, after its crash recovery
      expect(await countRows(postmaster, 30_000)).toBe(3)
      expect(postmaster.ready).toBe(true)

      // and a server started again on the same directory
      await postmaster.close()
      postmaster = await WorkerPostmaster.create(dataDir)
      expect(await countRows(postmaster, 30_000)).toBe(3)
    } finally {
      await postmaster.close().catch(() => {})
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 180_000)
})
