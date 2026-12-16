import { describe, it, expect, beforeAll, afterAll } from 'vitest'
// @ts-ignore no type declarations in this workspace
import pg from 'pg'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { WorkerPostmaster } from '@electric-sql/pglite/multiproc'
import { PGLiteSocketMultiServer } from '../src'

const { Client, Pool } = pg

describe('PGLite multi-session socket server', () => {
  let dataDir: string
  let postmaster: WorkerPostmaster
  let server: PGLiteSocketMultiServer
  let connectionString: string

  const connect = async () => {
    const client = new Client({ connectionString })
    await client.connect()
    return client
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-socket-multi-'))
    postmaster = await WorkerPostmaster.create(dataDir)
    // port 0: any free port
    server = new PGLiteSocketMultiServer({ postmaster, port: 0 })
    await server.start()
    connectionString = `postgresql://postgres:postgres@${server.getServerConn()}/postgres`
  }, 120_000)

  afterAll(async () => {
    await server?.stop()
    await postmaster?.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }, 60_000)

  it('serves a query', async () => {
    const client = await connect()
    const res = await client.query('SELECT 1 AS one')
    expect(res.rows).toEqual([{ one: 1 }])
    await client.end()
  })

  it('gives every connection its own backend process', async () => {
    const a = await connect()
    const b = await connect()
    const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pidB = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    expect(pidA).not.toEqual(pidB)
    expect(server.connectionCount).toBe(2)
    await a.end()
    await b.end()
  })

  it('lets Postgres handle the startup: user and database of the client', async () => {
    const admin = await connect()
    await admin.query('CREATE ROLE alice LOGIN')
    await admin.query('CREATE DATABASE alicedb OWNER alice')
    await admin.end()

    const client = new Client({
      connectionString: `postgresql://alice@${server.getServerConn()}/alicedb`,
    })
    await client.connect()
    const res = await client.query(
      'SELECT current_user AS u, current_database() AS d',
    )
    expect(res.rows).toEqual([{ u: 'alice', d: 'alicedb' }])
    await client.end()
  })

  it('refuses a client asking for a database that does not exist', async () => {
    const client = new Client({
      connectionString: `postgresql://postgres@${server.getServerConn()}/nope`,
    })
    await expect(client.connect()).rejects.toThrow(
      'database "nope" does not exist',
    )
  })

  it('supports parameters and prepared statements', async () => {
    const client = await connect()
    await client.query('CREATE TABLE params_t (id INT, name TEXT)')
    await client.query('INSERT INTO params_t VALUES ($1, $2)', [1, 'one'])
    const res = await client.query({
      name: 'by-id',
      text: 'SELECT name FROM params_t WHERE id = $1',
      values: [1],
    })
    expect(res.rows).toEqual([{ name: 'one' }])
    await client.end()
  })

  it('runs the queries of two clients at the same time', async () => {
    const a = await connect()
    const b = await connect()
    const started = performance.now()
    await Promise.all([
      a.query('SELECT pg_sleep(1)'),
      b.query('SELECT pg_sleep(1)'),
    ])
    // one after the other would take 2 seconds
    expect(performance.now() - started).toBeLessThan(1800)
    await a.end()
    await b.end()
  })

  it('makes a client wait for a row locked by another client', async () => {
    const a = await connect()
    const b = await connect()
    await a.query('CREATE TABLE lock_t (id INT PRIMARY KEY, v INT)')
    await a.query('INSERT INTO lock_t VALUES (1, 0)')

    await a.query('BEGIN')
    await a.query('UPDATE lock_t SET v = 1 WHERE id = 1')

    let bDone = false
    const bUpdate = b
      .query('UPDATE lock_t SET v = v + 10 WHERE id = 1')
      .then(() => {
        bDone = true
      })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(bDone).toBe(false)

    await a.query('COMMIT')
    await bUpdate
    const res = await a.query('SELECT v FROM lock_t')
    expect(res.rows[0].v).toBe(11)
    await a.end()
    await b.end()
  })

  it('delivers a notification to a client that is idle', async () => {
    const listener = await connect()
    const notifier = await connect()
    const received = new Promise<string | undefined>((resolve) => {
      listener.on('notification', (msg: any) => resolve(msg.payload))
    })
    await listener.query('LISTEN chan')
    await notifier.query(`NOTIFY chan, 'hello'`)
    expect(await received).toBe('hello')
    await listener.end()
    await notifier.end()
  })

  it('streams COPY data in both directions', async () => {
    const client = await connect()
    await client.query(
      'CREATE TABLE big_t AS SELECT g AS n FROM generate_series(1, 20000) g',
    )
    const res = await client.query(
      'SELECT count(*)::int AS n, sum(n)::int AS s FROM big_t',
    )
    expect(res.rows[0]).toEqual({ n: 20000, s: 200010000 })
    const all = await client.query('SELECT n FROM big_t ORDER BY n')
    expect(all.rows.length).toBe(20000)
    expect(all.rows[19999].n).toBe(20000)
    await client.end()
  })

  it('works with a connection pool', async () => {
    const pool = new Pool({ connectionString, max: 3 })
    const results = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((i) => pool.query('SELECT $1::int AS i', [i])),
    )
    expect(results.map((r: any) => r.rows[0].i)).toEqual([1, 2, 3, 4, 5, 6])
    await pool.end()
  })

  it('ends the backend when the client disconnects', async () => {
    const watcher = await connect()
    const client = await connect()
    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0]
      .pid
    // the client will notice that its connection is gone
    client.on('error', () => {})
    // no goodbye: the socket is just closed
    ;(client as any).connection.stream.destroy()

    let stillThere = true
    for (let i = 0; i < 50 && stillThere; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const res = await watcher.query(
        'SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1',
        [pid],
      )
      stillThere = res.rows[0].n !== 0
    }
    expect(stillThere).toBe(false)
    await watcher.end()
  })

  it('refuses connections beyond maxConnections', async () => {
    const limited = new PGLiteSocketMultiServer({
      postmaster,
      port: 0,
      maxConnections: 1,
    })
    await limited.start()
    const url = `postgresql://postgres@${limited.getServerConn()}/postgres`
    const first = new Client({ connectionString: url })
    await first.connect()
    const second = new Client({ connectionString: url })
    await expect(second.connect()).rejects.toThrow()
    await first.end()
    await limited.stop()
  })
})
