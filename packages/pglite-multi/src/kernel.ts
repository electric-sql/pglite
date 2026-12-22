/**
 * The frontend's view of the "kernel" of multi-process PGlite.
 *
 * All Postgres processes live in one shared WebAssembly.Memory. What an
 * operating system keeps for processes (process table, pending signals,
 * pipes, sockets) is kept in that memory by C code that runs inside the
 * processes themselves: see postgres-pglite/pglite/src/pglitec/pglitec_multi.h,
 * which describes the layout and must be kept in sync with this file.
 *
 * The main thread only does what code inside a worker cannot do:
 * - create the memory and write its configuration
 * - start and stop workers, and note the death of a worker that crashed
 * - play the client of a connection (the two byte rings of a `ClientPipe`)
 * - post a signal (timers, shutdown)
 */

export const PAGE_SIZE = 65536
const KERNEL_BASE = 0x10000
const KERNEL_MAGIC = 0x70676c4b

// words of PglKernel
const K_MAGIC = 0
const K_MEM_PAGES = 2
const K_SHARED_BASE = 3
const K_PROC_BASE = 4
const K_UNIT_SIZE = 5
const K_NUNITS = 6
const K_AUX_UNITS = 7
const K_BACKEND_UNITS = 8
const K_LOCK = 9
const K_PROCS_OFF = 11
const K_PROC_SIZE = 12
const K_UNITS_OFF = 13
const K_CONNS_OFF = 14
const K_CONN_SIZE = 15
const K_RINGS_BASE = 16
const K_RING_SIZE = 17
const K_MAX_PROCS = 18
const K_MAX_CONNS = 19
const K_ACCEPT_WAITERS = 20

// words of PglProc
const P_PID = 0
const P_PPID = 1
const P_STATE = 2
const P_EXIT_STATUS = 3
const P_PENDING = 4
const P_WAKE = 5
const P_INTR_FLAG = 6
const P_MEM_BASE = 7
const P_ALARM_GEN = 9
const P_ALARM_ARMED = 10
const P_DONE = 11

const PROC_FREE = 0
const PROC_STARTING = 1
const PROC_RUNNING = 2
const PROC_ZOMBIE = 3
const DONE_REAPED = 1
const DONE_WORKER = 2

// words of PglConn
const C_STATE = 0
const C_CLIENT_CLOSED = 1
const C_SERVER_CLOSED = 2
const C_C2S_HEAD = 3
const C_C2S_TAIL = 4
const C_S2C_HEAD = 5
const C_S2C_TAIL = 6
const C_SERVER_IDLE = 7
const C_CLIENT_WAKE = 8
const C_WAITERS = 9
const C_SERVER_PID = 12
const C_CONNECT_STATUS = 15

/** How a connection to another host ended up (PGL_CONNECT_* in C) */
export const CONNECT_OK = 1
export const CONNECT_REFUSED = -1
export const CONNECT_TIMEDOUT = -2
export const CONNECT_HOSTUNREACH = -3
export const CONNECT_NETUNREACH = -4
export const CONNECT_FAILED = -5

const CONN_FREE = 0
const CONN_SETUP = 1
const CONN_PENDING = 2

// signal numbers (Linux / musl)
export const SIGINT = 2
export const SIGQUIT = 3
export const SIGABRT = 6
export const SIGKILL = 9
export const SIGALRM = 14
export const SIGTERM = 15
export const SIGCHLD = 17
/** The signals a user can send */
export const SIGNALS = {
  SIGHUP: 1,
  SIGINT,
  SIGQUIT,
  SIGABRT,
  SIGKILL,
  SIGUSR1: 10,
  SIGUSR2: 12,
  SIGALRM,
  SIGTERM,
  SIGCHLD,
} as const

/**
 * How the common memory is divided. Sizes are in bytes and multiples of
 * 64 kB.
 */
export interface MemoryLayout {
  /** Size of the whole memory. At most 4 GB less 64 kB. */
  memorySize: number
  /** Where the shared region (Postgres' shared memory) starts */
  sharedBase: number
  /** Where the shared region ends and the process area starts */
  processBase: number
  /** The process area is handed out in units of this size */
  unitSize: number
  /** Units of an auxiliary process (checkpointer, WAL writer...) */
  auxUnits: number
  /** Units of a backend, a parallel worker or an autovacuum worker */
  backendUnits: number
}

