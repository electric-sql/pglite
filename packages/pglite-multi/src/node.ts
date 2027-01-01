/** Multi-process PGlite on Node.js, see platform.ts */
import * as wt from 'node:worker_threads'
import * as net from 'node:net'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  CONNECT_FAILED,
  CONNECT_HOSTUNREACH,
  CONNECT_NETUNREACH,
  CONNECT_OK,
  CONNECT_REFUSED,
  CONNECT_TIMEDOUT,
  type RemotePipe,
} from './kernel.js'
import type { Files, Platform } from './platform.js'

// call stack of the thread of a process, see startWorker
const WORKER_STACK_MB = 64

class DirectoryFiles implements Files {
  readonly root: string
  constructor(root: string) {
    this.root = path.resolve(root)
  }
  attach() {
    return this.root
  }
  detach() {}
  exists(name: string) {
    return fs.existsSync(path.join(this.root, name))
  }
  read(name: string) {
    return fs.promises.readFile(path.join(this.root, name), 'utf8')
  }
}

const platform: Platform = {
  async loadModule() {
    return WebAssembly.compile(
      await fs.promises.readFile(
        new URL('../release/pglite-multi.wasm', import.meta.url),
      ),
    )
  },

  loadInstallationArchive() {
    return fs.promises.readFile(
      new URL('../release/pglite-multi-fs.tar.gz', import.meta.url),
    )
  },

  async loadFile(url, what) {
    if (url.protocol === 'file:') {
      if (!fs.existsSync(url)) throw new Error(`Could not find ${what}: ${url}`)
      return fs.promises.readFile(url)
    }
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(
        `Could not load ${what} from ${url}: status ${response.status}`,
      )
    }
    return new Uint8Array(await response.arrayBuffer())
  },

  directory: (dir) => new DirectoryFiles(dir),

  startWorker(descriptor, onRequest, onError) {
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
      name: `postgres ${descriptor.slot}`,
    })
    worker.on('message', onRequest)
    worker.on('error', onError)
    return {
      terminate: () => void worker.terminate(),
      gone: new Promise<void>((resolve) => worker.on('exit', () => resolve())),
    }
  },

  connectOut,
}

export default platform

/**
 * A process connects to another host (dblink, postgres_fdw, a
 * subscription...). A worker cannot have the socket: it does not return
 * to its event loop while Postgres runs. The socket lives here, and its
 * bytes go through the connection of the kernel the process holds.
 */
function connectOut(pipe: RemotePipe, host: string, port: number) {
  const socket = net.connect({ host, port })
  socket.setNoDelay(true)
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
  return () => socket.destroy()
}
