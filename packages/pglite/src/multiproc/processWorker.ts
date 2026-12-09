/**
 * A Postgres process in a worker of its own.
 *
 * The worker is started by the OS (index.ts, in the main thread) with a
 * launch descriptor. It places an instance of pglite.wasm in its part of the
 * memory common to all processes and runs Postgres' main() in it: the
 * postmaster, or what the postmaster launched (EXEC_BACKEND:
 * `postgres --forkchild=<kind> <param file>`).
 *
 * main() does not return before the process exits. Because the process has a
 * thread of its own, it can wait where Postgres waits, and its main loops
 * run unmodified:
 * - poll() sleeps on the wake-up word of the process, in the common memory
 * - a signal sent by another process is a bit set in the common memory; the
 *   process runs its handler when it wakes up
 * - semaphores wait on their own memory word (pglitec_sem.c)
 *
 * While inside main() the worker never returns to its event loop, so
 * messages are fetched synchronously (receiveMessageOnPort).
 */
import * as wt from 'worker_threads'
import { pglUtils } from '@electric-sql/pglite-utils'
import PostgresModFactory, {
  fixLongjmpStateForExtensions,
  type PostgresMod,
} from '../postgresMod.js'
import { OS, PostgresProcess, type ProcessOS } from '../processUtils.js'
import { WASM_PREFIX } from '../fs/base.js'
import {
  ProcessTable,
  SIGALRM,
  SIGKILL,
  type ClientMessage,
  type LaunchDescriptor,
  type OsMessage,
  type OsRequest,
} from './shared.js'

const postgresExePath = '/pglite/bin/postgres'
const initdbExePath = '/pglite/bin/initdb'

// <poll.h>
const POLLIN = 0x001
const POLLOUT = 0x004
const POLLFD_SIZE = 8
// what pgl_recv() takes for "nothing to read for now"
const RECV_WOULD_BLOCK = -2
// longest sleep without looking around
const MAX_SLEEP_MS = 10_000

type MessagePort = wt.MessagePort
const receiveMessageOnPort = wt.receiveMessageOnPort

const d = wt.workerData as LaunchDescriptor
const osPort = d.osPort as unknown as MessagePort
const clientPort = d.clientPort as unknown as MessagePort | undefined
const table = new ProcessTable(d.memory)
const slot = ProcessTable.slotOf(d.memoryBase)
const isPostmaster = d.role === 'postmaster'

function toOs(message: OsRequest) {
  osPort.postMessage(message)
}

function log(text: string, error = false) {
  toOs({ type: 'log', text, error })
}

// ---------- messages ----------

// connection requests waiting to be accepted (postmaster)
let pendingConnects = 0
// what the client sent and Postgres did not read yet (backend)
const clientChunks: Uint8Array[] = []
let clientChunkOffset = 0
// the client was told that we wait for it
let clientKnowsWeAreIdle = false
// the client closed the connection
let clientGone = false

function onOsMessage(
  message: OsMessage,
): { id: number; result: number } | null {
  if (message.type === 'reply') {
    return message
  }
  if (message.type === 'connect') {
    pendingConnects++
  }
  return null
}

/** Fetch what arrived from the OS and the client */
function drainPorts() {
  for (;;) {
    const received = receiveMessageOnPort(osPort)
    if (!received) break
    onOsMessage(received.message as OsMessage)
  }
  if (clientPort) {
    for (;;) {
      const received = receiveMessageOnPort(clientPort)
      if (!received) break
      const message = received.message as ClientMessage
      if (message.type === 'data') {
        clientChunks.push(message.data)
        clientKnowsWeAreIdle = false
      } else if (message.type === 'eof') {
        clientGone = true
      }
    }
  }
}

/** A call to the OS, which runs in the main thread. Waits for the answer. */
let lastCallId = 0
function osCall(name: string, args: number[], strings?: string[]): number {
  const id = ++lastCallId
  toOs({ type: 'call', id, name, args, strings })
  for (;;) {
    const seen = table.wakeValue(slot)
    for (;;) {
      const received = receiveMessageOnPort(osPort)
      if (!received) break
      const reply = onOsMessage(received.message as OsMessage)
      if (reply && reply.id === id) {
        return reply.result
      }
    }
    table.sleep(slot, seen, MAX_SLEEP_MS)
  }
}

// ---------- the process ----------

class WorkerProcess extends PostgresProcess {
  mod?: PostgresMod

  get Module(): PostgresMod {
    return this.mod!
  }

  // the postmaster starts a child: the OS creates the worker
  protected pglite_fork(
    childType: number,
    childKind: string,
    paramFile: string,
  ): number {
    return osCall('fork', [childType], [childKind, paramFile])
  }

