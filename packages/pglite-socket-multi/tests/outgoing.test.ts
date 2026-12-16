import { describe, it, expect, beforeAll, afterAll } from 'vitest'
// @ts-ignore no type declarations in this workspace
import pg from 'pg'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { WorkerPostmaster } from '@electric-sql/pglite/multiproc'
import { PGLiteSocketMultiServer } from '../src'

const { Client } = pg

/**
 * Connections that a Postgres process opens itself, with libpq: dblink,
 * postgres_fdw, a subscription. The other server here is this same server,
 * reached in the two ways there are:
 * - over its Unix-domain socket, which only exists inside multi-process
 *   PGlite, and
 * - over TCP, through a real socket of the main thread to the port of the
 *   socket server, as any other host would be reached.
 */
describe('outgoing connections', () => {
  let dataDir: string
  let postmaster: WorkerPostmaster
  let server: PGLiteSocketMultiServer
  let client: any
  let tcp: string

  const connect = async (database = 'postgres') => {
    const c = new Client({
      connectionString: `postgresql://postgres:postgres@${server.getServerConn()}/${database}`,
    })
    await c.connect()
    return c
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-socket-multi-'))
    postmaster = await WorkerPostmaster.create(dataDir, {
      startParams: ['-c', 'wal_level=logical'],
    })
    server = new PGLiteSocketMultiServer({ postmaster, port: 0 })
    await server.start()
    const [host, port] = server.getServerConn().split(':')
    tcp = `host=${host} port=${port} user=postgres`
    client = await connect()
    await client.query('CREATE EXTENSION dblink')
    await client.query('CREATE EXTENSION postgres_fdw')
    await client.query('CREATE TABLE items (id INT PRIMARY KEY, v TEXT)')
    await client.query(
      `INSERT INTO items SELECT g, 'item ' || g FROM generate_series(1, 100) g`,
    )
  }, 120_000)

  afterAll(async () => {
    await client?.end()
    await server?.stop()
    await postmaster?.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }, 60_000)

  it('connects to its own server over the Unix-domain socket', async () => {
    // no host: libpq goes to the socket of the server, as natively
    const res = await client.query(
      `SELECT * FROM dblink('dbname=postgres', 'SELECT count(*), pg_backend_pid() FROM items')
         AS t(n BIGINT, pid INT)`,
    )
    expect(res.rows[0].n).toBe('100')
    // served by another backend
    const me = await client.query('SELECT pg_backend_pid() AS pid')
    expect(res.rows[0].pid).not.toBe(me.rows[0].pid)
  })

  it('connects over TCP', async () => {
    const res = await client.query(
      `SELECT * FROM dblink($1, 'SELECT count(*) FROM items') AS t(n BIGINT)`,
      [`${tcp} dbname=postgres`],
    )
    expect(res.rows[0].n).toBe('100')
  })

  it('carries more than its buffers hold, in both directions', async () => {
    // 4 MB each way through rings of 64 kB
    const res = await client.query(
      `SELECT count(*) AS n, sum(length(v)) AS bytes FROM dblink($1,
         'SELECT v FROM (SELECT ''' || repeat('q', 2000000) || '''::text AS big) b,
                 LATERAL (SELECT repeat(md5(g::text), 128) AS v FROM generate_series(1, 1000) g) s
           WHERE length(big) = 2000000') AS t(v TEXT)`,
      [`${tcp} dbname=postgres`],
    )
    expect(res.rows[0]).toEqual({ n: '1000', bytes: '4096000' })
  })

  it('reports a connection that is refused', async () => {
    // a port nothing listens on: the one of a server that was just closed
    const unused = await new Promise<number>((resolve) => {
      const s = net.createServer()
      s.listen(0, '127.0.0.1', () => {
        const { port } = s.address() as net.AddressInfo
        s.close(() => resolve(port))
      })
    })
    await expect(
      client.query(`SELECT * FROM dblink($1, 'SELECT 1') AS t(n INT)`, [
        `host=127.0.0.1 port=${unused} dbname=postgres user=postgres`,
      ]),
    ).rejects.toMatchObject({
      message: 'could not establish connection',
      detail: expect.stringContaining('Connection refused'),
    })
    // and to a Unix-domain socket that is not the one of this server
    await expect(
      client.query(
        `SELECT * FROM dblink('host=/nowhere dbname=postgres', 'SELECT 1') AS t(n INT)`,
      ),
    ).rejects.toMatchObject({ message: 'could not establish connection' })
  })

  it('gives its connections back', async () => {
    // more connections, one after the other, than the kernel has at once
    for (const conninfo of ['dbname=postgres', `${tcp} dbname=postgres`]) {
      const res = await client.query(
        `SELECT count(*) AS n FROM generate_series(1, 80) g,
           LATERAL dblink($1, 'SELECT ' || g) AS t(n INT)`,
        [conninfo],
      )
      expect(res.rows[0].n).toBe('80')
    }
  }, 60_000)

  it('reads and writes a foreign table with postgres_fdw', async () => {
    const [host, port] = server.getServerConn().split(':')
    await client.query(
      `CREATE SERVER self FOREIGN DATA WRAPPER postgres_fdw
         OPTIONS (host '${host}', port '${port}', dbname 'postgres')`,
    )
    await client.query(
      `CREATE USER MAPPING FOR CURRENT_USER SERVER self OPTIONS (user 'postgres')`,
    )
    await client.query(
      `CREATE FOREIGN TABLE items_remote (id INT, v TEXT) SERVER self OPTIONS (table_name 'items')`,
    )
    await client.query(`UPDATE items_remote SET v = 'changed' WHERE id <= 10`)
    await client.query(`INSERT INTO items_remote VALUES (101, 'new')`)
    const res = await client.query(
      `SELECT count(*) AS n, count(*) FILTER (WHERE v = 'changed') AS changed FROM items`,
    )
    expect(res.rows[0]).toEqual({ n: '101', changed: '10' })
  })

  it('replicates a table to a subscription over TCP', async () => {
    // Publisher and subscriber are two databases of this server. The slot
    // is made first: CREATE SUBSCRIPTION would wait for itself otherwise.
    await client.query('CREATE DATABASE replica')
    await client.query(
      `CREATE TABLE events (id INT PRIMARY KEY, v TEXT);
       INSERT INTO events SELECT g, 'before ' || g FROM generate_series(1, 500) g;
       CREATE PUBLICATION events_pub FOR TABLE events`,
    )
    await client.query(
      `SELECT pg_create_logical_replication_slot('events_sub', 'pgoutput')`,
    )
    const replica = await connect('replica')
    try {
      await replica.query('CREATE TABLE events (id INT PRIMARY KEY, v TEXT)')
      await replica.query(
        `CREATE SUBSCRIPTION events_sub CONNECTION '${tcp} dbname=postgres'
           PUBLICATION events_pub WITH (create_slot = false)`,
      )
      const waitFor = async (expected: string) => {
        let seen = ''
        for (let i = 0; i < 300 && seen !== expected; i++) {
          const res = await replica.query(
            `SELECT count(*) || ' ' || count(*) FILTER (WHERE v = 'updated') AS s FROM events`,
          )
          seen = res.rows[0].s
          if (seen !== expected)
            await new Promise((resolve) => setTimeout(resolve, 100))
        }
        expect(seen).toBe(expected)
      }
      // the rows that were there
      await waitFor('500 0')
      // and what changes afterwards
      await client.query(
        `INSERT INTO events SELECT g, 'after ' || g FROM generate_series(501, 20000) g;
         UPDATE events SET v = 'updated' WHERE id <= 50;
         DELETE FROM events WHERE id BETWEEN 51 AND 60`,
      )
      await waitFor('19990 50')
      await replica.query('ALTER SUBSCRIPTION events_sub DISABLE')
      await replica.query(
        'ALTER SUBSCRIPTION events_sub SET (slot_name = NONE)',
      )
      await replica.query('DROP SUBSCRIPTION events_sub')
    } finally {
      await replica.end()
    }
  }, 120_000)
})
