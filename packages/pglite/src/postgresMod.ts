import PostgresModFactory from '../release/pglite'

type IDBFS = Emscripten.FileSystemType & {
  quit: () => void
  dbs: Record<string, IDBDatabase>
}

export type FS = typeof FS & {
  filesystems: {
    MEMFS: Emscripten.FileSystemType
    NODEFS: Emscripten.FileSystemType
    IDBFS: IDBFS
  }
  quit: () => void
}

export interface PostgresMod
  extends Omit<EmscriptenModule, 'preInit' | 'preRun' | 'postRun'> {
  preInit: Array<{ (mod: PostgresMod): void }>
  preRun: Array<{ (mod: PostgresMod): void }>
  postRun: Array<{ (mod: PostgresMod): void }>
  thisProgram: string
  stdin: (() => number | null) | null
  FS: FS
  setFS: (newFS: FS) => void
  wasmMemory: WebAssembly.Memory
  PROXYFS: Emscripten.FileSystemType
  PIPEFS: Emscripten.FileSystemType
  WASM_PREFIX: string
  pg_extensions: Record<string, Promise<Blob | null>>
  UTF8ToString: (ptr: number, maxBytesToRead?: number) => string
  stringToUTF8OnStack: (s: string) => number
  _pgl_set_system_fn: (system_fn: number) => void
  _pgl_set_popen_fn: (popen_fn: number) => void
  _pgl_set_pclose_fn: (pclose_fn: number) => void
  _pgl_set_send_fn: (send_fn: number) => number
  _pgl_set_recv_fn: (recv_fn: number) => number
  _pgl_set_pipe_fn: (pipe_fn: number) => number
  _pgl_set_fork_fn: (fork_fn: number) => number
  _pgl_set_kill_fn: (kill_fn: number) => number
  _pgl_set_waitpid_fn: (waitpid_fn: number) => number
  _pgl_set_sigaction_fn: (sigaction_fn: number) => number
  _pgl_set_signal_fn: (signal_fn: number) => number
  _pgl_set_getpid_fn: (getpid_fn: number) => number
  _pgl_set_socket_fn: (socket_fn: number) => number
  _pgl_set_bind_fn: (bind_fn: number) => number
  _pgl_set_listen_fn: (listen_fn: number) => number
  _pgl_set_accept_fn: (accept_fn: number) => number
  _pgl_set_close_fn: (close_fn: number) => number
  _pgl_set_poll_fn: (poll_fn: number) => number
  _pgl_set_shmget_fn: (shmget_fn: number) => number
  _pgl_set_shmat_fn: (shmat_fn: number) => number
  _pgl_set_shmdt_fn: (shmdt_fn: number) => number
  _pgl_set_shmctl_fn: (shmctl_fn: number) => number
  _pgl_set_mmap_fn: (mmap_fn: number) => number
  _pgl_set_munmap_fn: (munmap_fn: number) => number
  _pgl_set_heap_limit: (limit: number) => number
  _ShutdownXLOG: (code: number, arg: number) => void
  _pgl_freopen: (filepath: number, mode: number, stream: number) => number
  _pgl_pq_flush: () => void
  _fopen: (path: number, mode: number) => number
  _fclose: (stream: number) => number
  _fflush: (stream: number) => void
  _exit: (status: number) => void
  _open: (pathname: number, flags: number, mode: number) => number
  _pgl_proc_exit: (code: number) => number
  addFunction: (fn: CallableFunction, signature: string) => number
  removeFunction: (f: number) => void
  callMain: (args?: string[]) => number
  _PostgresMainLoopOnce: () => void
  _PostgresMainLongJmp: () => void
  _PostgresSendReadyForQueryIfNecessary: () => void
  _ProcessStartupPacket: (
    Port: number,
    ssl_done: boolean,
    gss_done: boolean,
  ) => number
  _PostmasterServerLoopOnce(): () => void
  // althought the C function returns bool, we receive in JS a number
  _IsTransactionBlock: () => number
  _pgl_setPGliteActive: (newValue: number) => number
  _pgl_setPGliteSingleMode: (newValue: number) => number
  _pgl_init_tls: () => void
  _pgl_threw_addr: () => number
  _pgl_threw_value_addr: () => number
  // the addresses extensions import from the main module, by symbol
  GOT?: Record<string, WebAssembly.Global>
  _pgl_startPGlite: () => void
  _pgl_getMyProcPort: () => number
  _pgl_sendConnData: () => void
  ENV: any
  _emscripten_force_exit: (status: number) => void
  _pgl_run_atexit_funcs: () => void
  _pq_buffer_remaining_data: () => number
  _hlp_pipe_replace: (prevFd: number, newFd: number) => number
  _hlp_trigger_new_connection: () => number
  _hlp_get_dummy_client_socket_ptr: () => number
  _malloc: (size: number) => number
  _free: (ptr: number) => void
  _hlp_pipe_init_pipes: () => number
  _set_hlp_shmem: (hlp_shmem: number) => number
  _pgl_shm_flush: () => void
  _pgl_shm_load: () => void
  _pq_endmsgread: () => void
}

type PostgresFactory<T extends PostgresMod = PostgresMod> = (
  moduleOverrides?: Partial<T>,
) => Promise<T>

/**
 * The longjmp state (__THREW__, __threwValue) is thread-local in the main
 * module, and the JS glue gives extensions a wrong address for it (see
 * pglitec.c): an extension such as plpgsql.so then never sees an error pass
 * through it. Gives them the real address. To call once the runtime is
 * initialized, before any extension is loaded.
 */
export function fixLongjmpStateForExtensions(mod: PostgresMod) {
  // first give the process thread-local storage of its own: without it
  // these variables are at the same address in every process
  mod._pgl_init_tls()
  if (!mod.GOT) return
  for (const [sym, addr] of [
    ['__THREW__', mod._pgl_threw_addr()],
    ['__threwValue', mod._pgl_threw_value_addr()],
  ] as const) {
    if (mod.GOT[sym]) mod.GOT[sym].value = addr
  }
}

export default PostgresModFactory as PostgresFactory<PostgresMod>