  init(mod: PostgresMod, os: ProcessOS) {
    this.mod = mod
    this.addOsFunctions(os)
  }
}

const proc = new WorkerProcess(
  d.pid,
  d.childType ?? PostgresProcess.PostmasterChildType,
)
proc.memoryBase = d.memoryBase
proc.debug = d.debug

/** Run the handlers of the signals other processes sent us */
function deliverSignals() {
  const pending = table.takePending(slot)
  if (!pending) return
  for (let signum = 1; signum < 32; signum++) {
    if (pending & (1 << signum)) {
      proc.deliverSignal(signum)
    }
  }
}

// setitimer(): the alarm is raised by the process itself when it looks
// around (a sleeping worker has no running timers)
let alarmAt = 0
function checkAlarm() {
  if (alarmAt && performance.now() >= alarmAt) {
    alarmAt = 0
    proc.deliverSignal(SIGALRM)
  }
}

/**
 * The OS as seen from this process. What only concerns the process is done
 * here; signals go through the common memory; the rest is asked to the OS.
 */
const os: ProcessOS = {
  kill(_proc, pid, signal) {
    if (signal === 0) return table.exists(pid) ? 0 : -1
    if (!table.post(pid, signal)) return -1
    if (signal === SIGKILL) {
      // not something the target handles itself
      toOs({ type: 'terminate', pid })
    }
    return 0
  },
  waitpid(_proc, pid, statusPtr, options) {
    return osCall('waitpid', [pid, statusPtr, options])
  },
  sigaction(p, signum, handler) {
    return p.setSignalHandler(signum, handler)
  },
  system(_proc, command) {
    log(`Postgres tried to execute ${command}, returning 1.`)
    return 1
  },
  popen(p, command, mode) {
    if (command.startsWith('locale -a') && mode === 'r') {
      const filePath = p.Module.stringToUTF8OnStack('/pglite/locale-a')
      const smode = p.Module.stringToUTF8OnStack(mode)
      const stream = p.Module._fopen(filePath, smode)
      p.addFd(stream)
      return stream
    }
    throw new Error(`Unhandled cmd ${command}`)
  },
  pclose(p, stream) {
    if (!p.getFds().includes(stream)) {
      throw new Error(`Unhandled pclose ${stream}`)
    }
    p.Module._fclose(stream)
    p.removeFd(stream)
    return 0
  },
  close(p, fd) {
    // A child closes descriptors it got from the postmaster by number (the
    // pipe on which the postmaster is watched, its client socket). They are
    // not open here: every process has its own descriptors.
    if (!isPostmaster && !(p.Module.FS as any).getStream(fd)) {
      return 0
    }
    // otherwise the process closes its own descriptor
    return -1
  },
  shmget(_proc, key, size, shmflg) {
    return osCall('shmget', [key, size, shmflg])
  },
  shmat(_proc, shmid, shmaddr, shmflg) {
    return osCall('shmat', [shmid, shmaddr, shmflg])
  },
  shmdt(_proc, shmaddr) {
    return osCall('shmdt', [shmaddr])
  },
  shmctl(_proc, shmid, cmd, statPtr) {
    // the OS writes the answer where statPtr points: it sees our memory
    return osCall('shmctl', [shmid, cmd, statPtr])
  },
  mmap() {
    // no shared file mappings between workers: dynamic shared memory uses
    // System V segments (dynamic_shared_memory_type=sysv)
    return 0
  },
  munmap() {
    return -1
  },
}

// ---------- poll, recv, send ----------

function clientBytesAvailable(): boolean {
  return clientChunks.length > 0
}

/**
 * poll(): what Postgres waits with (latches, sockets).
 *
 * Descriptors of this process are polled for real, without waiting. Two
 * kinds are not ours, they are numbers inherited from the postmaster:
 * - the pipe on which a child watches the postmaster: ignored
 * - the client socket of a backend: it is readable when the client has sent
 *   something, and always writable
 * If nothing is ready the process sleeps on its wake-up word; a signal, a
 * message from the client or from the OS wake it up.
 */