export interface MemoryOptions {
  /** Size of the whole memory in bytes. Default: 4 GB less 64 kB. */
  memorySize?: number
  /**
   * Bytes for Postgres' shared memory (shared_buffers and friends, dynamic
   * shared memory). Default: 240 MB.
   */
  sharedMemorySize?: number
  /** Bytes of memory of an auxiliary process. Default: 64 MB. */
  auxProcessMemory?: number
  /**
   * Bytes of memory of a backend, parallel worker or autovacuum worker: all
   * a query can use. A multiple of `auxProcessMemory`. Default: 128 MB.
   */
  backendMemory?: number
}

const MB = 1024 * 1024

/**
 * 4 GB less one page is the most a 32-bit WebAssembly memory can have with
 * sizes and end addresses that still fit in 32 bits.
 */
export const MAX_MEMORY_SIZE = 4096 * MB - PAGE_SIZE

export function memoryLayout(options: MemoryOptions = {}): MemoryLayout {
  const memorySize = options.memorySize ?? MAX_MEMORY_SIZE
  const sharedBase = 16 * MB
  const processBase = sharedBase + (options.sharedMemorySize ?? 240 * MB)
  const unitSize = options.auxProcessMemory ?? 64 * MB
  const backendMemory = options.backendMemory ?? 128 * MB
  const layout: MemoryLayout = {
    memorySize,
    sharedBase,
    processBase,
    unitSize,
    auxUnits: 1,
    backendUnits: Math.round(backendMemory / unitSize),
  }
  for (const [name, value] of Object.entries(layout)) {
    if (name.endsWith('Units')) continue
    if (!Number.isInteger(value / PAGE_SIZE)) {
      throw new Error(`${name} must be a multiple of 64 kB`)
    }
  }
  if (memorySize > MAX_MEMORY_SIZE) {
    throw new Error('memorySize cannot be more than 4 GB less 64 kB')
  }
  if (backendMemory % unitSize !== 0 || backendMemory < unitSize) {
    throw new Error('backendMemory must be a multiple of auxProcessMemory')
  }
  if (unitSize < 32 * MB) {
    throw new Error('auxProcessMemory must be at least 32 MB')
  }
  if (processBase + unitSize + backendMemory > memorySize) {
    throw new Error('memorySize is too small for this layout')
  }
  return layout
}

/** How many processes fit at most (all of them backends but the first) */
export function maxProcesses(layout: MemoryLayout): number {
  const units = Math.floor(
    (layout.memorySize - layout.processBase) / layout.unitSize,
  )
  return 1 + Math.floor((units - layout.auxUnits) / layout.backendUnits)
}

/**
 * Create the memory common to all processes and write the configuration
 * the kernel reads when the postmaster boots it.
 *
 * The memory has its full size from the start and never grows: growing
 * would detach the views every process has on it. Pages that are never
 * touched cost nothing.
 */
export function createMemory(options: MemoryOptions): {
  layout: MemoryLayout
  memory: WebAssembly.Memory
} {
  const { layout, memory } = reserveMemory(options)
  const pages = layout.memorySize / PAGE_SIZE
  const k = new Uint32Array(memory.buffer, KERNEL_BASE, 24)
  k[K_MEM_PAGES] = pages
  k[K_SHARED_BASE] = layout.sharedBase
  k[K_PROC_BASE] = layout.processBase
  k[K_UNIT_SIZE] = layout.unitSize
  k[K_NUNITS] = Math.min(
    256,
    Math.floor((layout.memorySize - layout.processBase) / layout.unitSize),
  )
  k[K_AUX_UNITS] = layout.auxUnits
  k[K_BACKEND_UNITS] = layout.backendUnits
  return { layout, memory }
}

/** With no size asked for: as much as can be reserved here, from 1 GB on */
function reserveMemory(options: MemoryOptions) {
  for (let memorySize = options.memorySize ?? MAX_MEMORY_SIZE; ; ) {
    const layout = memoryLayout({ ...options, memorySize })
    const pages = memorySize / PAGE_SIZE
    try {
      const memory = new WebAssembly.Memory({
        initial: pages,
        maximum: pages,
        shared: true,
      })
      return { layout, memory }
    } catch (e) {
      if (options.memorySize || memorySize <= 1024 * MB) throw e
      memorySize = Math.floor(memorySize / (1024 * MB)) * 1024 * MB
      if (memorySize === layout.memorySize) memorySize -= 1024 * MB
    }
  }
}

