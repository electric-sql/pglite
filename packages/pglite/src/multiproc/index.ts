/**
 * Multi-process PGlite (Node.js): a Postgres server with a postmaster,
 * where every session has a backend process of its own.
 *
 *   const postmaster = await WorkerPostmaster.create('./pgdata')
 *   const a = await postmaster.createSession()   // a backend, in its worker
 *   const b = await postmaster.createSession()   // another one
 *   await a.query('select 1')
 *   await postmaster.close()
 *
 * Every Postgres process (postmaster, backends, checkpointer, parallel
 * workers...) runs in a worker thread of its own (worker.ts), and all of
 * them live in one shared WebAssembly.Memory. What an operating system
 * does for processes is done in that memory by C code, see
 * postgres-pglite/pglite/src/pglitec/pglitec_multi.h and kernel.ts. The main
 * thread starts and stops the workers and is the client of the sessions.
 *
 * Limits to know about:
 * - Node.js only. The database lives in a directory on disk, or in memory
 *   (`memory://`, see SharedMemFS).
 * - The number of processes is bounded by the memory: by default a few
 *   dozen, of which Postgres needs about six for itself (`maxProcesses`).
 * - A backend has a fixed amount of memory (`backendMemory`, 128 MB by
 *   default).
 */
import * as wt from 'node:worker_threads'
import * as net from 'node:net'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { constants as osConstants } from 'node:os'
import { Mutex } from 'async-mutex'
import { Parser as ProtocolParser, serialize } from '@electric-sql/pg-protocol'
import {
  BackendMessage,
  BackendKeyDataMessage,
  DatabaseError,
  NoticeMessage,
  NotificationResponseMessage,
} from '@electric-sql/pg-protocol/messages'
import { pglUtils } from '@electric-sql/pglite-utils'
import { BasePGlite } from '../base.js'
import { PGlite } from '../pglite.js'
import type {
  DebugLevel,
  ExecProtocolOptions,
  ExecProtocolResult,
  Transaction,
} from '../interface.js'
import {
  ClientPipe,
  Kernel,
  CONNECT_OK,
  CONNECT_REFUSED,
  CONNECT_TIMEDOUT,
  CONNECT_HOSTUNREACH,
  CONNECT_NETUNREACH,
  CONNECT_FAILED,
  createMemory,
  maxProcesses,
  memoryLayout,
  SIGABRT,
  SIGINT,
  SIGKILL,
  type MemoryLayout,
  type MemoryOptions,
} from './kernel.js'
import { SharedMemFS } from '../fs/shared-memfs/index.js'
import { prepareRuntimeDir } from './runtimeDir.js'
import {
  PGDATA,
  PGROOT,
  type LaunchDescriptor,
  type WorkerRequest,
} from './shared.js'

export type { MemoryOptions } from './kernel.js'

export interface WorkerPostmasterOptions extends MemoryOptions {
  /**
   * With `memory://`: where the files of the database are, to keep them after
   * the server is closed or to start from an existing database. Default: a
   * new SharedMemFS.
   */
  fs?: SharedMemFS
  /** 0: quiet, 1 and more: the log of the server goes to the console */
  debug?: DebugLevel
  /** Database of the sessions. Default: postgres */
  database?: string
  /** User of the sessions. Default: postgres */
  username?: string
  /**
   * Command line arguments of the postmaster, added after the default ones
   * (`WorkerPostmaster.defaultStartParams`): for example
   * `['-c', 'max_connections=10']`.
   */
  startParams?: string[]
  /** Called with every line the server logs */
  onLog?: (line: string) => void
  /**
   * Directory where the files of the installation are unpacked. Default: a
   * directory under the temporary directory of the system, shared by all
   * servers of this version of PGlite.
   */
  runtimeDir?: string
  /**
   * More directories of the host that the server sees, as
   * `{ '/path/in/the/server': '/path/on/the/host' }`.
   */
  hostMounts?: Record<string, string>
}

interface ProcessHandle {
  slot: number
  worker: wt.Worker
  /** SIGKILL was sent: its end is a death by that signal */
  killed: boolean
  alarm?: NodeJS.Timeout
  gone: Promise<void>
}

/** A channel is a session or a raw connection */
interface Channel {
  /** @internal the server is gone, or the connection could not be made */
  _abort(reason: Error): void
  close(): Promise<void>
}

// An abstract Unix-domain socket address: no file, it only exists in the
// kernel of multi-process PGlite.
const SOCKET_DIR = '@pglite'
// call stack of the thread of a process, see #spawn
const WORKER_STACK_MB = 64
// how long processes get to exit by themselves once the postmaster is gone
const ORPHAN_GRACE_MS = 5_000

