import { OS } from '../processUtils.js'

/**
 * Process control blocks
 *
 * One small record per process, at a fixed place of the memory common to all
 * Postgres processes. It is what lets a process act on another one that
 * runs in a different thread: post it a signal and wake it up.
 *
 *   pid      the process using the record, 0 if free
 *   pending  bit n set: signal n was sent and is not handled yet
 *   wake     changes whenever the process has a reason to look around;
 *            a process with nothing to do sleeps on this word
 *   flag     where the InterruptPending variable of the process is, in the
 *            common memory. A process that is busy computing does not look
 *            around, but Postgres checks that variable all the time: it is
 *            set together with `pending` (see pglitec_launch.c).
 *
 * The record of a process is found from where the process lives in the
 * common memory (see OS in processUtils.ts): both use the same index.
 */
const ENTRY_WORDS = 4
const PID = 0
const PENDING = 1
const WAKE = 2
const FLAG = 3

// signal numbers (Linux / musl)
export const SIGINT = 2
export const SIGQUIT = 3
export const SIGKILL = 9
export const SIGALRM = 14
export const SIGTERM = 15
export const SIGCHLD = 17

export class ProcessTable {
  readonly #words: Int32Array
  // the whole common memory
  readonly #memory: Int32Array

  constructor(memory: WebAssembly.Memory) {
    this.#memory = new Int32Array(memory.buffer)
    this.#words = new Int32Array(
      memory.buffer,
      OS.PCB_BASE,
      OS.MAX_PROCESSES * ENTRY_WORDS,
    )
  }

  /** The record of the process living at `memoryBase` */
  static slotOf(memoryBase: number): number {
    return (memoryBase - OS.PROCESS_BASE) / OS.PROCESS_SIZE
  }

  register(slot: number, pid: number) {
    const e = slot * ENTRY_WORDS
    Atomics.store(this.#words, e + PENDING, 0)
    Atomics.store(this.#words, e + WAKE, 0)
    Atomics.store(this.#words, e + FLAG, 0)
    Atomics.store(this.#words, e + PID, pid)
  }

  unregister(slot: number) {
    Atomics.store(this.#words, slot * ENTRY_WORDS + PID, 0)
  }

  #find(pid: number): number {
    if (pid <= 0) return -1
    for (let slot = 0; slot < OS.MAX_PROCESSES; slot++) {
      if (Atomics.load(this.#words, slot * ENTRY_WORDS + PID) === pid) {
        return slot
      }
    }
    return -1
  }

  exists(pid: number): boolean {
    return this.#find(pid) !== -1
  }

  /**
   * Send a signal: mark it pending for the process and wake the process up.
   * The process runs the handler itself, the next time it looks.
   * @returns false if there is no such process
   */
  post(pid: number, signum: number): boolean {
    const slot = this.#find(pid)
    if (slot === -1) return false
    Atomics.or(this.#words, slot * ENTRY_WORDS + PENDING, 1 << signum)
    this.interrupt(slot)
    return true
  }

  /** Where the InterruptPending variable of the process is */
  setInterruptFlag(slot: number, address: number) {
    Atomics.store(this.#words, slot * ENTRY_WORDS + FLAG, address)
  }

  /**
   * Make the process look around: now if it sleeps, at its next check for
   * interrupts if it is computing.
   */
  interrupt(slot: number) {
    // (an address above 2 GB reads as a negative number)
    const address = Atomics.load(this.#words, slot * ENTRY_WORDS + FLAG) >>> 0
    if (address) Atomics.store(this.#memory, address >>> 2, 1)
    this.wake(slot)
  }

  /** The signals sent to the process since the last call, as a bit mask */
  takePending(slot: number): number {
    return Atomics.exchange(this.#words, slot * ENTRY_WORDS + PENDING, 0)
  }

  /** Give the process a reason to look around */
  wake(slot: number) {
    const w = slot * ENTRY_WORDS + WAKE
    Atomics.add(this.#words, w, 1)
    Atomics.notify(this.#words, w)
  }

  /**
   * To sleep without missing a wake-up: read this, then check that there is
   * really nothing to do, then sleep() with the value read.
   */
  wakeValue(slot: number): number {
    return Atomics.load(this.#words, slot * ENTRY_WORDS + WAKE)
  }

  /** Sleep until woken up, unless a wake-up happened since `seen` was read */
  sleep(slot: number, seen: number, timeoutMs: number) {
    Atomics.wait(
      this.#words,
      slot * ENTRY_WORDS + WAKE,
      seen,
      timeoutMs === Infinity ? undefined : Math.max(0, timeoutMs),
    )
  }
}

/** Everything a worker needs to become a Postgres process */
export interface LaunchDescriptor {
  // the memory common to all processes and the compiled pglite.wasm
  memory: WebAssembly.Memory
  wasmModule: WebAssembly.Module
  // the content of pglite.data
  fsBundle: ArrayBuffer
  pid: number
  // where the process lives in the common memory
  memoryBase: number
  // the database directory on disk
  dataDir: string
  // 'postmaster', or what the postmaster launched (EXEC_BACKEND)
  role: 'postmaster' | 'child'
  startParams?: string[]
  childType?: number
  childKind?: string
  paramFile?: string
  postmasterPid?: number
  // calls to the OS, which runs in the main thread
  osPort: MessagePort
  // a backend: its client
  clientPort?: MessagePort
  debug: number
  database: string
  username: string
}

/** worker -> OS */
export type OsRequest =
  | {
      type: 'call'
      id: number
      name: string
      args: number[]
      strings?: string[]
    }
  | { type: 'started' }
  | { type: 'exit'; status: number }
  | { type: 'idle' }
  | { type: 'log'; text: string; error: boolean }
  | { type: 'terminate'; pid: number }
  // setitimer(): interrupt the process in `ms` milliseconds (0: not anymore)
  | { type: 'alarm'; ms: number }
  // outgoing connections: the OS owns the real socket, see OutgoingSockets
  | {
      type: 'sock-open'
      id: number
      path?: string
      host?: string
      port?: number
    }
  | { type: 'sock-data'; id: number; data: Uint8Array }
  | { type: 'sock-close'; id: number }

/** OS -> worker */
export type OsMessage =
  | { type: 'reply'; id: number; result: number }
  | { type: 'connect' }
  // outgoing connections: connected (errno 0) or not, received, closed
  | { type: 'sock-opened'; id: number; errno: number }
  | { type: 'sock-data'; id: number; data: Uint8Array }
  | { type: 'sock-end'; id: number }

/** client <-> backend */
export type ClientMessage =
  | { type: 'data'; data: Uint8Array }
  // the backend has nothing more to send: it waits for the client
  | { type: 'idle' }
  // the client is gone: the backend reads an end of file on its socket
  | { type: 'eof' }
