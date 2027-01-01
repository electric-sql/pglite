import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '../src'
import { NotificationScanner } from '../src/notifications'

function waitForNotification(
  client: Client,
  timeout = 2000,
): Promise<{ channel: string; payload?: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off('notification', onNotification)
      reject(new Error('Notification timeout'))
    }, timeout)
    const onNotification = (msg: { channel: string; payload?: string }) => {
      clearTimeout(timer)
      resolve(msg)
    }
    client.once('notification', onNotification)
  })
}

describe('LISTEN/NOTIFY across socket clients', () => {
  let db: PGlite
  let server: PGLiteSocketServer

  const portOf = (s: PGLiteSocketServer) =>
    Number(s.getServerConn().split(':').at(-1))

  const newClient = (s: PGLiteSocketServer) => {
    const client = new Client({
      host: '127.0.0.1',
      port: portOf(s),
      user: 'postgres',
      database: 'postgres',
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
    })
    client.on('error', () => {})
    return client
  }

  beforeEach(async () => {
    db = await PGlite.create()
    server = new PGLiteSocketServer({
      db,
      host: '127.0.0.1',
      port: 0,
      maxConnections: 10,
    })
    await server.start()
  })

  afterEach(async () => {
    await server.stop()
    await db.close()
  })

  it("lets a listener hear another client's NOTIFY", async () => {
    const listener = newClient(server)
    const writer = newClient(server)
    await listener.connect()
    await writer.connect()

    const received = waitForNotification(listener)
    await listener.query('LISTEN test')
    const notifyResult = await writer.query("NOTIFY test, 'hello'")
    expect(notifyResult.command).toBe('NOTIFY')

    const msg = await received
    expect(msg.channel).toBe('test')
    expect(msg.payload).toBe('hello')

    await listener.end()
    await writer.end()
  })

  it('lets a listener hear its own NOTIFY exactly once', async () => {
    const listener = newClient(server)
    await listener.connect()

    const payloads: string[] = []
    listener.on('notification', (msg) => {
      payloads.push(msg.payload || '')
    })

    await listener.query('LISTEN test')
    await listener.query("NOTIFY test, 'once'")
    await new Promise((resolve) => setTimeout(resolve, 200))

    expect(payloads).toEqual(['once'])
    await listener.end()
  })

  it('keeps a large result intact when it arrives with a NOTIFY', async () => {
    const listener = newClient(server)
    const writer = newClient(server)
    await listener.connect()
    await writer.connect()

    await writer.query(`
      CREATE FUNCTION notify_and_big() RETURNS text AS $$
      BEGIN
        PERFORM pg_notify('big', 'payload');
        RETURN repeat('x', 100000);
      END;
      $$ LANGUAGE plpgsql
    `)

    const received = waitForNotification(listener)
    await listener.query('LISTEN big')
    const result = await writer.query<{ data: string }>(
      'SELECT notify_and_big() AS data',
    )
    expect(result.rows[0].data).toBe('x'.repeat(100000))

    const msg = await received
    expect(msg.channel).toBe('big')
    expect(msg.payload).toBe('payload')

    await listener.end()
    await writer.end()
  })
})

describe('NotificationScanner', () => {
  it('finds a notification wherever the stream is split', () => {
    const message = (type: string, body: string) => {
      const header = Buffer.from(`${type}0000`)
      header.writeUInt32BE(4 + body.length, 1)
      return Buffer.concat([header, Buffer.from(body)])
    }
    const notification = message('A', 'pid!test\0hello\0')
    const stream = Buffer.concat([
      message('D', 'A row with A in it'),
      notification,
      message('Z', 'I'),
      notification,
    ])

    for (let size = 1; size <= stream.length; size++) {
      const scanner = new NotificationScanner()
      const found: Buffer[] = []
      for (let i = 0; i < stream.length; i += size) {
        found.push(...scanner.scan(stream.subarray(i, i + size)))
      }
      expect(found).toEqual([notification, notification])
    }
  })
})