export class Kernel {
  readonly memory: WebAssembly.Memory
  readonly #i32: Int32Array
  readonly #u8: Uint8Array

  constructor(memory: WebAssembly.Memory) {
    this.memory = memory
    this.#i32 = new Int32Array(memory.buffer)
    this.#u8 = new Uint8Array(memory.buffer)
  }

  #k(word: number): number {
    return Atomics.load(this.#i32, (KERNEL_BASE >>> 2) + word) >>> 0
  }

  /** Whether the postmaster has set the kernel up */
  get booted(): boolean {
    return this.#k(K_MAGIC) === KERNEL_MAGIC
  }

  get maxProcesses(): number {
    return this.#k(K_MAX_PROCS)
  }

  // ---------- processes ----------

  /** Index, in the Int32Array, of a word of a process */
  #p(slot: number, word: number): number {
    return ((this.#k(K_PROCS_OFF) + slot * this.#k(K_PROC_SIZE)) >>> 2) + word
  }

  pid(slot: number): number {
    return Atomics.load(this.#i32, this.#p(slot, P_PID))
  }

  parentPid(slot: number): number {
    return Atomics.load(this.#i32, this.#p(slot, P_PPID))
  }

  /** Where the process of this slot lives in the common memory */
  memoryBase(slot: number): number {
    return Atomics.load(this.#i32, this.#p(slot, P_MEM_BASE)) >>> 0
  }

  /** Whether the process is there: started and not exited */
  isAlive(slot: number): boolean {
    const state = Atomics.load(this.#i32, this.#p(slot, P_STATE))
    return state === PROC_STARTING || state === PROC_RUNNING
  }

  exitStatus(slot: number): number {
    return Atomics.load(this.#i32, this.#p(slot, P_EXIT_STATUS))
  }

  slotOf(pid: number): number {
    if (pid <= 0) return -1
    for (let slot = 0; slot < this.maxProcesses; slot++) {
      if (this.pid(slot) === pid && this.isAlive(slot)) return slot
    }
    return -1
  }

  /** Make a process look around: it sleeps on its wake word */
  wake(slot: number) {
    const w = this.#p(slot, P_WAKE)
    Atomics.add(this.#i32, w, 1)
    Atomics.notify(this.#i32, w)
  }

  #wakeMask(index: number) {
    for (let w = 0; w < 2; w++) {
      let mask = Atomics.load(this.#i32, index + w)
      for (let bit = 0; mask !== 0; bit++, mask >>>= 1) {
        if (mask & 1) this.wake(w * 32 + bit)
      }
    }
  }

  /**
   * Send a signal: mark it pending and make the process look. The process
   * runs the handler itself (see pglitec_multi_signal.c).
   */
  postSignal(slot: number, signum: number) {
    if (!this.isAlive(slot)) return
    Atomics.or(this.#i32, this.#p(slot, P_PENDING), 1 << signum)
    // for a process that computes: Postgres' InterruptPending
    const flag = Atomics.load(this.#i32, this.#p(slot, P_INTR_FLAG)) >>> 0
    if (flag) Atomics.store(this.#i32, flag >>> 2, 1)
    this.wake(slot)
  }

  /**
   * The timer a process set with setitimer() expired. `gen` tells which
   * setitimer() call this is about; the process may have noticed the expiry
   * itself already.
   */
  alarm(slot: number, gen: number) {
    if (Atomics.load(this.#i32, this.#p(slot, P_ALARM_GEN)) !== gen) return
    if (
      Atomics.compareExchange(this.#i32, this.#p(slot, P_ALARM_ARMED), 1, 0) ===
      1
    ) {
      this.postSignal(slot, SIGALRM)
    }
  }

  /**
   * The worker of a process is gone. If the process did not exit by itself
   * (it crashed or was killed), record that for its parent, as a death by
   * `signal`. Then its slot and memory can be used again once the parent
   * has collected the exit status.
   * @returns the wait status of the process
   */
  workerGone(slot: number, signal: number): number {
    const state = this.#p(slot, P_STATE)
    if (this.isAlive(slot)) {
      // it may have died holding the kernel lock
      const pid = this.pid(slot)
      const lock = (KERNEL_BASE >>> 2) + K_LOCK
      if (Atomics.compareExchange(this.#i32, lock, pid, 0) === pid) {
        Atomics.notify(this.#i32, lock)
      }
      Atomics.store(this.#i32, this.#p(slot, P_ALARM_ARMED), 0)
      Atomics.store(this.#i32, this.#p(slot, P_EXIT_STATUS), signal)
      Atomics.store(this.#i32, state, PROC_ZOMBIE)
      const parent = this.slotOf(this.parentPid(slot))
      if (parent !== -1) this.postSignal(parent, SIGCHLD)
    }
    const status = this.exitStatus(slot)
    const done = Atomics.or(this.#i32, this.#p(slot, P_DONE), DONE_WORKER)
    if (done & DONE_REAPED) {
      // the parent was first: it is up to us to free the slot
      const units = this.#k(K_UNITS_OFF)
      const nunits = this.#k(K_NUNITS)
      for (let u = 0; u < nunits; u++) {
        Atomics.compareExchange(this.#u8, units + u, slot + 1, 0)
      }
      Atomics.store(this.#i32, this.#p(slot, P_PID), 0)
      Atomics.store(this.#i32, state, PROC_FREE)
    }
    return status
  }

  // ---------- connections ----------

  /**
   * A client connects: queue a connection for the postmaster's accept().
   * @returns undefined if all connections are in use
   */
  connect(): ClientPipe | undefined {
    const connsOff = this.#k(K_CONNS_OFF)
    const connSize = this.#k(K_CONN_SIZE)
    const maxConns = this.#k(K_MAX_CONNS)
    for (let i = 0; i < maxConns; i++) {
      const c = (connsOff + i * connSize) >>> 2
      if (
        Atomics.compareExchange(
          this.#i32,
          c + C_STATE,
          CONN_FREE,
          CONN_SETUP,
        ) !== CONN_FREE
      ) {
        continue
      }
      for (let word = 1; word * 4 < connSize; word++) {
        Atomics.store(this.#i32, c + word, 0)
      }
      const ringSize = this.#k(K_RING_SIZE)
      const rings = this.#k(K_RINGS_BASE) + i * 2 * ringSize
      const pipe = new ClientPipe(
        this.#i32,
        this.#u8,
        c,
        rings,
        ringSize,
        (w) => this.#wakeMask(w),
      )
      Atomics.store(this.#i32, c + C_STATE, CONN_PENDING)
      this.#wakeMask((KERNEL_BASE >>> 2) + K_ACCEPT_WAITERS)
      return pipe
    }
    return undefined
  }

  /**
   * The server's end of a connection that a process opened to another host
   * (connect(), see pgl_host_connect in pglitec_multi.h).
   */
  remote(conn: number): RemotePipe {
    const c = (this.#k(K_CONNS_OFF) + conn * this.#k(K_CONN_SIZE)) >>> 2
    const ringSize = this.#k(K_RING_SIZE)
    const rings = this.#k(K_RINGS_BASE) + conn * 2 * ringSize
    return new RemotePipe(this.#i32, this.#u8, c, rings, ringSize, (w) =>
      this.#wakeMask(w),
    )
  }
}

/** Copy `n` bytes out of a ring, starting at the byte counter `from` */
function ringRead(
  u8: Uint8Array,
  ring: number,
  ringSize: number,
  from: number,
  n: number,
): Uint8Array {
  const out = new Uint8Array(n)
  const pos = from & (ringSize - 1)
  const first = Math.min(n, ringSize - pos)
  out.set(u8.subarray(ring + pos, ring + pos + first))
  out.set(u8.subarray(ring, ring + n - first), first)
  return out
}

/** Copy bytes into a ring, starting at the byte counter `to` */
function ringWrite(
  u8: Uint8Array,
  ring: number,
  ringSize: number,
  to: number,
  data: Uint8Array,
) {
  const pos = to & (ringSize - 1)
  const first = Math.min(data.length, ringSize - pos)
  u8.set(data.subarray(0, first), ring + pos)
  u8.set(data.subarray(first), ring)
}

// (Atomics.waitAsync is not in the "lib" the package is compiled with)
const waitAsync = (Atomics as any).waitAsync as (
  array: Int32Array,
  index: number,
  value: number,
) => { async: boolean; value: Promise<string> | string }

/**
 * The client's end of a connection to a backend: bytes go to the server
 * through one ring of the kernel and come back through another.
 *
 * `onActivity` is called whenever the server did something: sent bytes,
 * read bytes, went idle or closed.
 */
export class ClientPipe {
  readonly #i32: Int32Array
  readonly #u8: Uint8Array
  readonly #c: number
  readonly #c2s: number
  readonly #s2c: number
  readonly #ringSize: number
  readonly #wakeMask: (index: number) => void
  #released = false
  #watching = false

  onActivity: (() => void) | undefined

  /** @internal use `Kernel.connect()` */
  constructor(
    i32: Int32Array,
    u8: Uint8Array,
    conn: number,
    rings: number,
    ringSize: number,
    wakeMask: (index: number) => void,
  ) {
    this.#i32 = i32
    this.#u8 = u8
    this.#c = conn
    this.#c2s = rings
    this.#s2c = rings + ringSize
    this.#ringSize = ringSize
    this.#wakeMask = wakeMask
  }

  #load(word: number): number {
    return Atomics.load(this.#i32, this.#c + word) >>> 0
  }

  #wakeServer() {
    this.#wakeMask(this.#c + C_WAITERS)
  }

  /**
   * The pid of the backend process serving the connection. 0 until the
   * backend has started and looks for what the client sent.
   */
  get serverPid(): number {
    return this.#released ? 0 : this.#load(C_SERVER_PID)
  }

  /** The server closed the connection (the backend exited) */
  get serverClosed(): boolean {
    return this.#released || this.#load(C_SERVER_CLOSED) === 1
  }

  /**
   * The server has read everything it was sent and sleeps waiting for more:
   * it has nothing more to say for now.
   */
  get serverIdle(): boolean {
    // (in this order: see conn_recv() in pglitec_multi_io.c)
    const empty = this.#load(C_C2S_HEAD) === this.#load(C_C2S_TAIL)
    return empty && this.#load(C_SERVER_IDLE) === 1
  }

  /**
   * Start calling `onActivity`. The loop ends when the connection is
   * released.
   */
  watch() {
    if (this.#watching) return
    this.#watching = true
    const loop = async () => {
      while (!this.#released) {
        const seen = Atomics.load(this.#i32, this.#c + C_CLIENT_WAKE)
        this.onActivity?.()
        if (this.#released) break
        const wait = waitAsync(this.#i32, this.#c + C_CLIENT_WAKE, seen)
        if (wait.async) await wait.value
      }
    }
    void loop()
  }

  /**
   * Give the server as many of these bytes as fit in the ring now.
   * @returns the number of bytes taken; call again on activity for the rest
   */
  write(data: Uint8Array): number {
    if (this.#released) return 0
    const tail = this.#load(C_C2S_TAIL)
    const space = this.#ringSize - ((tail - this.#load(C_C2S_HEAD)) >>> 0)
    const n = Math.min(space, data.length)
    if (n === 0) return 0
    ringWrite(this.#u8, this.#c2s, this.#ringSize, tail, data.subarray(0, n))
    Atomics.store(this.#i32, this.#c + C_C2S_TAIL, (tail + n) | 0)
    this.#wakeServer()
    return n
  }

  /** Take what the server sent. @returns undefined if there is nothing */
  read(): Uint8Array | undefined {
    if (this.#released) return undefined
    const head = this.#load(C_S2C_HEAD)
    const n = (this.#load(C_S2C_TAIL) - head) >>> 0
    if (n === 0) return undefined
    const out = ringRead(this.#u8, this.#s2c, this.#ringSize, head, n)
    Atomics.store(this.#i32, this.#c + C_S2C_HEAD, (head + n) | 0)
    // the server may be waiting for room in the ring
    this.#wakeServer()
    return out
  }

  /** The client closes its end: the server reads an end of file */
  close() {
    if (this.#released) return
    Atomics.store(this.#i32, this.#c + C_CLIENT_CLOSED, 1)
    this.#wakeServer()
  }

  /**
   * Give the connection back to the kernel. Only once the server closed it,
   * or if the server never accepted it.
   * @returns false if the server still uses the connection
   */
  release(): boolean {
    if (this.#released) return true
    const state = this.#c + C_STATE
    const neverAccepted =
      Atomics.compareExchange(this.#i32, state, CONN_PENDING, CONN_SETUP) ===
      CONN_PENDING
    if (!neverAccepted && this.#load(C_SERVER_CLOSED) !== 1) return false
    this.#released = true
    Atomics.store(this.#i32, state, CONN_FREE)
    // end the watch loop
    Atomics.add(this.#i32, this.#c + C_CLIENT_WAKE, 1)
    Atomics.notify(this.#i32, this.#c + C_CLIENT_WAKE)
    return true
  }
}

/**
 * The server's end of a connection that a process opened to another host.
 * The process is the client: what it sends is read here and goes to a real
 * socket, what that socket receives is written here.
 *
 * `onActivity` is called whenever the process did something: sent bytes,
 * read bytes or closed.
 */
export class RemotePipe {
  readonly #i32: Int32Array
  readonly #u8: Uint8Array
  readonly #c: number
  readonly #c2s: number
  readonly #s2c: number
  readonly #ringSize: number
  readonly #wakeMask: (index: number) => void
  #released = false
  #whenReleased!: () => void
  /** Resolves when the connection is given back to the kernel */
  readonly released = new Promise<void>((resolve) => {
    this.#whenReleased = resolve
  })
  #watching = false

  onActivity: (() => void) | undefined

  /** @internal use `Kernel.remote()` */
  constructor(
    i32: Int32Array,
    u8: Uint8Array,
    conn: number,
    rings: number,
    ringSize: number,
    wakeMask: (index: number) => void,
  ) {
    this.#i32 = i32
    this.#u8 = u8
    this.#c = conn
    this.#c2s = rings
    this.#s2c = rings + ringSize
    this.#ringSize = ringSize
    this.#wakeMask = wakeMask
  }

  #load(word: number): number {
    return Atomics.load(this.#i32, this.#c + word) >>> 0
  }

  #wakeClient() {
    this.#wakeMask(this.#c + C_WAITERS)
  }

  /** The process closed its socket */
  get clientClosed(): boolean {
    return this.#released || this.#load(C_CLIENT_CLOSED) === 1
  }

  /** Tell the process how its connect() ended: one of CONNECT_* */
  setConnectStatus(status: number) {
    if (this.#released) return
    Atomics.store(this.#i32, this.#c + C_CONNECT_STATUS, status)
    this.#wakeClient()
  }

  /** Start calling `onActivity`, until the connection is released */
  watch() {
    if (this.#watching) return
    this.#watching = true
    const loop = async () => {
      while (!this.#released) {
        const seen = Atomics.load(this.#i32, this.#c + C_CLIENT_WAKE)
        this.onActivity?.()
        if (this.#released) break
        const wait = waitAsync(this.#i32, this.#c + C_CLIENT_WAKE, seen)
        if (wait.async) await wait.value
      }
    }
    void loop()
  }

  /** Take what the process sent. @returns undefined if there is nothing */
  read(): Uint8Array | undefined {
    if (this.#released) return undefined
    const head = this.#load(C_C2S_HEAD)
    const n = (this.#load(C_C2S_TAIL) - head) >>> 0
    if (n === 0) return undefined
    const out = ringRead(this.#u8, this.#c2s, this.#ringSize, head, n)
    Atomics.store(this.#i32, this.#c + C_C2S_HEAD, (head + n) | 0)
    // the process may be waiting for room in the ring
    this.#wakeClient()
    return out
  }

  /**
   * Give the process as many of these bytes as fit in the ring now.
   * @returns the number of bytes taken; call again on activity for the rest
   */
  write(data: Uint8Array): number {
    if (this.#released) return 0
    const tail = this.#load(C_S2C_TAIL)
    const space = this.#ringSize - ((tail - this.#load(C_S2C_HEAD)) >>> 0)
    const n = Math.min(space, data.length)
    if (n === 0) return 0
    ringWrite(this.#u8, this.#s2c, this.#ringSize, tail, data.subarray(0, n))
    Atomics.store(this.#i32, this.#c + C_S2C_TAIL, (tail + n) | 0)
    this.#wakeClient()
    return n
  }

  /** The other host closed: the process reads an end of file */
  close() {
    if (this.#released) return
    Atomics.store(this.#i32, this.#c + C_SERVER_CLOSED, 1)
    this.#wakeClient()
  }

  /**
   * Give the connection back to the kernel, once the process closed its
   * socket.
   * @returns false if the process still has it open
   */
  release(): boolean {
    if (this.#released) return true
    if (this.#load(C_CLIENT_CLOSED) !== 1) return false
    this.#released = true
    this.#whenReleased()
    Atomics.store(this.#i32, this.#c + C_STATE, CONN_FREE)
    // end the watch loop
    Atomics.add(this.#i32, this.#c + C_CLIENT_WAKE, 1)
    Atomics.notify(this.#i32, this.#c + C_CLIENT_WAKE)
    return true
  }
}
