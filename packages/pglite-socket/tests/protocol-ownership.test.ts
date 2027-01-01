import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import { createConnection, type Socket } from 'node:net'
import { Parser, serialize } from '@electric-sql/pg-protocol'
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '../src'

describe('socket protocol ownership', () => {
  let db: PGlite
  let server: PGLiteSocketServer
  let a: Client
  let b: Client
  let resume: () => void

  const waitForQueuedPeer = () =>
    vi.waitFor(() => expect(server.getStats().queuedQueries).toBe(1), {
      timeout: 5000,
    })

  const createClient = () =>
    new Client({
      host: '127.0.0.1',
      port: Number(server.getServerConn().split(':').at(-1)),
      user: 'postgres',
      database: 'postgres',
      query_timeout: 5000,
      connectionTimeoutMillis: 5000,
    })

  beforeEach(async () => {
    db = await PGlite.create()
    server = new PGLiteSocketServer({ db, port: 0, maxConnections: 2 })
    await server.start()
    a = createClient()
    b = createClient()
    await b.connect()
  })

  afterEach(async () => {
    resume?.()
    await Promise.all([a.end(), b.end()])
    await server.stop()
    await db.close()
  })

  // Hold A in flight until B has actually enqueued its first message.
  function pauseMessage(type = 'P') {
    const gate = new Promise<void>((resolve) => (resume = resolve))
    const exec = db.execProtocolRawStream.bind(db)
    return new Promise<void>((started) => {
      const spy = vi
        .spyOn(db, 'execProtocolRawStream')
        .mockImplementation(async (message, options) => {
          if (message[0] === type.charCodeAt(0)) {
            spy.mockRestore()
            started()
            await gate
          }
          await exec(message, options)
        })
    })
  }

  it("does not replace another socket's unnamed statement before Bind", async () => {
    await a.connect()
    const started = pauseMessage()
    const first = a.query('SELECT $1::int + 10 AS n', [1])
    await started
    const second = b.query('SELECT $1::int + 20 AS n', [2])
    const results = Promise.all([first, second])
    await waitForQueuedPeer()
    resume()
    const [ra, rb] = await results
    expect(ra.rows).toEqual([{ n: 11 }])
    expect(rb.rows).toEqual([{ n: 22 }])
  })

  it.each(['failing Parse', 'unfinished INSERT'])(
    'recovers after disconnect during %s before Sync',
    async (scenario) => {
      await a.connect()
      await a.query('CREATE TABLE inserted (n int)')
      const failing = scenario === 'failing Parse'
      if (failing) await a.query('BEGIN')
      const started = pauseMessage(failing ? 'P' : 'E')
      const first = expect(
        a.query(failing ? 'INVALID $1' : 'INSERT INTO inserted VALUES ($1)', [
          1,
        ]),
      ).rejects.toThrow()
      await started
      const second = b.query('SELECT count(*)::int AS n FROM inserted')
      await waitForQueuedPeer()
      // node-postgres destroys the stream (no Terminate) with a query in flight.
      await a.end()
      await first
      await vi.waitFor(() =>
        expect(server.getStats().activeConnections).toBe(1),
      )
      resume()
      expect((await second).rows).toEqual([{ n: 0 }])
    },
  )

  it('releases on a simple Query mid-exchange only if the backend answered it', async () => {
    await a.connect()
    const { connection } = a as Client & { connection: { stream: Socket } }
    // Send Parse followed by a simple Query instead of Sync.
    connection.stream.write(serialize.parse({ text: 'SELECT 1' }))
    expect((await a.query('SELECT 11 AS n')).rows).toEqual([{ n: 11 }])
    expect((await b.query('SELECT 22 AS n')).rows).toEqual([{ n: 22 }])

    connection.stream.write(serialize.parse({ text: 'INVALID' }))
    await expect(a.query('SELECT 11 AS n')).rejects.toMatchObject({
      code: '42601',
    })
    const second = b.query('SELECT 22 AS n')
    await waitForQueuedPeer()
    connection.stream.write(serialize.sync())
    expect((await second).rows).toEqual([{ n: 22 }])
  })

  it('releases after a fast-path FunctionCall completes an extended exchange', async () => {
    // pg doesn't send FunctionCall frames. Call current_database() with no
    // arguments and text result format on the wire.
    const { rows } = await b.query(
      "SELECT 'pg_catalog.current_database()'::regprocedure::oid AS oid",
    )
    const call = Buffer.alloc(15)
    call.write('F')
    call.writeInt32BE(call.length - 1, 1)
    call.writeUInt32BE(rows[0].oid, 5)
    const socket = createConnection(
      Number(server.getServerConn().split(':').at(-1)),
      '127.0.0.1',
    )
    try {
      const parser = new Parser()
      socket.on('data', (data) =>
        parser.parse(data, (msg) => {
          if (msg.name === 'readyForQuery') socket.emit('pg:ready')
        }),
      )
      const exchange = async (...frames: Uint8Array[]) => {
        const ready = once(socket, 'pg:ready', {
          signal: AbortSignal.timeout(5000),
        })
        socket.write(Buffer.concat(frames))
        await ready
      }
      await exchange(
        serialize.startup({ user: 'postgres', database: 'postgres' }),
      )
      await exchange(serialize.parse({ text: 'SELECT 1' }), call)
      expect((await b.query('SELECT 22 AS n')).rows).toEqual([{ n: 22 }])
    } finally {
      socket.destroy()
    }
  })

  it('keeps a transaction pinned across successful and failed Syncs', async () => {
    await a.connect()
    await a.query('CREATE TABLE inserted (n int)')
    await a.query('BEGIN')
    await a.query('INSERT INTO inserted VALUES ($1)', [1])
    const second = b.query('SELECT count(*)::int AS n FROM inserted')
    await waitForQueuedPeer()
    await expect(a.query('SELECT 1 / $1::int', [0])).rejects.toMatchObject({
      code: '22012',
    })
    await a.query('ROLLBACK')
    expect((await second).rows).toEqual([{ n: 0 }])
  })

  it('resumes a waiting client after an internal execution exception', async () => {
    await a.connect()
    await a.query('BEGIN')
    const second = b.query('SELECT $1::int AS n', [42])
    await waitForQueuedPeer()

    // Unlike an SQL error, a thrown exception produces no ReadyForQuery.
    const disconnected = once(a, 'error')
    vi.spyOn(db, 'execProtocolRawStream').mockRejectedValueOnce(
      new Error('execution interrupted'),
    )
    await expect(a.query('SELECT 1')).rejects.toThrow(/connection terminated/i)
    await disconnected
    expect((await second).rows).toEqual([{ n: 42 }])
    expect(db.isInTransaction()).toBe(false)
  })

  it('rejects waiting work if owner cleanup fails', async () => {
    await a.connect()
    await a.query('BEGIN')
    const disconnected = once(b, 'error')
    const second = expect(b.query('SELECT 42')).rejects.toThrow(
      /connection terminated/i,
    )
    await waitForQueuedPeer()
    vi.spyOn(db, 'execProtocol').mockRejectedValueOnce(
      new Error('rollback failed'),
    )
    await a.end()
    await Promise.all([second, disconnected])
    // New work must not silently join the abandoned transaction either.
    const next = createClient()
    try {
      await expect(next.connect()).rejects.toThrow(/connection terminated/i)
    } finally {
      await next.end()
    }
  })

  it('rolls back on Terminate before handing the backend to the next socket', async () => {
    await a.connect()
    await a.query('CREATE TABLE inserted (n int)')
    await a.query('BEGIN; INSERT INTO inserted VALUES (1)')
    const second = b.query('SELECT count(*)::int AS n FROM inserted')
    await waitForQueuedPeer()
    // Exercise Terminate independently of the later TCP close.
    const { connection } = a as Client & { connection: { stream: Socket } }
    connection.stream.write(serialize.end())
    expect((await second).rows).toEqual([{ n: 0 }])
  })
})
