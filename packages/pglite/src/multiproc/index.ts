/**
 * Multi-session PGlite with one worker per Postgres process (Node.js).
 *
 * The main thread plays the operating system: it owns the memory common to
 * all processes, the process table and the shared memory segments, and it
 * starts a worker for every process Postgres launches. The postmaster and
 * every backend and background process run in a worker of their own
 * (processWorker.ts), so each can wait without stopping the others.
 *
 *   const postmaster = await WorkerPostmaster.create('./pgdata')
 *   const db = await postmaster.createSession()   // a backend, in its worker
 *   await db.query('select 1')
 *   await postmaster.close()
 *
 * The database lives in a directory on disk, which every process opens.
 */
import * as wt from 'worker_threads'
import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'
import { constants as osConstants } from 'os'

type Worker = wt.Worker
type MessagePort = wt.MessagePort
import { Mutex } from 'async-mutex'
import { Parser as ProtocolParser, serialize } from '@electric-sql/pg-protocol'
import {
  BackendMessage,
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
import type { PostgresMod } from '../postgresMod.js'
import { OS, PostgresProcess } from '../processUtils.js'
import {
  ProcessTable,
  SIGINT,
  type ClientMessage,
  type LaunchDescriptor,
  type OsMessage,
  type OsRequest,
} from './shared.js'

// names Postgres gives to the processes it launches (PostmasterChildName())
const CHILD_KIND_BACKEND = 'backend'
const CHILD_KIND_STARTUP = 'startup'

export interface WorkerPostmasterOptions {
  debug?: DebugLevel
  database?: string
  username?: string
  /** Parameters of the postmaster, replacing the default ones */
  startParams?: string[]
  /**
   * Called with what the server writes to its log (stderr of the Postgres
   * processes). Without it the log is only shown when `debug` is set.
   */
  log?: (text: string) => void
  /**
   * `create()` waits until the server has finished its recovery and accepts
   * connections. Set to false to get the server as soon as the postmaster
   * runs: needed for a standby, which stays in recovery. Connections made
   * before the server accepts them are answered by Postgres itself ("the
   * database system is starting up").
   */
  waitForRecovery?: boolean
  /**
   * The process id of the postmaster, as Postgres sees it and writes it to
   * postmaster.pid. The other processes are numbered from there. A server
   * started by a tool that looks for that file (pg_ctl) gives the id of the
   * host process here.
   */
  postmasterPid?: number
  /** The process id of the first process the postmaster launches */
  firstChildPid?: number
}

// errno of what can go wrong when a host socket connects (Linux / musl)
const CONNECT_ERRNO: Record<string, number> = {
  ENOENT: 2,
  EACCES: 13,
  ENETUNREACH: 101,
  ECONNRESET: 104,
  ETIMEDOUT: 110,
  ECONNREFUSED: 111,
  EHOSTUNREACH: 113,
}
const ECONNREFUSED = 111

// call stack of the thread of a process, see #spawn
const WORKER_STACK_MB = 64

/** A session waiting for the postmaster to start its backend */
interface PendingSession {
  port: MessagePort
  started: (backend: ProcessHandle) => void
}

/** A process as the OS knows it: the worker running it and where it lives */
class ProcessHandle extends PostgresProcess {
  readonly kind: string
  readonly slot: number
  readonly parentPid: number
  readonly worker: Worker
  readonly port: MessagePort
  readonly #table: ProcessTable
  readonly #views: { HEAPU8: Uint8Array; HEAP32: Int32Array }
  exited = false
  // its outgoing connections: the sockets of the host, by the id it gave
  readonly sockets = new Map<number, net.Socket>()
  // its running timer (setitimer)
  alarm?: NodeJS.Timeout
  // called when the process is gone, with its exit status
  onExit: Array<(status: number) => void> = []

  constructor(args: {
    pid: number
    childType: number
    kind: string
    memoryBase: number
    parentPid: number
    worker: Worker
    port: MessagePort
    table: ProcessTable
    memory: WebAssembly.Memory
  }) {
    super(args.pid, args.childType)
    this.kind = args.kind
    this.memoryBase = args.memoryBase
    this.slot = ProcessTable.slotOf(args.memoryBase)
    this.parentPid = args.parentPid
    this.worker = args.worker
    this.port = args.port
    this.#table = args.table
    this.#views = {
      HEAPU8: new Uint8Array(args.memory.buffer),
      HEAP32: new Int32Array(args.memory.buffer),
    }
  }

  // The OS reads and writes the memory of a process (results of waitpid(),
  // shmctl()...): all processes are in the common memory.
  get Module(): PostgresMod {
    return this.#views as unknown as PostgresMod
  }

  // a signal is a bit in the common memory; the process handles it itself
  deliverSignal(signum: number): void {
    this.#table.post(this.pid, signum)
  }

  wake() {
    this.#table.wake(this.slot)
  }

  send(message: OsMessage) {
    this.port.postMessage(message)
    this.wake()
  }

  protected pglite_fork(): number {
    throw new Error('Not used: the process forks in its own worker')
  }
}

