/**
 * A Postgres process of multi-process PGlite: this file is what runs in the
 * worker of each process (postmaster, backends, checkpointer...).
 *
 * It instantiates pglite-multi.wasm on the memory common to all processes,
 * at the place the kernel reserved for this process, mounts the files the
 * process needs from disk and runs main(). Everything processes do with
 * each other happens in the common memory, in C: see
 * postgres-pglite/pglite/src/pglitec/pglitec_multi.h. The worker only asks
 * the main thread for what a worker cannot do itself (`WorkerRequest`).
 */
import * as wt from 'node:worker_threads'
import * as fs from 'node:fs'
import PostgresModFactory from '../../release/pglite-multi'
import type { LaunchDescriptor, WorkerRequest } from './shared.js'
import { PGDATA, PGROOT } from './shared.js'

const d = wt.workerData as LaunchDescriptor
const port = wt.parentPort!

function toMain(request: WorkerRequest) {
  port.postMessage(request)
}

function log(text: string, error = false) {
  toMain({ type: 'log', text, error })
}

// ---------- placing the instance in the common memory ----------

function i32Global(value: number, mutable: boolean): WebAssembly.Global {
  return new WebAssembly.Global({ value: 'i32', mutable }, value)
}

/**
 * The module is position independent: its static data goes where the
 * `__memory_base` import says, and its stack where `__stack_pointer`
 * points. The Emscripten glue would put every instance at the bottom of
 * the memory. Move this one `delta` bytes up, to the memory of its process.
 */
function shiftImports(imports: any, delta: number): WebAssembly.Imports {
  // The stack pointer is moved in place and not replaced: the glue hands
  // this same global to every extension (side module) it loads later.
  imports.env.__stack_pointer.value += delta
  // The other anchors of the layout are GOT entries the glue has resolved
  // already. (The stack limits only exist in a build with stack checks.)
  for (const name of ['__heap_base', '__stack_high', '__stack_low']) {
    if (typeof imports.env[name] === 'number') {
      imports['GOT.mem'][name].value = imports.env[name] + delta
    }
  }
  return {
    ...imports,
    env: {
      ...imports.env,
      __memory_base: i32Global(imports.env.__memory_base.value + delta, false),
    },
  }
}

/**
 * What the glue sees of the instance:
 * - It turns the data symbols exported by the main module into addresses by
 *   adding the memory base it knows about: move them by `delta` first.
 * - Functions wrapped at link time (-Wl,--wrap=f) are exported as `__wrap_f`
 *   only. The glue resolves what the extensions import against these
 *   exports: give them the wrapper under the name `f`.
 */
function adaptExports(
  instance: WebAssembly.Instance,
  delta: number,
): WebAssembly.Instance {
  const exports: Record<string, any> = {}
  for (const [name, value] of Object.entries(instance.exports)) {
    exports[name] =
      value instanceof WebAssembly.Global
        ? i32Global(value.value + delta, false)
        : value
  }
  for (const name of Object.keys(exports)) {
    if (name.startsWith('__wrap_') && !(name.slice(7) in exports)) {
      exports[name.slice(7)] = exports[name]
    }
  }
  return { exports } as WebAssembly.Instance
}

// ---------- fsync ----------

/**
 * fsync() or fdatasync() of a descriptor of this process. The ones of the
 * glue do nothing for files of the host: without this, "fsync = on" would
 * mean nothing.
 * @returns false if the host reported an error
 */
