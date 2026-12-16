import { describe, it, expect, beforeAll, afterAll } from 'vitest'
// @ts-ignore no type declarations in this workspace
import pg from 'pg'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { WorkerPostmaster } from '@electric-sql/pglite/multiproc'
import { PGLiteSocketMultiServer } from '../src'

const { Client } = pg

/**
 * Several clients connected at once, each with a backend process of its
 * own, working in transactions on the same rows. What Postgres promises
 * about concurrent transactions must hold here as on any server.
 */
describe('concurrent connections with transactions over the same data', () => {
  let dataDir: string
  let postmaster: WorkerPostmaster
  let server: PGLiteSocketMultiServer
  let connectionString: string

  const connect = async () => {
    const client = new Client({ connectionString })
    await client.connect()
    return client
  }

  const withClients = async <T>(
    n: number,
    fn: (clients: any[]) => Promise<T>,
  ): Promise<T> => {
    const clients = await Promise.all(Array.from({ length: n }, connect))
    try {
      return await fn(clients)
    } finally {
      await Promise.all(clients.map((c) => c.end()))
    }
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-socket-multi-'))
    postmaster = await WorkerPostmaster.create(dataDir)
    server = new PGLiteSocketMultiServer({ postmaster, port: 0 })
    await server.start()
    connectionString = `postgresql://postgres:postgres@${server.getServerConn()}/postgres`
  }, 120_000)

  afterAll(async () => {
    await server?.stop()
    await postmaster?.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }, 60_000)

  it('loses no update when clients increment the same row', async () => {
    const CLIENTS = 8
    const ROUNDS = 40
    await withClients(CLIENTS, async (clients) => {
      await clients[0].query('CREATE TABLE counter (id INT PRIMARY KEY, n INT)')
      await clients[0].query('INSERT INTO counter VALUES (1, 0)')

      const pids = await Promise.all(
        clients.map(async (c) => {
          const res = await c.query('SELECT pg_backend_pid() AS pid')
          return res.rows[0].pid as number
        }),
      )
      expect(new Set(pids).size).toBe(CLIENTS)

      await Promise.all(
        clients.map(async (c) => {
          for (let i = 0; i < ROUNDS; i++) {
            await c.query('BEGIN')
            await c.query('UPDATE counter SET n = n + 1 WHERE id = 1')
            await c.query('COMMIT')
          }
        }),
      )
      const res = await clients[0].query('SELECT n FROM counter')
      expect(res.rows[0].n).toBe(CLIENTS * ROUNDS)
    })
  }, 120_000)

  it('keeps the total when clients move money between accounts', async () => {
    const CLIENTS = 6
    const ACCOUNTS = 5
    const TRANSFERS = 30
    await withClients(CLIENTS, async (clients) => {
      const admin = clients[0]
      await admin.query(
        'CREATE TABLE accounts (id INT PRIMARY KEY, balance INT NOT NULL CHECK (balance >= 0))',
      )
      await admin.query(
        `INSERT INTO accounts SELECT g, 100 FROM generate_series(1, ${ACCOUNTS}) g`,
      )

      let committed = 0
      let rolledBack = 0
      await Promise.all(
        clients.map(async (c, ci) => {
          // a different sequence of transfers for every client
          let seed = ci * 7919 + 13
          const next = (n: number) => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff
            return seed % n
          }
          for (let i = 0; i < TRANSFERS; i++) {
            const from = 1 + next(ACCOUNTS)
            let to = 1 + next(ACCOUNTS)
            if (to === from) to = 1 + (to % ACCOUNTS)
            const amount = 1 + next(60)
            await c.query('BEGIN')
            try {
              // rows are locked in the order of their id: no deadlocks
              await c.query(
                'SELECT id FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE',
                [from, to],
              )
              await c.query(
                'UPDATE accounts SET balance = balance - $2 WHERE id = $1',
                [from, amount],
              )
              await c.query(
                'UPDATE accounts SET balance = balance + $2 WHERE id = $1',
                [to, amount],
              )
              await c.query('COMMIT')
              committed++
            } catch (e: any) {
              // not enough money: the CHECK constraint refuses the transfer
              expect(e.code).toBe('23514')
              await c.query('ROLLBACK')
              rolledBack++
            }
          }
        }),
      )
      expect(committed + rolledBack).toBe(CLIENTS * TRANSFERS)
      expect(committed).toBeGreaterThan(0)

      const res = await admin.query(
        'SELECT sum(balance)::int AS total, min(balance) AS low FROM accounts',
      )
      expect(res.rows[0].total).toBe(ACCOUNTS * 100)
      expect(res.rows[0].low).toBeGreaterThanOrEqual(0)
    })
  }, 120_000)

  it('does not show a transaction its own snapshot changing', async () => {
    await withClients(2, async ([reader, writer]) => {
      await writer.query('CREATE TABLE snap_t (v INT)')
      await writer.query('INSERT INTO snap_t VALUES (1)')

      await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
      const before = await reader.query('SELECT count(*)::int AS n FROM snap_t')
      expect(before.rows[0].n).toBe(1)

      // committed by another backend while the reader's transaction is open
      await writer.query('INSERT INTO snap_t VALUES (2), (3)')

      const during = await reader.query('SELECT count(*)::int AS n FROM snap_t')
      expect(during.rows[0].n).toBe(1)
      await reader.query('COMMIT')

      const after = await reader.query('SELECT count(*)::int AS n FROM snap_t')
      expect(after.rows[0].n).toBe(3)
    })
  })

  it('makes one of two conflicting serializable transactions fail', async () => {
    await withClients(2, async ([a, b]) => {
      await a.query('CREATE TABLE ser_t (k TEXT PRIMARY KEY, v INT)')
      await a.query(`INSERT INTO ser_t VALUES ('x', 1), ('y', 1)`)

      // each reads what the other one writes (write skew)
      await a.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
      await b.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
      await a.query(`SELECT v FROM ser_t WHERE k = 'x'`)
      await b.query(`SELECT v FROM ser_t WHERE k = 'y'`)
      await a.query(`UPDATE ser_t SET v = v + 1 WHERE k = 'y'`)
      await b.query(`UPDATE ser_t SET v = v + 1 WHERE k = 'x'`)

      const outcome = await Promise.allSettled([
        a.query('COMMIT'),
        b.query('COMMIT'),
      ])
      const failed = outcome.filter((o) => o.status === 'rejected')
      expect(failed).toHaveLength(1)
      // serialization_failure
      expect((failed[0] as PromiseRejectedResult).reason.code).toBe('40001')
      await a.query('ROLLBACK')
      await b.query('ROLLBACK')
    })
  })

  it('detects a deadlock between two clients', async () => {
    await withClients(2, async ([a, b]) => {
      await a.query('CREATE TABLE dead_t (id INT PRIMARY KEY, v INT)')
      await a.query('INSERT INTO dead_t VALUES (1, 0), (2, 0)')
      await a.query('BEGIN')
      await b.query('BEGIN')
      await a.query('UPDATE dead_t SET v = 1 WHERE id = 1')
      await b.query('UPDATE dead_t SET v = 2 WHERE id = 2')

      // each one now wants the row of the other
      const outcome = await Promise.allSettled([
        a.query('UPDATE dead_t SET v = 1 WHERE id = 2'),
        b.query('UPDATE dead_t SET v = 2 WHERE id = 1'),
      ])
      const failed = outcome.filter((o) => o.status === 'rejected')
      expect(failed).toHaveLength(1)
      // deadlock_detected
      expect((failed[0] as PromiseRejectedResult).reason.code).toBe('40P01')
      await a.query('ROLLBACK')
      await b.query('ROLLBACK')
    })
  }, 30_000)

  it('cancels a query that only computes, on request of its client', async () => {
    const client = await connect()
    const started = performance.now()
    const query = client.query({
      // a long loop without waits or I/O
      text: 'SELECT count(*) FROM generate_series(1, 2000000000)',
      query_timeout: 0,
    })
    await new Promise((resolve) => setTimeout(resolve, 300))

    // a cancel request, as libpq sends it: on a connection of its own
    const pid = (client as any).processID
    const secret = (client as any).secretKey
    const canceller = new Client({ connectionString })
    ;(canceller as any).connection.on('connect', () => {
      ;(canceller as any).connection.cancel(pid, secret)
    })
    ;(canceller as any).connection.connect(
      (canceller as any).port,
      (canceller as any).host,
    )
    ;(canceller as any).connection.on('error', () => {})

    await expect(query).rejects.toThrow(
      'canceling statement due to user request',
    )
    expect(performance.now() - started).toBeLessThan(10_000)

    // the session goes on
    const res = await client.query('SELECT 1 AS one')
    expect(res.rows).toEqual([{ one: 1 }])
    await client.end()
  }, 60_000)

  it('stops a statement at its statement_timeout', async () => {
    const client = await connect()
    await client.query(`SET statement_timeout = '300ms'`)
    const started = performance.now()
    await expect(
      client.query('SELECT count(*) FROM generate_series(1, 2000000000)'),
    ).rejects.toThrow('canceling statement due to statement timeout')
    expect(performance.now() - started).toBeLessThan(5_000)
    await client.end()
  }, 30_000)
})