export class WorkerPostmaster implements AsyncDisposable {
  static readonly defaultStartParams = [
    '-F', // turn fsync off
    '-c',
    'search_path=public',
    '-c',
    'log_checkpoints=false',
    '-c',
    'listen_addresses=', // disable listening on TCP
    '-c',
    `unix_socket_directories=@pglite_abstract_socket`, // enable Unix-domain abstract socket
    // Dynamic shared memory as System V segments: the OS gives every process
    // the same memory for a segment. (Files mapped by several processes
    // would need a file table shared between the workers.)
    '-c',
    'dynamic_shared_memory_type=sysv',
  ]

  readonly dataDir: string
  readonly debug: DebugLevel
  readonly #options: WorkerPostmasterOptions

  // the operating system state
  readonly #os = new OS()
  readonly #table: ProcessTable
  readonly #wasmModule: WebAssembly.Module
  readonly #fsBundle: ArrayBuffer
  readonly #processes = new Map<number, ProcessHandle>()
  #postmaster?: ProcessHandle

  // sessions asked for, in the order the postmaster will fork their backends
  #pendingSessions: PendingSession[] = []
  #sessions = new Set<WorkerSession>()
  #connections = new Set<WorkerConnection>()

  #startupDone = false
  #ready = false
  #closing = false
  #closed = false
  #whenReady: { resolve: () => void; reject: (e: Error) => void } | undefined
  #sessionMutex = new Mutex()
  #whenExited!: { resolve: (status: number) => void }
  readonly #exited = new Promise<number>((resolve) => {
    this.#whenExited = { resolve }
  })

  private constructor(
    dataDir: string,
    options: WorkerPostmasterOptions,
    wasmModule: WebAssembly.Module,
    fsBundle: ArrayBuffer,
  ) {
    this.dataDir = dataDir
    this.debug = options.debug ?? 0
    this.#options = options
    this.#os.debug = this.debug
    this.#table = new ProcessTable(this.#os.wasmMemory)
    this.#wasmModule = wasmModule
    this.#fsBundle = fsBundle
  }

  /**
   * Start a Postgres server on a database directory, creating the database
   * if the directory is empty.
   * @param dataDir The directory of the database, on disk
   */
  static async create(
    dataDir: string,
    options: WorkerPostmasterOptions = {},
  ): Promise<WorkerPostmaster> {
    const dir = path.resolve(dataDir)
    if (!fs.existsSync(path.join(dir, 'PG_VERSION'))) {
      // initdb, done by a single-user instance that is closed right away
      const init = await PGlite.create(dir, {
        database: options.database,
        username: options.username,
      })
      await init.close()
    }

    const wasmModule = await WebAssembly.compile(
      await fs.promises.readFile(
        new URL('../../release/pglite.wasm', import.meta.url),
      ),
    )
    const fsBundle = await pglUtils.getFsBundle(
      new URL('../../release/pglite.data', import.meta.url),
    )
    const postmaster = new WorkerPostmaster(dir, options, wasmModule, fsBundle)
    await postmaster.#start()
    return postmaster
  }

  get ready(): boolean {
    return this.#ready && !this.#closing && !this.#closed
  }

  get closed(): boolean {
    return this.#closed
  }

  /** Resolves with the exit status of the postmaster once it is gone */
  get exited(): Promise<number> {
    return this.#exited
  }

  /**
   * Send a signal to the postmaster, as `kill` or pg_ctl do: 'SIGHUP' to
   * reload the configuration, 'SIGUSR1' after writing a promote file,
   * 'SIGTERM', 'SIGINT' or 'SIGQUIT' for a smart, fast or immediate
   * shutdown. With `pid`, the signal goes to that process of the server.
   */
  signal(signal: NodeJS.Signals, pid?: number) {
    const signum = osConstants.signals[signal]
    const target =
      pid === undefined ? this.#postmaster : this.#processes.get(pid)
    if (!target || target.exited || !signum) return
    if (signal === 'SIGKILL') {
      // not something the process handles itself
      this.#onExit(target, 137)
    } else {
      this.#table.post(target.pid, signum)
    }
  }

  #log(...args: any[]) {
    if (this.debug > 0) {
      console.log('multiproc:', ...args)
    }
  }

  // ---------- processes ----------

  /** Start a worker that becomes a Postgres process */
  #spawn(args: {
    role: 'postmaster' | 'child'
    childType: number
    kind: string
    paramFile?: string
    parentPid: number
    clientPort?: MessagePort
  }): ProcessHandle {
    const pid = this.#os.nextPid++
    const memoryBase = this.#os.allocProcessMemory(pid)
    const { port1, port2 } = new wt.MessageChannel()

    const descriptor: LaunchDescriptor = {
      memory: this.#os.wasmMemory,
      wasmModule: this.#wasmModule,
      fsBundle: this.#fsBundle,
      pid,
      memoryBase,
      dataDir: this.dataDir,
      role: args.role,
      startParams:
        args.role === 'postmaster'
          ? [
              ...(this.#options.startParams ??
                WorkerPostmaster.defaultStartParams),
              ...(this.debug ? ['-d', this.debug.toString()] : []),
            ]
          : undefined,
      childType: args.childType,
      childKind: args.kind,
      paramFile: args.paramFile,
      postmasterPid: this.#postmaster?.pid,
      osPort: port2 as unknown as globalThis.MessagePort,
      clientPort: args.clientPort as unknown as globalThis.MessagePort,
      debug: this.debug,
      database: this.#options.database ?? 'postgres',
      username: this.#options.username ?? 'postgres',
    }

    // the record of the process exists before the process runs: signals
    // sent to it in the meantime are kept
    this.#table.register(ProcessTable.slotOf(memoryBase), pid)

    const worker = new wt.Worker(
      new URL('./processWorker.js', import.meta.url),
      {
        workerData: descriptor,
        // Deep recursion in Postgres is stopped by its own check of the
        // stack depth (max_stack_depth), which only sees the stack in the
        // memory of the process. Give the call stack of the thread room to
        // get there before it overflows itself, which would be a crash.
        resourceLimits: { stackSizeMb: WORKER_STACK_MB },
        transferList: args.clientPort ? [port2, args.clientPort] : [port2],
        name: `postgres ${args.kind} ${pid}`,
      },
    )

    const handle = new ProcessHandle({
      pid,
      childType: args.childType,
      kind: args.kind,
      memoryBase,
      parentPid: args.parentPid,
      worker,
      port: port1,
      table: this.#table,
      memory: this.#os.wasmMemory,
    })
    this.#os.registerProcess(handle)
    this.#processes.set(pid, handle)

    port1.on('message', (message: OsRequest) =>
      this.#onRequest(handle, message),
    )
    worker.on('error', (e) => {
      console.error(`multiproc: worker of process ${pid} (${args.kind})`, e)
      this.#onExit(handle, 72)
    })
    worker.on('exit', () => this.#onExit(handle, 73))

    this.#log(
      `started process ${pid} (${args.kind}) at 0x${memoryBase.toString(16)}`,
    )
    return handle
  }

  #onRequest(proc: ProcessHandle, message: OsRequest) {
    switch (message.type) {
      case 'call': {
        let result: number
        try {
          result = this.#call(proc, message.name, message.args, message.strings)
        } catch (e: any) {
          console.error(`multiproc: ${message.name}() of ${proc.pid}`, e)
          result = -1
        }
        proc.send({ type: 'reply', id: message.id, result })
        break
      }
      case 'log':
        if (this.#options.log) {
          this.#options.log(message.text)
        } else if (this.debug > 0) {
          if (message.error) console.error(message.text)
          else console.debug(message.text)
        }
        break
      case 'alarm':
        clearTimeout(proc.alarm)
        proc.alarm = undefined
        if (message.ms > 0) {
          proc.alarm = setTimeout(() => {
            if (!proc.exited) this.#table.interrupt(proc.slot)
          }, message.ms)
          proc.alarm.unref()
        }
        break
      case 'sock-open':
        this.#openSocket(proc, message)
        break
      case 'sock-data':
        proc.sockets.get(message.id)?.write(message.data)
        break
      case 'sock-close':
        proc.sockets.get(message.id)?.destroy()
        proc.sockets.delete(message.id)
        break
      case 'idle':
        // the postmaster has nothing to do: once the startup process is
        // done, that means it accepts connections
        if (
          proc === this.#postmaster &&
          (this.#startupDone || this.#options.waitForRecovery === false) &&
          !this.#ready
        ) {
          this.#ready = true
          this.#whenReady?.resolve()
        }
        break
      case 'exit':
        this.#onExit(proc, message.status)
        break
      case 'terminate': {
        // SIGKILL
        const target = this.#processes.get(message.pid)
        if (target) this.#onExit(target, 137)
        break
      }
      case 'started':
        break
    }
  }

  /**
   * A process connects to another server: with a socket of the host, whose
   * traffic is passed on. The process waits for the answer.
   */
  #openSocket(
    proc: ProcessHandle,
    request: { id: number; path?: string; host?: string; port?: number },
  ) {
    const { id } = request
    const socket =
      request.path !== undefined
        ? net.connect({ path: request.path })
        : net.connect({ host: request.host, port: request.port! })
    proc.sockets.set(id, socket)
    let opened = false
    const mine = () => proc.sockets.get(id) === socket && !proc.exited
    socket.on('connect', () => {
      opened = true
      if (mine()) proc.send({ type: 'sock-opened', id, errno: 0 })
    })
    socket.on('data', (data) => {
      // a copy: the message is read later, by another thread
      if (mine())
        proc.send({ type: 'sock-data', id, data: new Uint8Array(data) })
    })
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (!mine()) return
      if (!opened) {
        proc.sockets.delete(id)
        const errno = CONNECT_ERRNO[e.code ?? ''] ?? ECONNREFUSED
        proc.send({ type: 'sock-opened', id, errno })
      }
      // after that 'close' follows
    })
    socket.on('close', () => {
      if (mine() && opened) proc.send({ type: 'sock-end', id })
    })
  }

  /** A call made by a process to its operating system */
  #call(
    proc: ProcessHandle,
    name: string,
    args: number[],
    strings: string[] = [],
  ): number {
    const os = this.#os
    switch (name) {
      case 'fork': {
        // the postmaster launches a process (EXEC_BACKEND)
        const [childType] = args
        const [kind, paramFile] = strings
        let clientPort: MessagePort | undefined
        let session: PendingSession | undefined
        if (kind === CHILD_KIND_BACKEND) {
          session = this.#pendingSessions.shift()
          clientPort = session?.port
        }
        const child = this.#spawn({
          role: 'child',
          childType,
          kind,
          paramFile,
          parentPid: proc.pid,
          clientPort,
        })
        session?.started(child)
        return child.pid
      }
      case 'waitpid':
        return os.waitpid(proc, args[0], args[1], args[2])
      case 'shmget':
        return os.shmget(proc, args[0], args[1], args[2])
      case 'shmat':
        return os.shmat(proc, args[0], args[1], args[2])
      case 'shmdt':
        return os.shmdt(proc, args[0])
      case 'shmctl':
        return os.shmctl(proc, args[0], args[1], args[2])
      default:
        throw new Error(`Unknown OS call ${name}`)
    }
  }

  /** A process is gone */
  #onExit(proc: ProcessHandle, status: number) {
    if (proc.exited) return
    proc.exited = true
    this.#log(`process ${proc.pid} (${proc.kind}) exited with status ${status}`)

    clearTimeout(proc.alarm)
    for (const socket of proc.sockets.values()) socket.destroy()
    proc.sockets.clear()
    proc.port.close()
    void proc.worker.terminate()
    this.#processes.delete(proc.pid)
    this.#table.unregister(proc.slot)

    const parent = this.#processes.get(proc.parentPid)
    if (parent) {
      // the parent gets SIGCHLD and collects the status with waitpid();
      // this also frees what the process held (memory, segments)
      this.#os.reportChildExit(parent.pid, proc.pid, status & 0xff)
    } else {
      this.#os.unregisterProcess(proc)
    }

    if (proc.kind === CHILD_KIND_STARTUP && status === 0) {
      this.#startupDone = true
    }
    for (const listener of proc.onExit) listener(status)

    if (proc === this.#postmaster) {
      // without a postmaster nothing is left to run the others
      for (const other of Array.from(this.#processes.values())) {
        this.#onExit(other, 137)
      }
      if (!this.#ready) {
        this.#whenReady?.reject(
          new Error(`The postmaster exited with status ${status}`),
        )
      }
      this.#ready = false
      this.#closed = true
      this.#whenExited.resolve(status)
    }
  }

  async #start() {
    const ready = new Promise<void>((resolve, reject) => {
      this.#whenReady = { resolve, reject }
    })
    if (this.#options.postmasterPid) {
      this.#os.nextPid = this.#options.postmasterPid
    }
    this.#postmaster = this.#spawn({
      role: 'postmaster',
      childType: PostgresProcess.PostmasterChildType,
      kind: 'postmaster',
      parentPid: 0,
    })
    if (this.#options.firstChildPid) {
      this.#os.nextPid = this.#options.firstChildPid
    }
    await ready
  }

  // ---------- sessions ----------

  /**
   * Open a session: the postmaster starts a backend process, in a worker of
   * its own, and the returned object talks to it.
   */
  async createSession(): Promise<WorkerSession> {
    if (!this.ready) {
      throw new Error('The postmaster is not running')
    }
    return this.#sessionMutex.runExclusive(async () => {
      const { port, backend } = await this.#connect()
      const session = new WorkerSession({
        port,
        backend,
        debug: this.debug,
        database: this.#options.database ?? 'postgres',
        username: this.#options.username ?? 'postgres',
        onClosed: () => this.#sessions.delete(session),
      })
      this.#sessions.add(session)
      await session._connect()
      return session
    })
  }

  /** A client connects: the postmaster accepts and launches a backend */
  async #connect(): Promise<{ port: MessagePort; backend: ProcessHandle }> {
    const { port1, port2 } = new wt.MessageChannel()
    const backend = await new Promise<ProcessHandle>((resolve) => {
      this.#pendingSessions.push({ port: port2, started: resolve })
      this.#postmaster!.send({ type: 'connect' })
    })
    return { port: port1, backend }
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
    if (!this.ready) {
      throw new Error('The postmaster is not running')
    }
    return this.#sessionMutex.runExclusive(async () => {
      const { port, backend } = await this.#connect()
      const connection = new WorkerConnection({
        port,
        backend,
        onClosed: () => this.#connections.delete(connection),
      })
      this.#connections.add(connection)
      return connection
    })
  }

  /**
   * Shut the server down: sessions are closed, then the postmaster stops
   * the other processes (a fast shutdown) and exits.
   */
  async close(): Promise<void> {
    if (this.#closed || this.#closing) return
    this.#closing = true

    for (const session of [...this.#sessions, ...this.#connections]) {
      try {
        await session.close()
      } catch (e: any) {
        this.#log('closing a session', e.toString())
      }
    }

    const postmaster = this.#postmaster!
    if (!postmaster.exited) {
      const exited = new Promise<void>((resolve) => {
        postmaster.onExit.push(() => resolve())
      })
      // SIGINT: fast shutdown
      this.#table.post(postmaster.pid, SIGINT)
      const timeout = new Promise<'timeout'>((resolve) =>
        setTimeout(() => resolve('timeout'), 30_000).unref(),
      )
      if ((await Promise.race([exited, timeout])) === 'timeout') {
        console.error('multiproc: the postmaster did not shut down, killing it')
        this.#onExit(postmaster, 137)
      }
    }
    this.#closed = true
    this.#closing = false
  }

  async [Symbol.asyncDispose]() {
    await this.close()
  }
}

/**
 * A raw connection to a backend process running in its worker: the client's
 * end of the backend's socket. Bytes written are what the backend reads,
 * and what the backend sends is passed to the data listeners as it comes.
 */
export class WorkerConnection {
  readonly #port: MessagePort
  readonly #backend: ProcessHandle
  #closed = false
  #dataListeners = new Set<(data: Uint8Array) => void>()
  #closeListeners = new Set<() => void>()

  /** @internal use `WorkerPostmaster.createConnection()` */
  constructor(args: {
    port: MessagePort
    backend: ProcessHandle
    onClosed: () => void
  }) {
    this.#port = args.port
    this.#backend = args.backend

    this.#port.on('message', (message: ClientMessage) => {
      if (message.type === 'data') {
        for (const listener of this.#dataListeners) listener(message.data)
      }
    })
    this.#backend.onExit.push(() => {
      // what the backend sent before exiting is delivered first
      setImmediate(() => {
        this.#closed = true
        this.#port.close()
        args.onClosed()
        for (const listener of this.#closeListeners) listener()
      })
    })
  }

  /** The pid of the backend process serving this connection */
  get backendPid(): number {
    return this.#backend.pid
  }

  get closed(): boolean {
    return this.#closed
  }

  /** Send bytes to the backend */
  write(data: Uint8Array): void {
    if (this.#closed || this.#backend.exited) {
      throw new Error('The connection is closed')
    }
    // a copy: the message is read later, by another thread
    this.#port.postMessage({
      type: 'data',
      data: data.slice(),
    } satisfies ClientMessage)
    // the backend sleeps while it waits for its client
    this.#backend.wake()
  }

  /** Called with what the backend sends */
  onData(listener: (data: Uint8Array) => void): () => void {
    this.#dataListeners.add(listener)
    return () => this.#dataListeners.delete(listener)
  }

  /** Called when the backend process is gone */
  onClose(listener: () => void): () => void {
    this.#closeListeners.add(listener)
    return () => this.#closeListeners.delete(listener)
  }

  /**
   * The client closes the connection: the backend reads an end of file on
   * its socket and exits. Resolves when the backend process is gone.
   */
  async close(): Promise<void> {
    if (this.#closed) return
    const closed = new Promise<void>((resolve) => {
      this.#closeListeners.add(resolve)
    })
    if (!this.#backend.exited) {
      this.#port.postMessage({ type: 'eof' } satisfies ClientMessage)
      this.#backend.wake()
    }
    await closed
  }
}

