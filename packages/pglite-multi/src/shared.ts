/**
 * What the main thread and the worker of a process tell each other.
 * See index.ts (main thread) and process.ts (worker).
 */

/** Where the files of the installation are for a process */
export const PGROOT = '/pglite'
/** Where the database directory is for a process */
export const PGDATA = '/pgdata'

/**
 * Files a process mounts: a directory on disk, or the files in memory of a
 * SharedVolume and which client of it the process is
 */
export type FileSource = string | { buffer: SharedArrayBuffer; client: number }

/** Everything a worker needs to become a Postgres process */
export interface LaunchDescriptor {
  /** The memory common to all processes */
  memory: WebAssembly.Memory
  /** The compiled pglite-multi.wasm */
  wasmModule: WebAssembly.Module
  /** The slot of the process in the kernel's process table */
  slot: number
  /** Where the process lives in the common memory */
  memoryBase: number
  /**
   * The arguments of main() for the postmaster. A child gets its own from
   * the kernel (`--forkchild=<kind> <parameter file>`).
   */
  args?: string[]
  /** Environment variables of the process */
  env: Record<string, string>
  /** The files of the installation (PGROOT) */
  installation: FileSource
  /** The database directory (PGDATA) */
  database: FileSource
  /** More host directories the process sees: path in the process -> host */
  hostMounts: Record<string, string>
}

/** worker -> main thread */
export type WorkerRequest =
  // the process is about to run main()
  | { type: 'started' }
  // main() returned or the process called exit()
  | { type: 'exit'; status: number }
  // the process died of an error
  | { type: 'crash' }
  | { type: 'log'; text: string; error: boolean }
  // the kernel asks for a worker for the process it put in this slot
  | { type: 'spawn'; slot: number }
  // SIGKILL for the process in this slot
  | { type: 'kill'; slot: number }
  // setitimer(): post SIGALRM to the process in `ms` milliseconds
  // (0: not anymore). `gen` identifies the timer.
  | { type: 'alarm'; slot: number; gen: number; ms: number }
  // connect(): open a socket to host:port and relay between it and the
  // server's end of this connection of the kernel
  | { type: 'connect'; conn: number; host: string; port: number }

/** What the worker of a browser posts */
export type WebWorkerMessage =
  | WorkerRequest
  // it holds the lock that tells when it ends
  | { type: 'locked' }
