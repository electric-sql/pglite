/** Multi-process PGlite in a browser, see platform.ts */
import {
  CONNECT_FAILED,
  CONNECT_OK,
  CONNECT_REFUSED,
  type RemotePipe,
} from './kernel.js'
import type { ConnectOutOptions, Platform } from './platform.js'
import type { WebWorkerMessage } from './shared.js'

async function download(url: URL): Promise<Response> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Could not load ${url}: status ${response.status}`)
  }
  return response
}

const platform: Platform = {
  async loadModule() {
    if (!globalThis.crossOriginIsolated) {
      throw new Error(
        'Multi-process PGlite needs a page that is cross-origin isolated: serve ' +
          'it with the headers "Cross-Origin-Opener-Policy: same-origin" and ' +
          '"Cross-Origin-Embedder-Policy: require-corp".',
      )
    }
    const response = await download(
      new URL('../release/pglite-multi.wasm', import.meta.url),
    )
    // (not compileStreaming(): it insists on the right Content-Type)
    return WebAssembly.compile(await response.arrayBuffer())
  },

  async loadInstallationArchive() {
    const response = await download(
      new URL('../release/pglite-multi-fs.tar.gz', import.meta.url),
    )
    return new Uint8Array(await response.arrayBuffer())
  },

  async loadFile(url, what) {
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(
        `Could not load ${what} from ${url}: status ${response.status}`,
      )
    }
    return new Uint8Array(await response.arrayBuffer())
  },

  directory() {
    throw new Error('There are no directories in a browser')
  },

  startWorker(descriptor, onRequest, onError) {
    const worker = new Worker(new URL('./worker-web.js', import.meta.url), {
      type: 'module',
    })
    // A worker does not tell when it ends. But it holds a lock from before it
    // does anything until its end, however that comes about.
    const lock = `pglite-process-${crypto.randomUUID()}`
    let whenGone!: () => void
    const gone = new Promise<void>((resolve) => {
      whenGone = resolve
    })
    let started = false
    let waiting = false
    const waitForEnd = () => {
      if (waiting) return
      waiting = true
      void navigator.locks.request(lock, () => {
        whenGone()
        // a worker terminated before it had the lock must not get it now and
        // start after all: keep it
        return started ? undefined : new Promise(() => {})
      })
    }
    const terminate = () => {
      worker.terminate()
      waitForEnd()
    }
    worker.onmessage = ({ data }: MessageEvent<WebWorkerMessage>) => {
      if (data.type === 'locked') {
        started = true
        waitForEnd()
      } else {
        onRequest(data)
      }
    }
    worker.onerror = (e) => {
      // it could not be loaded, or something is wrong with it
      onError(e.error ?? e.message ?? 'the worker could not be started')
      terminate()
    }
    worker.postMessage({ descriptor, lock })
    return { terminate, gone }
  },

  connectOut,
}

/**
 * A process connects to another host. A page cannot open TCP connections:
 * the bytes go through a WebSocket that forwards them to that host. The
 * WebSocket lives here and not in the worker, which does not return to its
 * event loop while Postgres runs.
 */
function connectOut(
  pipe: RemotePipe,
  host: string,
  port: number,
  { webSocketUrl = (host) => `wss://${host}/v2` }: ConnectOutOptions,
) {
  let socket: WebSocket
  try {
    socket = new WebSocket(
      typeof webSocketUrl === 'string'
        ? webSocketUrl
        : webSocketUrl(host, port),
    )
  } catch {
    // not an address of a WebSocket
    pipe.setConnectStatus(CONNECT_FAILED)
    pipe.onActivity = () => {
      if (pipe.clientClosed) pipe.release()
    }
    pipe.watch()
    return () => {}
  }
  socket.binaryType = 'arraybuffer'
  // received from the other host, not yet taken by the process
  const incoming: Uint8Array[] = []
  let ended = false
  let connected = false

  const pump = () => {
    // (read before looking: nothing is sent after the process closed)
    const closed = pipe.clientClosed
    // process -> host
    if (connected && !ended) {
      for (let chunk; (chunk = pipe.read()); ) socket.send(chunk)
    }
    if (closed) {
      // the process closed its socket: what it sent last still goes out
      socket.close()
      pipe.release()
      return
    }
    if (!connected) return
    // host -> process, as fast as the process reads (a WebSocket cannot be
    // told to wait: the rest stays here)
    while (incoming.length > 0) {
      const n = pipe.write(incoming[0])
      if (n < incoming[0].length) {
        incoming[0] = incoming[0].subarray(n)
        break
      }
      incoming.shift()
    }
    if (incoming.length === 0 && ended) pipe.close()
  }

  socket.onopen = () => {
    connected = true
    pipe.setConnectStatus(CONNECT_OK)
    pump()
  }
  socket.onmessage = ({ data }) => {
    incoming.push(
      typeof data === 'string'
        ? new TextEncoder().encode(data)
        : new Uint8Array(data as ArrayBuffer),
    )
    pump()
  }
  socket.onclose = () => {
    // (a browser does not say why a WebSocket could not be opened)
    if (!connected) pipe.setConnectStatus(CONNECT_REFUSED)
    // what was received before is still for the process to read
    ended = true
    if (connected) pump()
  }
  pipe.onActivity = pump
  pipe.watch()
  return () => socket.close()
}

export default platform
