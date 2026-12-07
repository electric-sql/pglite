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