export class WorkerPostmaster implements AsyncDisposable {
  /**
   * What the postmaster is started with, before `options.startParams`.
   * Chosen for the environment: few processes, shared memory of a fixed
   * size, no network.
   */
  static readonly defaultStartParams = [
    // clients are the sessions of this object; a socket that is neither
    // on the network nor in the file system
    ...['-c', 'listen_addresses='],
    ...['-c', `unix_socket_directories=${SOCKET_DIR}`],
    // all shared memory comes from one region of the common memory
    ...['-c', 'shared_memory_type=sysv'],
    ...['-c', 'dynamic_shared_memory_type=sysv'],
    ...['-c', 'min_dynamic_shared_memory=16MB'],
    // every process takes a part of the memory: keep them few
    ...['-c', 'io_method=sync'],
    ...['-c', 'max_connections=24'],
    ...['-c', 'autovacuum_max_workers=1'],
    ...['-c', 'autovacuum_worker_slots=2'],
    ...['-c', 'max_wal_senders=4'],
    // Recursion uses little of the stack in the memory of the process
    // (most of a frame lives on the call stack of the thread), and much
    // more of its heap. With the usual 2MB, a runaway recursion runs out
    // of the memory of the process long before it is stopped.
    ...['-c', 'max_stack_depth=256kB'],
    ...['-c', 'log_checkpoints=off'],
  ]

  /** Added to them if the database is in memory */
  static readonly memoryStartParams = [
    // there is nothing to sync to
    ...['-c', 'fsync=off'],
    // WAL takes memory: keep less of it
    ...['-c', 'min_wal_size=32MB'],
    ...['-c', 'max_wal_size=128MB'],
  ]

  readonly dataDir: string
  /** The files of the database, if it is in memory */
  readonly fs: SharedMemFS | undefined
  readonly debug: DebugLevel
  readonly layout: MemoryLayout
  readonly #options: WorkerPostmasterOptions
  readonly #kernel: Kernel
  readonly #wasmModule: WebAssembly.Module
  readonly #runtimeDir: string
  readonly #processes = new Map<number, ProcessHandle>()
  readonly #channels = new Set<Channel>()
  // sockets of the connections processes opened to other hosts
  readonly #outgoing = new Set<net.Socket>()
  // the last lines of the log, for error messages
  readonly #recentLog: string[] = []

