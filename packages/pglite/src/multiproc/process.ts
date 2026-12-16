/**
 * A Postgres process of multi-process PGlite: what runs in the worker of
 * each process (postmaster, backends, checkpointer...). Started by worker.ts
 * on Node.js, and by worker-web.ts in a browser.
 *
 * It instantiates pglite-multi.wasm on the memory common to all processes,
 * at the place the kernel reserved for this process, mounts the files the
 * process needs from disk and runs main(). Everything processes do with
 * each other happens in the common memory, in C: see
 * postgres-pglite/pglite/src/pglitec/pglitec_multi.h. The worker only asks
 * the main thread for what a worker cannot do itself (`WorkerRequest`).
 */
import { mountSharedVolume } from '../fs/shared-memfs/emscripten.js'
import { SharedVolume } from '../fs/shared-memfs/volume.js'
import PostgresModFactory from '../../release/pglite-multi'
import type { FileSource, LaunchDescriptor, WorkerRequest } from './shared.js'
import { PGDATA, PGROOT } from './shared.js'

/** What the process needs from the worker it runs in */
export interface ProcessHost {
  post(request: WorkerRequest): void
  /**
   * fsync() or fdatasync() of a file of the process, if there is a disk.
   * @returns false if the disk reported an error
   */
  sync?(mod: any, fd: number, dataOnly: boolean): boolean
  /** Whether the call stack of the worker is nearly full, if it is small */
  callStackLow?(): boolean
}

// ---------- placing the instance in the common memory ----------

function i32Global(value: number, mutable: boolean): WebAssembly.Global {
  return new WebAssembly.Global({ value: 'i32', mutable }, value)
}

/** Size of the stack of a process (a multiple of 16) */
const STACK_SIZE = 8 * 1024 * 1024

const align16 = (n: number) => Math.ceil(n / 16) * 16

/**
 * How much static data the module has and how many functions go in its
 * table: the start of its `dylink.0` section
 * (https://github.com/WebAssembly/tool-conventions/blob/main/DynamicLinking.md).
 */
function dylinkInfo(module: WebAssembly.Module): {
  memorySize: number
  memoryAlign: number
  tableSize: number
} {
  const bytes = new Uint8Array(
    WebAssembly.Module.customSections(module, 'dylink.0')[0],
  )
  let pos = 0
  const uleb = () => {
    let result = 0
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[pos++]
      result |= (byte & 0x7f) << shift
      if (!(byte & 0x80)) return result >>> 0
    }
  }
  // subsections: type, size, content. WASM_DYLINK_MEM_INFO is 1.
  while (pos < bytes.length) {
    const type = uleb()
    const size = uleb()
    if (type === 1) {
      const memorySize = uleb()
      const memoryAlign = 2 ** uleb()
      return { memorySize, memoryAlign, tableSize: uleb() }
    }
    pos += size
  }
  throw new Error('pglite-multi.wasm is not position independent')
}

/** Where the parts of this process are in the common memory */
interface Layout {
  /** its static data, followed by the stack and the heap */
  memoryBase: number
  stackLow: number
  stackHigh: number
  heapBase: number
  tableSize: number
}

function layoutAt(base: number, module: WebAssembly.Module): Layout {
  const info = dylinkInfo(module)
  // the first 1 kB stays unused, as in any Emscripten program
  const start = base + 1024
  const memoryBase = Math.ceil(start / info.memoryAlign) * info.memoryAlign
  const stackLow = align16(memoryBase + info.memorySize)
  const stackHigh = stackLow + STACK_SIZE
  return {
    memoryBase,
    stackLow,
    stackHigh,
    heapBase: stackHigh,
    tableSize: info.tableSize,
  }
}

/**
 * The module is position independent: its static data goes where the
 * `__memory_base` import says, its stack where `__stack_pointer` points and
 * its functions in the table it is given. The glue only has placeholders
 * for these (postgres-pglite/pglite/src/js/library-multi.js).
 */
function placeImports(
  imports: any,
  table: WebAssembly.Table,
  layout: Layout,
): WebAssembly.Imports {
  // The stack pointer and the table are changed in place and not replaced:
  // the glue hands the same objects to every extension it loads later.
  imports.env.__stack_pointer.value = layout.stackHigh
  table.grow(layout.tableSize)
  imports.env.__indirect_function_table = table
  const got = imports['GOT.mem']
  got.__heap_base.value = layout.heapBase
  got.__stack_low.value = layout.stackLow
  got.__stack_high.value = layout.stackHigh
  return {
    ...imports,
    env: {
      ...imports.env,
      __memory_base: i32Global(layout.memoryBase, false),
    },
  }
}

/**
 * What the glue sees of the instance:
 * - The data symbols exported by the module are relative to its memory
 *   base, and the glue takes them for addresses: make them addresses.
 * - Functions wrapped at link time (-Wl,--wrap=f) are exported as `__wrap_f`
 *   only. The glue resolves what the extensions import against these
 *   exports: give them the wrapper under the name `f`.
 */
function adaptExports(
  instance: WebAssembly.Instance,
  memoryBase: number,
): WebAssembly.Instance {
  const exports: Record<string, any> = {}
  for (const [name, value] of Object.entries(instance.exports)) {
    exports[name] =
      value instanceof WebAssembly.Global
        ? i32Global(value.value + memoryBase, false)
        : value
  }
  for (const name of Object.keys(exports)) {
    if (name.startsWith('__wrap_') && !(name.slice(7) in exports)) {
      exports[name.slice(7)] = exports[name]
    }
  }
  return { exports } as WebAssembly.Instance
}

// ---------- outgoing connections ----------

const AF_INET6 = 10

