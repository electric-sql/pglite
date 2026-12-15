import { createServer, type Server, type Socket } from 'net'
import type {
  WorkerConnection,
  WorkerPostmaster,
} from '@electric-sql/pglite/multiproc'

/**
 * How many clients can be connected at once by default.
 *
 * Every connection is a Postgres backend process, and the processes of a
 * multi-process PGlite share a memory with room for a fixed number of them
 * (see `maxProcesses` of the postmaster); the postmaster, the background
 * processes and the workers of parallel queries take their part.
 */
export const DEFAULT_MAX_CONNECTIONS = 16

export interface PGLiteSocketMultiServerOptions {
  /** The postmaster the clients connect to */
  postmaster: WorkerPostmaster
  /** The port to listen on (default: 5432) */
  port?: number
  /** The host to bind to (default: 127.0.0.1) */
  host?: string
  /** Unix socket path to bind to. Takes precedence over host:port */
  path?: string
  /** Connections beyond this number are refused */
  maxConnections?: number
  /** Print what goes through the connections */
  inspect?: boolean
  debug?: boolean
}

/**
 * A network server for a multi-process PGlite.
 *
 * Every client that connects gets a Postgres backend process of its own,
 * running in a worker, exactly as with a real Postgres server. The server
 * does nothing with the protocol: it hands the client's bytes to the backend
 * and the backend's bytes to the client. Startup, authentication, the
 * choice of user and database, transactions, COPY, notifications and
 * cancellation are all handled by Postgres itself, and the clients really
 * run at the same time.
 *
 * Events: 'listening', 'connection', 'error', 'close'
 */
export class PGLiteSocketMultiServer extends EventTarget {
  readonly postmaster: WorkerPostmaster
  private server: Server | null = null
  private port?: number
  private host?: string
  private path?: string
  private maxConnections: number
  private inspect: boolean
  private debug: boolean
  private active = false
  private clients = new Map<Socket, WorkerConnection | null>()
  private nextClientId = 1

  constructor(options: PGLiteSocketMultiServerOptions) {
    super()
    this.postmaster = options.postmaster
    if (options.path) {
      this.path = options.path
    } else {
      // an ephemeral port (0) is allowed: see getServerConn()
      this.port = options.port ?? 5432
      this.host = options.host ?? '127.0.0.1'
    }
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS
    this.inspect = options.inspect ?? false
    this.debug = options.debug ?? false
  }

  private log(message: string, ...args: any[]) {
    if (this.debug) {
      console.log(`[PGLiteSocketMultiServer] ${message}`, ...args)
    }
  }

  /** Start listening */
  async start(): Promise<void> {
    if (this.server) {
      throw new Error('Socket server already started')
    }
    this.active = true
    this.server = createServer((socket) => {
      void this.handleConnection(socket)
    })

    return new Promise<void>((resolve, reject) => {
      const server = this.server!
      server.once('error', (err) => {
        this.dispatchEvent(new CustomEvent('error', { detail: err }))
        reject(err)
      })
      const onListening = () => {
        const address = server.address()
        if (address && typeof address === 'object') {
          this.port = address.port
        }
        this.log(`listening on ${this.getServerConn()}`)
        this.dispatchEvent(
          new CustomEvent('listening', {
            detail: this.path
              ? { path: this.path }
              : { port: this.port, host: this.host },
          }),
        )
        resolve()
      }
      if (this.path) {
        server.listen(this.path, onListening)
      } else {
        server.listen(this.port, this.host, onListening)
      }
    })
  }

  /** `host:port`, or the Unix socket path */
  getServerConn(): string {
    if (this.path) return this.path
    return `${this.host}:${this.port}`
  }

  /** The number of clients connected */
  get connectionCount(): number {
    return this.clients.size
  }

  /**
   * Stop listening and disconnect the clients. Their backends exit.
   * The postmaster is left running: it belongs to the caller.
   */
  async stop(): Promise<void> {
    this.active = false
    const server = this.server
    if (!server) return
    this.server = null

    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    const backendsGone: Promise<void>[] = []
    for (const [socket, connection] of this.clients) {
      socket.destroy()
      if (connection && !connection.closed) {
        backendsGone.push(connection.close().catch(() => {}))
      }
    }
    await Promise.all(backendsGone)
    await closed
    this.log('stopped')
    this.dispatchEvent(new CustomEvent('close'))
  }

  /** A client connected: give it a backend and connect the two */
  private async handleConnection(socket: Socket): Promise<void> {
    const id = this.nextClientId++
    const who = `${socket.remoteAddress ?? 'unix'}:${socket.remotePort ?? ''}`

    if (!this.active || this.clients.size >= this.maxConnections) {
      this.log(`#${id} refused (${this.clients.size} connected): ${who}`)
      socket.destroy()
      return
    }

    // as Postgres does for its sockets: without it the end of a result waits
    // for the client's delayed ACK (40 ms)
    socket.setNoDelay(true)
    // nothing is read from the client before its backend is there
    socket.pause()
    this.clients.set(socket, null)
    socket.on('error', (err) => this.log(`#${id} socket error`, err.message))

    let connection: WorkerConnection
    try {
      connection = await this.postmaster.createConnection()
    } catch (err) {
      this.log(`#${id} no backend`, err)
      this.clients.delete(socket)
      socket.destroy()
      this.dispatchEvent(new CustomEvent('error', { detail: err }))
      return
    }
    if (socket.destroyed) {
      // the client left while its backend was starting
      this.clients.delete(socket)
      void connection.close()
      return
    }
    this.clients.set(socket, connection)
    this.log(`#${id} connected: ${who}, backend pid ${connection.backendPid}`)
    this.dispatchEvent(
      new CustomEvent('connection', {
        detail: {
          clientAddress: socket.remoteAddress,
          clientPort: socket.remotePort,
          backendPid: connection.backendPid,
        },
      }),
    )

    // backend -> client
    connection.onData((data) => {
      this.inspectData(id, 'outgoing', data)
      if (!socket.destroyed) socket.write(data)
    })
    // the backend exited (the client said goodbye, or the server shut down)
    connection.onClose(() => {
      this.log(`#${id} backend gone`)
      this.clients.delete(socket)
      if (!socket.destroyed) socket.end()
    })

    // client -> backend
    socket.on('data', (data) => {
      this.inspectData(id, 'incoming', data)
      if (!connection.closed) {
        try {
          connection.write(data)
        } catch (err) {
          this.log(`#${id} write to backend failed`, err)
          socket.destroy()
        }
      }
    })
    // the client is gone: its backend reads an end of file and exits
    socket.on('close', () => {
      this.log(`#${id} disconnected`)
      if (!connection.closed) {
        void connection.close()
      } else {
        this.clients.delete(socket)
      }
    })

    socket.resume()
  }

  private inspectData(
    id: number,
    direction: 'incoming' | 'outgoing',
    data: Uint8Array,
  ) {
    if (!this.inspect) return
    console.log('-'.repeat(75))
    console.log(
      `#${id} ${direction === 'incoming' ? '-> incoming' : '<- outgoing'} ${data.length} bytes`,
    )
    for (let offset = 0; offset < data.length; offset += 16) {
      const chunk = data.subarray(offset, offset + 16)
      const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, '0'))
      const ascii = Array.from(chunk, (b) =>
        b >= 32 && b <= 126 ? String.fromCharCode(b) : '.',
      ).join('')
      console.log(
        `${offset.toString(16).padStart(8, '0')}  ${hex.join(' ').padEnd(47)}  ${ascii}`,
      )
    }
  }
}