  #running = false
  #closing = false
  #closed = false
  #exitStatus: number | undefined
  #whenExited!: (status: number) => void
  readonly #exited = new Promise<number>((resolve) => {
    this.#whenExited = resolve
  })

  private constructor(
    dataDir: string,
    options: WorkerPostmasterOptions,
    wasmModule: WebAssembly.Module,
    runtimeDir: string,
  ) {
    this.dataDir = dataDir
    this.fs = options.fs
    this.debug = options.debug ?? 0
    this.#options = options
    this.layout = memoryLayout(options)
    this.#kernel = new Kernel(createMemory(this.layout))
    this.#wasmModule = wasmModule
    this.#runtimeDir = runtimeDir
  }

  /**
   * Start a Postgres server on a database directory, creating the database
   * if the directory is empty.
   * @param dataDir The directory of the database, on disk, or `memory://`
   */
  static async create(
    dataDir: string,
    options: WorkerPostmasterOptions = {},
  ): Promise<WorkerPostmaster> {
    if (/^(idb|opfs-ahp|memfs2opfs):\/\//.test(dataDir)) {
      throw new Error(
        'Multi-process PGlite needs a database on disk or in memory: ' +
          `"${dataDir}" is not supported`,
      )
    }
    const inMemory = dataDir.startsWith('memory://')
    if (inMemory) {
      options = { ...options, fs: options.fs ?? new SharedMemFS() }
    } else if (options.fs) {
      throw new Error('The option "fs" is for databases in "memory://"')
    }
    if (dataDir.startsWith('file://')) dataDir = dataDir.slice(7)
    const dir = inMemory ? dataDir : path.resolve(dataDir)
    const exists = options.fs
      ? options.fs.volume.stat('PG_VERSION') !== undefined
      : fs.existsSync(path.join(dir, 'PG_VERSION'))
    if (!exists) {
      // initdb, done by a single-process PGlite that is closed right away
      const init = await PGlite.create({
        ...(options.fs ? { fs: options.fs } : { dataDir: dir }),
        database: options.database,
        username: options.username,
      })
      await init.close()
    }

    const [wasmModule, runtimeDir] = await Promise.all([
      fs.promises
        .readFile(new URL('../../release/pglite-multi.wasm', import.meta.url))
        .then((bytes) => WebAssembly.compile(bytes)),
      prepareRuntimeDir(
        new URL('../../release/pglite-multi-fs.tar.gz', import.meta.url),
        options.runtimeDir,
      ),
    ])
    const postmaster = new WorkerPostmaster(
      dir,
      options,
      wasmModule,
      runtimeDir,
    )
    await postmaster.#start()
    return postmaster
  }

  /** Whether the server is running and sessions can be opened */
  get ready(): boolean {
    return this.#running && !this.#closing && !this.#closed
  }

  get closed(): boolean {
    return this.#closed
  }

  /** Resolves with the exit status of the postmaster once it is gone */
  get exited(): Promise<number> {
    return this.#exited
  }

  /** The most processes the server can have at a time, postmaster included */
  get maxProcesses(): number {
    return maxProcesses(this.layout)
  }

  /**
   * Send a signal to the postmaster, as `kill` or pg_ctl do: 'SIGHUP' to
   * reload the configuration, 'SIGTERM', 'SIGINT' or 'SIGQUIT' for a smart,
   * fast or immediate shutdown. With `pid`, the signal goes to that process
   * of the server.
   */
  signal(signal: NodeJS.Signals, pid?: number) {
    const signum = osConstants.signals[signal]
    const slot = pid === undefined ? 0 : this.#kernel.slotOf(pid)
    if (slot === -1 || !signum || !this.#kernel.booted) return
    if (signum === SIGKILL) this.#kill(slot)
    else this.#kernel.postSignal(slot, signum)
  }

  #log(text: string, error = false) {
    this.#recentLog.push(text)
    if (this.#recentLog.length > 30) this.#recentLog.shift()
    this.#options.onLog?.(text)
    if (this.debug > 0) {
      if (error) console.error(text)
      else console.log(text)
    }
  }

  // ---------- processes ----------

  /** Start the worker of the process the kernel has in this slot */
  #spawn(slot: number, args?: string[]) {
    const volume = this.fs?.volume
    const client = volume?.attach()
    const descriptor: LaunchDescriptor = {
      memory: this.#kernel.memory,
      wasmModule: this.#wasmModule,
      slot,
      // the postmaster is the first process of the process area
      memoryBase: args
        ? this.layout.processBase
        : this.#kernel.memoryBase(slot),
      args,
      env: {
        HOME: '/home/postgres',
        USER: 'postgres',
        LOGNAME: 'postgres',
        PGDATA,
        PGUSER: this.#options.username ?? 'postgres',
        PGDATABASE: this.#options.database ?? 'postgres',
        LANG: 'en_US.UTF-8',
        LC_COLLATE: 'en_US.UTF-8',
        LC_CTYPE: 'en_US.UTF-8',
        TZ: 'UTC',
        PGTZ: 'UTC',
        PGCLIENTENCODING: 'UTF8',
        // for a process that connects to this very server with libpq
        // (dblink, postgres_fdw): where the server listens
        PGHOST: SOCKET_DIR,
        ICU_DATA: `${PGROOT}/icu`,
      },
      runtimeDir: this.#runtimeDir,
      dataDir: volume
        ? { buffer: volume.buffer, client: client! }
        : this.dataDir,
      hostMounts: this.#options.hostMounts ?? {},
    }
    // (this file and the worker's are built side by side, as .js or .cjs)
    const workerFile = import.meta.url.endsWith('.cjs')
      ? './worker.cjs'
      : './worker.js'
    const worker = new wt.Worker(new URL(workerFile, import.meta.url), {
      workerData: descriptor,
      // Deep recursion in Postgres is stopped by its own check of the
      // stack depth (max_stack_depth), which only sees the stack in the
      // memory of the process. Give the call stack of the thread room to
      // get there before it overflows itself, which would be a crash.
      resourceLimits: { stackSizeMb: WORKER_STACK_MB },
      name: `postgres ${slot}`,
    })
    let whenGone!: () => void
    const handle: ProcessHandle = {
      slot,
      worker,
      killed: false,
      gone: new Promise<void>((resolve) => {
        whenGone = resolve
      }),
    }
    this.#processes.set(slot, handle)

    worker.on('message', (request: WorkerRequest) => {
      switch (request.type) {
        case 'log':
          this.#log(request.text, request.error)
          break
        case 'spawn':
          this.#spawn(request.slot)
          break
        case 'kill':
          this.#kill(request.slot)
          break
        case 'connect':
          this.#connectOut(request.conn, request.host, request.port)
          break
        case 'alarm': {
          const target = this.#processes.get(request.slot)
          if (!target) break
          clearTimeout(target.alarm)
          if (request.ms > 0) {
            target.alarm = setTimeout(
              () => this.#kernel.alarm(request.slot, request.gen),
              request.ms,
            )
          }
          break
        }
        case 'exit':
        case 'crash':
          // its last messages are here: the thread can go
          void worker.terminate()
          break
      }
    })
    worker.on('error', (e) => {
      this.#log(`process in slot ${slot} failed: ${e?.stack ?? e}`, true)
    })
    worker.on('exit', () => {
      clearTimeout(handle.alarm)
      if (this.#processes.get(slot) === handle) this.#processes.delete(slot)
      volume?.detach(client!)
      // A process that exited said so in the kernel. One that did not has
      // crashed or was killed: say it for it.
      const status = this.#kernel.workerGone(
        slot,
        handle.killed ? SIGKILL : SIGABRT,
      )
      whenGone()
      if (slot === 0) this.#onPostmasterExit(status)
    })
  }

  // ---------- outgoing connections ----------

  /**
   * A process connects to another host (dblink, postgres_fdw, a
   * subscription...). A worker cannot have the socket: it does not return
   * to its event loop while Postgres runs. The socket lives here, and its
   * bytes go through the connection of the kernel the process holds.
   */
  #connectOut(conn: number, host: string, port: number) {
    const pipe = this.#kernel.remote(conn)
    const socket = net.connect({ host, port })
    socket.setNoDelay(true)
    this.#outgoing.add(socket)
    // received from the other host, not yet taken by the process
    const incoming: Buffer[] = []
    let ended = false
    let connected = false

    const pump = () => {
      // (read before looking: nothing is sent after the process closed)
      const closed = pipe.clientClosed
      // process -> host
      if (connected) {
        for (let chunk; (chunk = pipe.read()); ) socket.write(chunk)
      }
      if (closed) {
        // the process closed its socket: what it sent last still goes out
        this.#outgoing.delete(socket)
        if (connected) socket.end()
        else socket.destroy()
        socket.resume()
        pipe.release()
        return
      }
      if (!connected) return
      // host -> process, as fast as the process reads
      while (incoming.length > 0) {
        const n = pipe.write(incoming[0])
        if (n < incoming[0].length) {
          incoming[0] = incoming[0].subarray(n)
          break
        }
        incoming.shift()
      }
      if (incoming.length > 0) socket.pause()
      else if (ended) pipe.close()
      else socket.resume()
    }

    socket.on('connect', () => {
      connected = true
      pipe.setConnectStatus(CONNECT_OK)
      pump()
    })
    socket.on('data', (chunk: Buffer) => {
      incoming.push(chunk)
      pump()
    })
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (!connected) {
        pipe.setConnectStatus(
          {
            ECONNREFUSED: CONNECT_REFUSED,
            ETIMEDOUT: CONNECT_TIMEDOUT,
            EHOSTUNREACH: CONNECT_HOSTUNREACH,
            ENOTFOUND: CONNECT_HOSTUNREACH,
            EAI_AGAIN: CONNECT_HOSTUNREACH,
            ENETUNREACH: CONNECT_NETUNREACH,
          }[e.code ?? ''] ?? CONNECT_FAILED,
        )
      }
    })
    socket.on('close', () => {
      // what was received before is still for the process to read
      ended = true
      if (connected) pump()
    })
    pipe.onActivity = pump
    pipe.watch()
  }

  /** SIGKILL: not something a process handles, its thread is stopped */
  #kill(slot: number) {
    const handle = this.#processes.get(slot)
    if (!handle) return
    handle.killed = true
    void handle.worker.terminate()
  }

  #onPostmasterExit(status: number) {
    this.#running = false
    this.#exitStatus = status
    const reason = new Error(
      `The postmaster exited with status ${status}` + this.#logTail(),
    )
    for (const channel of [...this.#channels]) channel._abort(reason)
    // The other processes notice that the postmaster is gone and exit.
    // Those that do not are stopped.
    const stragglers = [...this.#processes.values()]
    const timer = setTimeout(() => {
      for (const p of stragglers) this.#kill(p.slot)
    }, ORPHAN_GRACE_MS)
    void Promise.all(stragglers.map((p) => p.gone)).then(() => {
      clearTimeout(timer)
      for (const socket of this.#outgoing) socket.destroy()
      this.#outgoing.clear()
      this.#closed = true
      this.#whenExited(status)
    })
  }

  #logTail(): string {
    return this.#recentLog.length
      ? `. Last lines of its log:\n${this.#recentLog.join('\n')}`
      : ''
  }

  async #start() {
    const startedAt = Date.now()
    this.#spawn(0, [
      ...WorkerPostmaster.defaultStartParams,
      ...(this.fs ? WorkerPostmaster.memoryStartParams : []),
      ...(this.#options.startParams ?? []),
      ...(this.debug > 1 ? ['-d', this.debug.toString()] : []),
      '-D',
      PGDATA,
    ])
    this.#running = true

    // The postmaster writes "ready" in its pid file once it accepts
    // connections (after crash recovery, if it has to do one).
    const readPidFile = async () =>
      this.fs
        ? new TextDecoder().decode(this.fs.volume.readFile('postmaster.pid'))
        : fs.promises.readFile(
            path.join(this.dataDir, 'postmaster.pid'),
            'utf8',
          )
    for (;;) {
      if (this.#exitStatus !== undefined) {
        throw new Error(
          `The postmaster exited with status ${this.#exitStatus}` +
            this.#logTail(),
        )
      }
      const lines = await readPidFile()
        .then((text) => text.split('\n'))
        .catch(() => [] as string[])
      // (the start time tells a file left by a server that was killed)
      if (
        lines[7]?.trim() === 'ready' &&
        Number(lines[2]) >= Math.floor(startedAt / 1000)
      ) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  // ---------- sessions ----------

  #connect(): ClientPipe {
    if (!this.ready) {
      throw new Error('The postmaster is not running')
    }
    const pipe = this.#kernel.connect()
    if (!pipe) {
      throw new Error('Too many connections')
    }
    return pipe
  }

  /**
   * Open a session: the postmaster starts a backend process, in a worker of
   * its own, and the returned object talks to it.
   */
  async createSession(): Promise<WorkerSession> {
    const session = new WorkerSession({
      pipe: this.#connect(),
      debug: this.debug,
      database: this.#options.database ?? 'postgres',
      username: this.#options.username ?? 'postgres',
      onClosed: () => this.#channels.delete(session),
    })
    this.#channels.add(session)
    try {
      await session._connect()
    } catch (e) {
      await session.close().catch(() => {})
      throw e
    }
    return session
  }

  /**
   * Open a raw connection: the postmaster starts a backend process, in a
   * worker of its own, and the returned object is the client's end of its
   * socket. Nothing is sent on it: the client speaks the Postgres wire
   * protocol itself, starting with its startup packet.
   *
   * This is what a network server gives to each client that connects.
   */
  async createConnection(): Promise<WorkerConnection> {
    const connection = new WorkerConnection(this.#connect(), () =>
      this.#channels.delete(connection),
    )
    this.#channels.add(connection)
    await connection._started
    if (connection.closed) {
      throw new Error('The server did not start a backend' + this.#logTail())
    }
    return connection
  }

  /**
   * Shut the server down: sessions are closed, then the postmaster stops
   * the other processes (a fast shutdown) and exits.
   */
  async close(): Promise<void> {
    if (this.#closed || this.#closing) return this.#exited.then(() => {})
    this.#closing = true

    for (const channel of [...this.#channels]) {
      try {
        await channel.close()
      } catch (e: any) {
        this.#log(`closing a session: ${e}`, true)
      }
    }

    if (this.#exitStatus === undefined) {
      // SIGINT: fast shutdown
      this.#kernel.postSignal(0, SIGINT)
      const timeout = new Promise<'timeout'>((resolve) =>
        setTimeout(() => resolve('timeout'), 30_000).unref(),
      )
      if ((await Promise.race([this.#exited, timeout])) === 'timeout') {
        this.#log('the postmaster did not shut down, killing it', true)
        for (const p of [...this.#processes.values()]) this.#kill(p.slot)
      }
    }
    await this.#exited
    this.#closing = false
  }

  async [Symbol.asyncDispose]() {
    await this.close()
  }
}

/**
 * The client's end of a connection, with what both kinds of clients need:
 * sending without caring for the size of the ring, and telling data, idle
 * and closed apart.
 */
class Transport {
  readonly #pipe: ClientPipe
  #out: Uint8Array[] = []
  #closed = false
  #backendPid = 0

  onData: (data: Uint8Array) => void = () => {}
  /** The backend process has started: its pid is known */
  onStarted: () => void = () => {}
  /** The server answered everything that was sent and waits for more */
  onIdle: () => void = () => {}
  onClose: () => void = () => {}

  constructor(pipe: ClientPipe) {
    this.#pipe = pipe
    pipe.onActivity = () => this.#pump()
  }

  start() {
    this.#pipe.watch()
  }

  get closed(): boolean {
    return this.#closed
  }

  /** The pid of the backend process, 0 until it has started */
  get backendPid(): number {
    return this.#backendPid
  }

  send(data: Uint8Array) {
    if (this.#closed) throw new Error('The connection is closed')
    this.#out.push(data)
    this.#pump()
  }

  /** The client closes: the server reads an end of file and exits */
  end() {
    this.#pipe.close()
  }

  /** Give up the connection without waiting for the server */
  abort() {
    if (this.#closed) return
    this.#pipe.close()
    this.#pipe.release()
    this.#closed = true
    this.onClose()
  }

  #drain() {
    for (let chunk; (chunk = this.#pipe.read()); ) this.onData(chunk)
  }

  #pump() {
    if (this.#closed) return
    if (this.#backendPid === 0 && this.#pipe.serverPid !== 0) {
      this.#backendPid = this.#pipe.serverPid
      this.onStarted()
    }
    while (this.#out.length > 0) {
      const n = this.#pipe.write(this.#out[0])
      if (n < this.#out[0].length) {
        this.#out[0] = this.#out[0].subarray(n)
        break
      }
      this.#out.shift()
    }
    this.#drain()
    if (this.#pipe.serverClosed) {
      // what it sent before closing is delivered first
      this.#drain()
      this.#pipe.release()
      this.#closed = true
      this.onClose()
    } else if (this.#out.length === 0 && this.#pipe.serverIdle) {
      // what it sent before going idle is delivered first
      this.#drain()
      this.onIdle()
    }
  }
}

/**
 * A raw connection to a backend process running in its worker: the client's
 * end of the backend's socket. Bytes written are what the backend reads,
 * and what the backend sends is passed to the data listeners as it comes.
 */
export class WorkerConnection implements Channel {
  readonly #transport: Transport
  #dataListeners = new Set<(data: Uint8Array) => void>()
  #closeListeners = new Set<() => void>()

  /** @internal resolves when the backend has started, or failed to */
  readonly _started: Promise<void>

  /** @internal use `WorkerPostmaster.createConnection()` */
  constructor(pipe: ClientPipe, onClosed: () => void) {
    this.#transport = new Transport(pipe)
    this._started = new Promise<void>((resolve) => {
      this.#transport.onStarted = resolve
      this.#closeListeners.add(resolve)
    })
    this.#transport.onData = (data) => {
      for (const listener of this.#dataListeners) listener(data)
    }
    this.#transport.onClose = () => {
      onClosed()
      for (const listener of this.#closeListeners) listener()
    }
    this.#transport.start()
  }

  get closed(): boolean {
    return this.#transport.closed
  }

  /** The pid of the backend process serving this connection */
  get backendPid(): number {
    return this.#transport.backendPid
  }

  /** Send bytes to the backend */
  write(data: Uint8Array): void {
    // a copy: the caller may reuse its buffer before all of it is sent
    this.#transport.send(data.slice())
  }

  /** Called with what the backend sends */
  onData(listener: (data: Uint8Array) => void): () => void {
    this.#dataListeners.add(listener)
    return () => this.#dataListeners.delete(listener)
  }

  /** Called when the backend process has closed the connection */
  onClose(listener: () => void): () => void {
    this.#closeListeners.add(listener)
    return () => this.#closeListeners.delete(listener)
  }

  /** @internal */
  _abort(_reason: Error) {
    this.#transport.abort()
  }

  /**
   * The client closes the connection: the backend reads an end of file on
   * its socket and exits. Resolves when the backend has closed its end.
   */
  async close(): Promise<void> {
    if (this.closed) return
    const closed = new Promise<void>((resolve) => {
      this.#closeListeners.add(resolve)
    })
    this.#transport.end()
    await closed
  }
}

// messages after which the server answers without being asked to
const SELF_FLUSHING = new Set(
  ['Q', 'S', 'X', 'H', 'F', 'c', 'f', 'd', 'p'].map((c) => c.charCodeAt(0)),
)
const FLUSH = serialize.flush()

/**
 * A server only sends the answers to extended-query messages (Parse, Bind,
 * Describe...) when it gets a Sync or a Flush. A PGlite gives the answers
 * to whatever it was sent: ask for them.
 */
function withFlush(message: Uint8Array): Uint8Array {
  let last = -1
  const view = new DataView(message.buffer, message.byteOffset, message.length)
  for (let at = 0; at + 5 <= message.length; ) {
    last = message[at]
    at += 1 + view.getUint32(at + 1)
  }
  if (last === -1 || SELF_FLUSHING.has(last)) return message
  const out = new Uint8Array(message.length + FLUSH.length)
  out.set(message)
  out.set(FLUSH, message.length)
  return out
}

/**
 * A session: the client side of a backend process running in its worker.
 * It has the query interface of a PGlite.
 */
export class WorkerSession extends BasePGlite implements Channel {
  readonly debug: DebugLevel
  readonly #transport: Transport
  readonly #database: string
  readonly #username: string

  #ready = false
  #closed = false
  #backendPid = 0
  #queryMutex = new Mutex()
  #transactionMutex = new Mutex()
  #listenMutex = new Mutex()
  #exchangeMutex = new Mutex()
  #protocolParser = new ProtocolParser()
  #whenClosed!: () => void
  readonly #closedPromise = new Promise<void>((resolve) => {
    this.#whenClosed = resolve
  })

  // the request being answered by the backend
  #current:
    | {
        chunks: Uint8Array[]
        resolve: (data: Uint8Array) => void
        reject: (e: Error) => void
      }
    | undefined

  #notifyListeners = new Map<string, Set<(payload: string) => void>>()
  #globalNotifyListeners = new Set<(channel: string, payload: string) => void>()

  /** @internal use `WorkerPostmaster.createSession()` */
  constructor(args: {
    pipe: ClientPipe
    debug: DebugLevel
    database: string
    username: string
    onClosed: () => void
  }) {
    super()
    this.debug = args.debug
    this.#database = args.database
    this.#username = args.username

    this.#transport = new Transport(args.pipe)
    this.#transport.onData = (data) => {
      if (this.#current) {
        this.#current.chunks.push(data)
      } else {
        // sent by the backend on its own: notifications
        this.#parse(data, {})
      }
    }
    this.#transport.onIdle = () => {
      const current = this.#current
      if (current) {
        this.#current = undefined
        current.resolve(concat(current.chunks))
      }
    }
    this.#transport.onClose = () => {
      this.#closed = true
      this.#ready = false
      args.onClosed()
      this.#fail(new Error('The backend process closed the connection'))
      this.#whenClosed()
    }
    this.#transport.start()
  }

  #fail(reason: Error) {
    const current = this.#current
    if (current) {
      this.#current = undefined
      // an error message it sent before going away says more
      let error: Error = reason
      try {
        new ProtocolParser().parse(concat(current.chunks), (msg) => {
          if (msg instanceof DatabaseError && error === reason) error = msg
        })
      } catch {
        // an incomplete message
      }
      current.reject(error)
    }
  }

  /** The pid of the backend process serving this session */
  get backendPid(): number {
    return this.#backendPid
  }

  get ready(): boolean {
    return this.#ready && !this.#closed
  }

  get closed(): boolean {
    return this.#closed
  }

  /** Send a message to the backend and wait until it has answered */
  #exchange(message: Uint8Array): Promise<Uint8Array> {
    return this.#exchangeMutex.runExclusive(() => {
      if (this.#closed) {
        throw new Error('PGlite is closed')
      }
      return new Promise<Uint8Array>((resolve, reject) => {
        this.#current = { chunks: [], resolve, reject }
        this.#transport.send(message)
      })
    })
  }

  /** @internal The startup packet, then what a session needs */
  async _connect() {
    const response = await this.#exchange(
      serialize.startup({
        user: this.#username,
        database: this.#database,
        client_encoding: 'UTF8',
      }),
    )
    let error: DatabaseError | undefined
    this.#protocolParser.parse(response, (msg) => {
      if (msg instanceof DatabaseError) error ??= msg
      else if (msg.name === 'backendKeyData') {
        this.#backendPid = (msg as BackendKeyDataMessage).processID
      }
    })
    if (error) throw error
    this.#ready = true
    await this._initArrayTypes()
  }

  #parse(
    data: Uint8Array,
    { onNotice }: { onNotice?: (notice: NoticeMessage) => void },
  ): { messages: BackendMessage[]; error: DatabaseError | undefined } {
    const messages: BackendMessage[] = []
    let error: DatabaseError | undefined
    this.#protocolParser.parse(data, (msg) => {
      if (error) return
      if (msg instanceof DatabaseError) {
        error = msg
      } else if (msg instanceof NoticeMessage) {
        if (this.debug > 0) console.warn(msg)
        onNotice?.(msg)
      } else if (msg instanceof NotificationResponseMessage) {
        this.#notifyListeners.get(msg.channel)?.forEach((cb) => {
          queueMicrotask(() => cb(msg.payload))
        })
        this.#globalNotifyListeners.forEach((cb) => {
          queueMicrotask(() => cb(msg.channel, msg.payload))
        })
      }
      messages.push(msg)
    })
    return { messages, error }
  }

  async execProtocolRaw(
    message: Uint8Array,
    _options: ExecProtocolOptions = {},
  ) {
    await this._checkReady()
    return this.#exchange(withFlush(message))
  }

  async execProtocolRawStream(
    message: Uint8Array,
    { onRawData }: { onRawData: (data: Uint8Array) => void },
  ) {
    onRawData(await this.execProtocolRaw(message))
  }

  async execProtocol(
    message: Uint8Array,
    { throwOnError = true, onNotice }: ExecProtocolOptions = {},
  ): Promise<ExecProtocolResult> {
    const data = await this.execProtocolRaw(message)
    const { messages, error } = this.#parse(data, { onNotice })
    if (throwOnError && error) {
      this.#protocolParser = new ProtocolParser() // Reset the parser
      throw error
    }
    return { messages, data }
  }

  async execProtocolStream(
    message: Uint8Array,
    options: ExecProtocolOptions = {},
  ): Promise<BackendMessage[]> {
    return (await this.execProtocol(message, options)).messages
  }

  // the database is on disk, written by the backend itself
  async syncToFs() {}

  // /dev/blob is not available to a session of a backend in a worker
  async _handleBlob(_blob?: File | Blob) {}
  async _getWrittenBlob(): Promise<File | Blob | undefined> {
    return undefined
  }
  async _cleanupBlob() {}

  async _checkReady() {
    if (this.#closed) {
      throw new Error('PGlite is closed')
    }
    if (!this.#ready) {
      throw new Error('The session is not connected')
    }
  }

  _runExclusiveQuery<T>(fn: () => Promise<T>): Promise<T> {
    return this.#queryMutex.runExclusive(fn)
  }

  _runExclusiveTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.#transactionMutex.runExclusive(fn)
  }

  async listen(
    channel: string,
    callback: (payload: string) => void,
    tx?: Transaction,
  ) {
    return this.#listenMutex.runExclusive(async () => {
      const pgChannel = pglUtils.toPostgresName(channel)
      if (!this.#notifyListeners.has(pgChannel)) {
        this.#notifyListeners.set(pgChannel, new Set())
      }
      this.#notifyListeners.get(pgChannel)!.add(callback)
      try {
        await (tx ?? this).exec(`LISTEN ${channel}`)
      } catch (e) {
        this.#notifyListeners.get(pgChannel)!.delete(callback)
        throw e
      }
      return async (tx?: Transaction) => {
        await this.unlisten(pgChannel, callback, tx)
      }
    })
  }

  async unlisten(
    channel: string,
    callback?: (payload: string) => void,
    tx?: Transaction,
  ) {
    return this.#listenMutex.runExclusive(async () => {
      const pgChannel = pglUtils.toPostgresName(channel)
      const listeners = this.#notifyListeners.get(pgChannel)
      if (callback) listeners?.delete(callback)
      if (!callback || !listeners || listeners.size === 0) {
        await (tx ?? this).exec(`UNLISTEN ${channel}`)
        this.#notifyListeners.delete(pgChannel)
      }
    })
  }

  onNotification(
    callback: (channel: string, payload: string) => void,
  ): () => void {
    this.#globalNotifyListeners.add(callback)
    return () => {
      this.#globalNotifyListeners.delete(callback)
    }
  }

  offNotification(callback: (channel: string, payload: string) => void) {
    this.#globalNotifyListeners.delete(callback)
  }

  /** @internal */
  _abort(reason: Error) {
    this.#fail(reason)
    this.#transport.abort()
  }

  /** End the session: the backend process exits */
  async close(): Promise<void> {
    if (this.#closed) return
    if (this.#current) {
      // in the middle of an exchange (a failed connection): just hang up
      this.#transport.end()
      return this.#closedPromise
    }
    await this.#transactionMutex.runExclusive(() =>
      this.#queryMutex.runExclusive(async () => {
        if (this.#closed) return
        // Terminate: the backend exits instead of answering
        this.#transport.send(serialize.end())
        await this.#closedPromise
      }),
    )
  }

  async [Symbol.asyncDispose]() {
    await this.close()
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}