function syncToDisk(FS: any, fd: number, dataOnly: boolean): boolean {
  const stream = FS?.getStream(fd)
  if (!stream) return true
  try {
    if (typeof stream.nfd === 'number') {
      if (dataOnly) fs.fdatasyncSync(stream.nfd)
      else fs.fsyncSync(stream.nfd)
    } else if (stream.node?.mount?.type === FS.filesystems.NODEFS) {
      // a directory: the glue keeps no descriptor of the host for it
      const hostFd = fs.openSync(
        FS.filesystems.NODEFS.realPath(stream.node),
        'r',
      )
      try {
        fs.fsyncSync(hostFd)
      } finally {
        fs.closeSync(hostFd)
      }
    }
    return true
  } catch (e: any) {
    log(`fsync of descriptor ${fd} failed: ${e?.message ?? e}`, true)
    return false
  }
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
function socketAddress(mod: any, addr: number): { host: string; port: number } {
  const view = new DataView(d.memory.buffer)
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

async function main(): Promise<number> {
  const delta = d.memoryBase
  let stackLimits: { low: number; high: number } | undefined
  let wasmExports: any
  // the module, as soon as there is one: the imports below use it
  let mod: any = undefined

  mod = await (PostgresModFactory as any)({
    thisProgram: `${PGROOT}/bin/postgres`,
    arguments: [],
    noExitRuntime: true,
    wasmMemory: d.memory,
    // a stdin that is at its end
    stdin: () => null,
    print: (text: string) => log(text),
    printErr: (text: string) => log(text, true),
    instantiateWasm: (imports: any, successCallback: any) => {
      if (typeof imports.env.__stack_low === 'number') {
        stackLimits = {
          low: imports.env.__stack_low + delta,
          high: imports.env.__stack_high + delta,
        }
      }
      const env = imports.env
      // what the kernel asks the main thread, see pglitec_multi.h
      env.pgl_host_spawn = (slot: number) => toMain({ type: 'spawn', slot })
      env.pgl_host_kill = (slot: number) => toMain({ type: 'kill', slot })
      env.pgl_host_alarm = (slot: number, gen: number, ms: number) =>
        toMain({ type: 'alarm', slot, gen, ms })
      env.pgl_host_connect = (conn: number, addr: number, _len: number) =>
        toMain({ type: 'connect', conn, ...socketAddress(mod, addr) })
      env.fd_sync = (fd: number) => (syncToDisk(mod?.FS, fd, false) ? 0 : 29)
      env.__syscall_fdatasync = (fd: number) =>
        syncToDisk(mod?.FS, fd, true) ? 0 : -5
      // The clock of the glue has a resolution of one millisecond
      // (Date.now()). Two things done one after the other then often get
      // the same timestamp, where Postgres elsewhere can tell them apart.
      env.emscripten_date_now = () => performance.timeOrigin + performance.now()

      WebAssembly.instantiate(d.wasmModule, shiftImports(imports, delta)).then(
        (instance) => {
          wasmExports = instance.exports
          successCallback(adaptExports(instance, delta), d.wasmModule)
        },
        (e) => {
          log(`could not instantiate the module: ${e?.stack ?? e}`, true)
          process.exit(71)
        },
      )
      return {}
    },
    preRun: [
      (m: any) => {
        mod = m
        // A glue built with assertions sets the stack limits to where it
        // thinks the stack is and puts a guard there. Use our own stack.
        if (wasmExports.emscripten_stack_set_limits && stackLimits) {
          new Uint32Array(d.memory.buffer, stackLimits.low, 2).set([
            0x02135467, 0x89bacdfe,
          ])
          wasmExports.emscripten_stack_set_limits(
            stackLimits.high,
            stackLimits.low,
          )
        }
        Object.assign(m.ENV, d.env)
      },
      (m: any) => {
        // the files of the installation and the database are on disk:
        // every process sees the same ones
        const FS = m.FS
        FS.mkdir(PGROOT)
        FS.mount(FS.filesystems.NODEFS, { root: d.runtimeDir }, PGROOT)
        FS.mkdir(PGDATA)
        FS.mount(FS.filesystems.NODEFS, { root: d.dataDir }, PGDATA)
        FS.mkdirTree('/home/postgres')
        FS.writeFile('/home/postgres/.pgpass', '')
        FS.chmod('/home/postgres/.pgpass', 0o600)
        for (const [at, root] of Object.entries(d.hostMounts)) {
          FS.mkdirTree(at)
          FS.mount(FS.filesystems.NODEFS, { root }, at)
        }
      },
    ],
  })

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

main().then(
  (status) => {
    toMain({ type: 'exit', status })
    // The thread must not end by itself now: what it has just posted (its
    // last log lines) could be lost. The main thread terminates it.
    setInterval(() => {}, 1 << 30)
  },
  (e) => {
    // a crash: the main thread records it when it sees the thread end
    log(`process crashed: ${e?.stack ?? e}`, true)
    toMain({ type: 'crash' })
    setInterval(() => {}, 1 << 30)
  },
)
