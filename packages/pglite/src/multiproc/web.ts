/** Multi-process PGlite in a browser, see platform.ts */
import { untar, DIRTYPE, LNKTYPE, REGTYPE } from 'tinytar'
import { unzip } from '../fs/tarUtils.js'
import { S_IFDIR, S_IFREG, SharedVolume } from '../fs/shared-memfs/volume.js'
import { CONNECT_NETUNREACH } from './kernel.js'
import { VolumeFiles, type Platform } from './platform.js'
import type { WebWorkerMessage } from './shared.js'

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
      new URL('../../release/pglite-multi.wasm', import.meta.url),
    )
    // (not compileStreaming(): it insists on the right Content-Type)
    return WebAssembly.compile(await response.arrayBuffer())
  },

  async installation() {
    const response = await download(
      new URL('../../release/pglite-multi-fs.tar.gz', import.meta.url),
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

  connectOut(pipe) {
    // there are no sockets
    pipe.setConnectStatus(CONNECT_NETUNREACH)
    pipe.onActivity = () => {
      if (pipe.clientClosed) pipe.release()
    }
    pipe.watch()
    return () => {}
  },
}

export default platform