/**
 * A session: the client side of a backend process running in its worker.
 * It has the query interface of a PGlite.
 */
export class WorkerSession extends BasePGlite {
  readonly debug: DebugLevel
  readonly #port: MessagePort
  readonly #backend: ProcessHandle
  readonly #database: string
  readonly #username: string
  readonly #onClosed: () => void

  #ready = false
  #closed = false
  #queryMutex = new Mutex()
  #transactionMutex = new Mutex()
  #listenMutex = new Mutex()
  #exchangeMutex = new Mutex()
  #protocolParser = new ProtocolParser()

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
    port: MessagePort
    backend: ProcessHandle
    debug: DebugLevel
    database: string
    username: string
    onClosed: () => void
  }) {
    super(0, 0)
    this.#port = args.port
    this.#backend = args.backend
    this.debug = args.debug
    this.#database = args.database
    this.#username = args.username
    this.#onClosed = args.onClosed

    this.#port.on('message', (message: ClientMessage) => {
      if (message.type === 'data') {
        if (this.#current) {
          this.#current.chunks.push(message.data)
        } else {
          // sent by the backend on its own: notifications
          this.#parse(message.data, {})
        }
      } else if (message.type === 'idle') {
        const current = this.#current
        if (current) {
          this.#current = undefined
          current.resolve(concat(current.chunks))
        }
      }
    })
    this.#backend.onExit.push((status) => {
      this.#closed = true
      this.#ready = false
      this.#port.close()
      this.#onClosed()
      const current = this.#current
      if (current) {
        this.#current = undefined
        current.reject(
          new Error(`The backend process exited with status ${status}`),
        )
      }
    })
  }

  /** The pid of the backend process serving this session */
  get backendPid(): number {
    return this.#backend.pid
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
        this.#port.postMessage({
          type: 'data',
          data: message,
        } satisfies ClientMessage)
        // the backend sleeps while it waits for its client
        this.#backend.wake()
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
    return this.#exchange(message)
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

  // /dev/blob is not available to a session in a worker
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

  /** End the session: the backend process exits */
  async close(): Promise<void> {
    if (this.#closed) return
    await this.#transactionMutex.runExclusive(() =>
      this.#queryMutex.runExclusive(async () => {
        if (this.#closed) return
        const exited = new Promise<void>((resolve) => {
          this.#backend.onExit.push(() => resolve())
        })
        // Terminate: the backend exits instead of answering
        this.#port.postMessage({
          type: 'data',
          data: serialize.end(),
        } satisfies ClientMessage)
        this.#backend.wake()
        await exited
      }),
    )
  }

  async [Symbol.asyncDispose]() {
    await this.close()
  }

  // a session is not a Postgres process of this thread
  get Module(): PostgresMod {
    return {} as PostgresMod
  }

  protected pglite_fork(): number {
    throw new Error('Method not implemented.')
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
