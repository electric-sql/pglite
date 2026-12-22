/** Multi-process PGlite in a browser, see platform.ts */
import { untar, DIRTYPE, LNKTYPE, REGTYPE } from 'tinytar'
import { SharedVolume } from './shared-memfs/volume.js'
import {
  CONNECT_FAILED,
  CONNECT_OK,
  CONNECT_REFUSED,
  type RemotePipe,
} from './kernel.js'
import {
  VolumeFiles,
  type ConnectOutOptions,
  type Platform,
} from './platform.js'
import type { WebWorkerMessage } from './shared.js'

// file types in the mode of a file (st_mode)
const S_IFDIR = 0o040000
const S_IFREG = 0o100000

const unzip = async (data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([data as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer(),
  )

async function download(url: URL): Promise<Response> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Could not load ${url}: status ${response.status}`)
  }
  return response
}

/** Unpack a tar archive in a new volume */
function unpack(tarball: Uint8Array): SharedVolume {
  const volume = new SharedVolume({ lockTimeout: 1000 })
  const split = (path: string) => {
    const names = path.split('/').filter((name) => name && name !== '.')
    return { dirs: names.slice(0, -1), name: names.at(-1) }
  }
  const directory = (names: string[]) => {
    let dir = volume.root
    for (const name of names) {
      dir =
        volume.lookup(dir, name) ?? volume.create(dir, name, S_IFDIR | 0o755)
    }
    return dir
  }
  const files = untar(tarball)
  for (const file of files) {
    const { dirs, name } = split(file.name)
    if (!name) continue
    if (file.type === DIRTYPE) {
      directory([...dirs, name])
    } else if (file.type === REGTYPE || file.type === undefined) {
      const mode = S_IFREG | ((file.mode ?? 0o644) & 0o777)
      const created = volume.create(directory(dirs), name, mode)
      const data = file.data ?? new Uint8Array(0)
      volume.write(created, data, 0, data.length, 0)
    }
  }
  // hard links (time zones that are aliases of another one): copies
  for (const file of files) {
    if (file.type !== LNKTYPE || !file.linkName) continue
    const { dirs, name } = split(file.name)
    const data = volume.readFile(file.linkName)
    if (!name || !data) continue
    const copy = volume.create(directory(dirs), name, S_IFREG | 0o644)
    volume.write(copy, data, 0, data.length, 0)
  }
  return volume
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

  async installation() {
    const response = await download(
      new URL('../release/pglite-multi-fs.tar.gz', import.meta.url),
    )
    let archive = new Uint8Array(await response.arrayBuffer())
    // some servers send it as compressed content: it is unpacked already
    if (archive[0] === 0x1f && archive[1] === 0x8b) {
      archive = await unzip(archive)
    }
    return new VolumeFiles(unpack(archive))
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