function poll(fdsPtr: number, nfds: number, timeout: number): number {
  fdsPtr >>>= 0 // a pointer from wasm, see OS.MEMORY_SIZE
  const mod = proc.Module as any
  const deadline = timeout < 0 ? Infinity : performance.now() + timeout
  const deathFd = isPostmaster ? -1 : mod._hlp_get_postmaster_death_fd()

  for (;;) {
    const seen = table.wakeValue(slot)

    drainPorts()
    while (pendingConnects > 0) {
      pendingConnects--
      mod._hlp_trigger_new_connection()
    }
    checkAlarm()
    deliverSignals()

    // (re)read the views: none of this grows the memory, but stay safe
    const fd32 = mod.HEAP32 as Int32Array
    const ev16 = mod.HEAP16 as Int16Array
    const clientSock = clientPort ? mod._hlp_get_client_sock() : -1
    const foreign: Array<{ at: number; fd: number; revents: number }> = []
    let waitingForClient = false
    for (let i = 0; i < nfds; i++) {
      const at = fdsPtr + i * POLLFD_SIZE
      const fd = fd32[at >>> 2]
      const events = ev16[(at + 4) >>> 1]
      let revents = 0
      if (fd >= 0 && fd === deathFd) {
        // never ready
      } else if (fd >= 0 && fd === clientSock) {
        if (events & POLLIN) {
          // (an end of file is something to read too)
          if (clientBytesAvailable() || clientGone) revents |= POLLIN
          else waitingForClient = true
        }
        if (events & POLLOUT) revents |= POLLOUT
      } else {
        continue
      }
      foreign.push({ at, fd, revents })
      fd32[at >>> 2] = -1 // poll() skips negative descriptors
    }

    let ready = mod._hlp_poll_now(fdsPtr, nfds)

    for (const f of foreign) {
      fd32[f.at >>> 2] = f.fd
      ev16[(f.at + 6) >>> 1] = f.revents
      if (f.revents) ready++
    }
    if (ready !== 0) {
      return ready
    }

    const now = performance.now()
    if (now >= deadline) {
      return 0
    }
    if (waitingForClient && !clientKnowsWeAreIdle) {
      clientKnowsWeAreIdle = true
      clientPort!.postMessage({ type: 'idle' } satisfies ClientMessage)
    }
    if (isPostmaster) {
      toOs({ type: 'idle' })
    }
    let sleepMs = Math.min(deadline - now, MAX_SLEEP_MS)
    if (alarmAt) sleepMs = Math.min(sleepMs, Math.max(0, alarmAt - now))
    table.sleep(slot, seen, sleepMs)
  }
}

/** recv() on the client socket of a backend. Never waits: poll() does. */
function recv(_fd: number, ptr: number, maxLength: number, _flags: number) {
  ptr >>>= 0
  drainPorts()
  if (!clientBytesAvailable()) {
    // 0: end of file, the client closed the connection
    return clientGone ? 0 : RECV_WOULD_BLOCK
  }
  const heap = proc.Module.HEAPU8
  let copied = 0
  while (copied < maxLength && clientChunks.length > 0) {
    const chunk = clientChunks[0]
    const n = Math.min(maxLength - copied, chunk.length - clientChunkOffset)
    heap.set(
      chunk.subarray(clientChunkOffset, clientChunkOffset + n),
      ptr + copied,
    )
    copied += n
    clientChunkOffset += n
    if (clientChunkOffset === chunk.length) {
      clientChunks.shift()
      clientChunkOffset = 0
    }
  }
  return copied
}

/** send() on the client socket of a backend */
function send(_fd: number, ptr: number, length: number, _flags: number) {
  ptr >>>= 0
  const data = proc.Module.HEAPU8.slice(ptr, ptr + length)
  clientPort?.postMessage({ type: 'data', data } satisfies ClientMessage)
  return length
}

// ---------- start ----------

