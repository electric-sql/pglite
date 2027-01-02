import { describe, it } from 'vitest'
import { createConnection } from 'node:net'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '../src'

describe('stop() while a client is connecting', () => {
  it('resolves when the client has already sent data', async () => {
    const db = await PGlite.create()
    const server = new PGLiteSocketServer({
      db,
      host: '127.0.0.1',
      port: 0,
    })
    await server.start()

    // Stop in the event-loop turn in which the server accepts the
    // connection. handleConnection() is still queued with setImmediate, and
    // finds the server inactive when it runs.
    const stopped = new Promise<void>((resolve, reject) => {
      server['server']!.on('connection', () => {
        server.stop().then(resolve, reject)
      })
    })

    const client = createConnection({
      host: '127.0.0.1',
      port: Number(server.getServerConn().split(':').at(-1)),
    })
    // The server may reset the connection
    client.on('error', () => {})
    client.write('any bytes, such as a startup message')

    // Times out if stop() never resolves
    await stopped
    client.destroy()
    await db.close()
  }, 5000)
})