/**
 * Host and port of a `struct sockaddr_in` or `sockaddr_in6` of the process.
 *
 * getaddrinfo() of the Emscripten glue does not resolve names: it makes an
 * address up for every name. If this is such an address, the name it
 * stands for is returned, and resolved where the socket is opened.
 */
function socketAddress(
  memory: WebAssembly.Memory,
  mod: any,
  addr: number,
): { host: string; port: number } {
  const view = new DataView(memory.buffer)
  const family = view.getUint16(addr, true)
  const port = view.getUint16(addr + 2, false)
  let ip: string
  if (family === AF_INET6) {
    const groups: string[] = []
    for (let i = 0; i < 8; i++) {
      groups.push(view.getUint16(addr + 8 + i * 2, false).toString(16))
    }
    ip = groups.join(':')
  } else {
    ip = [0, 1, 2, 3].map((i) => view.getUint8(addr + 4 + i)).join('.')
  }
  return { host: mod?.pglLookupAddr?.(ip) ?? ip, port }
}

// ---------- start ----------

/**
 * Run the process until it exits.
 * @returns its exit status. Rejects if it crashes.
 */
export async function runProcess(
  d: LaunchDescriptor,
  host: ProcessHost,
): Promise<number> {
  const toMain = host.post
  const log = (text: string, error = false) =>
    toMain({ type: 'log', text, error })
  const layout = layoutAt(d.memoryBase, d.wasmModule)
  let instantiationFailed!: (e: unknown) => void
  const failure = new Promise<never>((_, reject) => {
    instantiationFailed = reject
  })
  // the module, as soon as there is one: the imports below use it
  let mod: any = undefined

  const options: any = {
    thisProgram: `${PGROOT}/bin/postgres`,
    arguments: [],
    noExitRuntime: true,
    wasmMemory: d.memory,
    // a stdin that is at its end
    stdin: () => null,
    print: (text: string) => log(text),
    printErr: (text: string) => log(text, true),
    instantiateWasm: (imports: any, successCallback: any) => {
      const env = imports.env
      // what the kernel asks the main thread, see pglitec_multi.h
      env.pgl_host_spawn = (slot: number) => toMain({ type: 'spawn', slot })
      env.pgl_host_call_stack_low = () => (host.callStackLow?.() ? 1 : 0)
      env.pgl_host_kill = (slot: number) => toMain({ type: 'kill', slot })
      env.pgl_host_alarm = (slot: number, gen: number, ms: number) =>
        toMain({ type: 'alarm', slot, gen, ms })
      env.pgl_host_connect = (conn: number, addr: number, _len: number) =>
        toMain({ type: 'connect', conn, ...socketAddress(d.memory, mod, addr) })
      // (those of the glue do nothing for files of the host: without this,
      // "fsync = on" would mean nothing)
      const sync = (fd: number, dataOnly: boolean) =>
        host.sync?.(mod, fd, dataOnly) ?? true
      env.fd_sync = (fd: number) => (sync(fd, false) ? 0 : 29)
      env.__syscall_fdatasync = (fd: number) => (sync(fd, true) ? 0 : -5)
      // The clock of the glue has a resolution of one millisecond
      // (Date.now()). Two things done one after the other then often get
      // the same timestamp, where Postgres elsewhere can tell them apart.
      env.emscripten_date_now = () => performance.timeOrigin + performance.now()

      WebAssembly.instantiate(
        d.wasmModule,
        // (the glue has put its table in the options)
        placeImports(imports, options.wasmTable, layout),
      ).then(
        (instance) => {
          successCallback(
            adaptExports(instance, layout.memoryBase),
            d.wasmModule,
          )
        },
        // (the glue does not take an error)
        instantiationFailed,
      )
      return {}
    },
    preRun: [
      (m: any) => {
        mod = m
        Object.assign(m.ENV, d.env)
      },
      (m: any) => {
        // every process sees the same files of the installation and the
        // database
        const FS = m.FS
        const mount = (source: FileSource, at: string) => {
          FS.mkdirTree(at)
          if (typeof source === 'string') {
            FS.mount(m.NODEFS, { root: source }, at)
          } else {
            mountSharedVolume(m, new SharedVolume(source), at)
          }
        }
        mount(d.installation, PGROOT)
        mount(d.database, PGDATA)
        FS.mkdirTree('/home/postgres')
        FS.writeFile('/home/postgres/.pgpass', '')
        FS.chmod('/home/postgres/.pgpass', 0o600)
        for (const [at, root] of Object.entries(d.hostMounts)) mount(root, at)
      },
    ],
  }
  mod = await Promise.race([(PostgresModFactory as any)(options), failure])

  // Become the process the kernel has in this slot. The postmaster is the
  // first process: it sets the kernel up.
  if (d.args) mod._pgl_kernel_boot()
  mod._pgl_proc_start(d.slot)
  // The longjmp state (__THREW__, __threwValue) is thread-local in the main
  // module, and the glue gives the extensions a wrong address for it: an
  // extension such as plpgsql.so would never see an error pass through it.
  if (mod.GOT) {
    for (const [sym, addr] of [
      ['__THREW__', mod._pgl_threw_addr()],
      ['__threwValue', mod._pgl_threw_value_addr()],
    ] as const) {
      if (mod.GOT[sym]) mod.GOT[sym].value = addr
    }
  }
  mod._pgl_register_interrupt_flag()
  toMain({ type: 'started' })

  // a child was launched with `--forkchild=<kind> <parameter file>`
  const args = d.args ?? [
    mod.UTF8ToString(mod._pgl_proc_arg(1)),
    mod.UTF8ToString(mod._pgl_proc_arg(2)),
  ]
  try {
    return mod.callMain(args)
  } catch (e: any) {
    if (e && typeof e.status === 'number') {
      return e.status
    }
    throw e
  }
}