async function main(): Promise<number> {
  const memoryBase = d.memoryBase
  let glueStack: { low: number; high: number } | undefined
  let wasmExports: any

  const mod = await PostgresModFactory({
    thisProgram: postgresExePath,
    WASM_PREFIX,
    arguments: [],
    noExitRuntime: true,
    wasmMemory: d.memory,
    stdin: () => null,
    print: (text: string) => log(text),
    printErr: (text: string) => log(text, true),
    instantiateWasm: (imports: any, successCallback: any) => {
      // Place the instance in this process' part of the common memory, see
      // getPostgresMod() in pglite.ts
      // The stack limits only exist in a build with stack checks (debug);
      // asking for an entry the glue cannot resolve makes it fail later.
      for (const name of ['__heap_base', '__stack_high', '__stack_low']) {
        if (typeof imports.env[name] !== 'number') continue
        imports['GOT.mem'][name].value = imports.env[name] + memoryBase
      }
      if (typeof imports.env.__stack_low === 'number') {
        glueStack = {
          low: imports.env.__stack_low,
          high: imports.env.__stack_high,
        }
      }
      // timers, see checkAlarm()
      imports.env._setitimer_js = (_which: number, timeoutMs: number) => {
        alarmAt = timeoutMs > 0 ? performance.now() + timeoutMs : 0
        return 0
      }
      pglUtils
        .instantiateWasm(
          imports,
          new URL('../../release/pglite.wasm', import.meta.url),
          d.wasmModule,
          memoryBase,
        )
        .then(({ instance, module }) => {
          wasmExports = instance.exports
          successCallback(instance, module)
        })
      return {}
    },
    getPreloadedPackage: (name: string) => {
      if (name === 'pglite.data') return d.fsBundle
      throw new Error(`Unknown package: ${name}`)
    },
    preRun: [
      () => {
        // A glue built with assertions sets the stack limits to where it
        // thinks the stack is and puts a guard there. Use our own stack.
        // (Done whatever it finds at the other place: processes start in
        // parallel and all of them write that same guard.)
        if (wasmExports.emscripten_stack_set_limits && glueStack) {
          new Uint32Array(d.memory.buffer, glueStack.low + memoryBase, 2).set([
            0x02135467, 0x89bacdfe,
          ])
          wasmExports.emscripten_stack_set_limits(
            glueStack.high + memoryBase,
            glueStack.low + memoryBase,
          )
        }
      },
      (m: PostgresMod) => {
        m.onRuntimeInitialized = () => {
          const anyMod = m as any
          anyMod._pgl_set_heap_limit(memoryBase + OS.PROCESS_SIZE)
          proc.init(m, os)
          anyMod._pgl_set_poll_fn(m.addFunction(poll, 'ipii'))
          fixLongjmpStateForExtensions(m)
          if (!isPostmaster) {
            // what read() on the postmaster death pipe answers
            // (PostmasterIsAlive(), see pglitec_read.c)
            anyMod._pgl_set_postmaster_alive_fn(
              m.addFunction(
                () =>
                  d.postmasterPid === undefined || table.exists(d.postmasterPid)
                    ? 1
                    : 0,
                'i',
              ),
            )
          }
          anyMod._pgl_set_recv_fn(m.addFunction(recv, 'iipii'))
          anyMod._pgl_set_send_fn(m.addFunction(send, 'iipii'))
        }
      },
      (m: PostgresMod) => {
        m.ENV.HOME = '/home/postgres'
        m.ENV.USER = 'postgres'
        m.ENV.LOGNAME = 'postgres'
        m.ENV.PGDATA = pglUtils.PGDATA
        m.ENV.PGUSER = d.username
        m.ENV.PGDATABASE = d.database
        m.ENV.LC_CTYPE = 'en_US.UTF-8'
        m.ENV.TZ = 'UTC'
        m.ENV.PGTZ = 'UTC'
        m.ENV.PGCLIENTENCODING = 'UTF8'
      },
      (m: PostgresMod) => {
        m.FS.chmod('/home/postgres/.pgpass', 0o0600)
        m.FS.chmod(initdbExePath, 0o0555)
        m.FS.chmod(postgresExePath, 0o0555)
      },
      (m: PostgresMod) => {
        // the database is on disk: every process sees the same files
        m.FS.mkdir(pglUtils.PGDATA)
        m.FS.mount(
          m.FS.filesystems.NODEFS,
          { root: d.dataDir },
          pglUtils.PGDATA,
        )
        // Host directories the processes see (':' separated), at the same
        // path as on the host or, as 'host=path', at another one. Postgres'
        // regression tests need it: the server reads data files and loads
        // libraries the client names, and the tests of the extensions need
        // their files in the directories of the installation.
        for (const entry of (process.env.PGLITE_HOST_MOUNTS ?? '')
          .split(':')
          .filter(Boolean)) {
          const [root, at = root] = entry.split('=')
          m.FS.mkdirTree(at)
          m.FS.mount(m.FS.filesystems.NODEFS, { root }, at)
        }
      },
    ],
  } as unknown as Partial<PostgresMod>)

  toOs({ type: 'started' })

  let args: string[]
  if (isPostmaster) {
    args = [...(d.startParams ?? []), '-D', pglUtils.PGDATA]
  } else {
    // a child starts in the postmaster's directory; the parameter file is
    // given relative to it
    mod.FS.chdir(pglUtils.PGDATA)
    args = [`--forkchild=${d.childKind}`, d.paramFile!]
  }

  try {
    return mod.callMain(args)
  } catch (e: any) {
    if (e && typeof e.status === 'number') {
      return e.status
    }
    log(
      `process ${d.pid} (${d.childKind ?? d.role}) crashed: ${e?.stack ?? e}`,
      true,
    )
    return 70
  }
}

main()
  .then((status) => toOs({ type: 'exit', status }))
  .catch((e) => {
    log(`process ${d.pid} failed to start: ${e?.stack ?? e}`, true)
    toOs({ type: 'exit', status: 71 })
  })
