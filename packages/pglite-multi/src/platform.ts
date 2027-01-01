/**
 * What multi-process PGlite needs from where it runs: node.ts and web.ts
 * implement it, for Node.js and for browsers. The rest is the same for both.
 */
import type { SharedVolume } from './shared-memfs/volume.js'
import type { RemotePipe } from './kernel.js'
import type { FileSource, LaunchDescriptor, WorkerRequest } from './shared.js'

/** The thread of a Postgres process */
export interface ProcessWorker {
  /** Stop the thread, whatever it is doing */
  terminate(): void
  /**
   * Resolves when the thread has ended, for whatever reason: it runs nothing
   * anymore, and its memory can be used for something else.
   */
  readonly gone: Promise<void>
}

/** Files all processes see: the database, or the installation */
export interface Files {
  /** A new process is going to use them: what it has to mount */
  attach(): FileSource
  /** The process is gone */
  detach(source: FileSource): void
  exists(path: string): boolean
  /** The content of a text file. Rejects if it cannot be read now. */
  read(path: string): Promise<string>
}

/** Where a WebSocket that forwards the bytes to host:port is */
export type WebSocketUrl = string | ((host: string, port: number) => string)

export interface ConnectOutOptions {
  /** Browsers: see `webSocketUrl` of WorkerPostmasterOptions */
  webSocketUrl?: WebSocketUrl
}

export interface Platform {
  /** Postgres: pglite-multi.wasm */
  loadModule(): Promise<WebAssembly.Module>
  /**
   * The archive of the files Postgres needs besides the database (share/,
   * lib/...): pglite-multi-fs.tar.gz. See installation.ts.
   */
  loadInstallationArchive(): Promise<Uint8Array>
  /**
   * The content of a file
   * @param what for the message of the error if it cannot be loaded
   */
  loadFile(url: URL, what: string): Promise<Uint8Array>
  /** The database directory on disk */
  directory(path: string): Files
  startWorker(
    descriptor: LaunchDescriptor,
    onRequest: (request: WorkerRequest) => void,
    onError: (error: unknown) => void,
  ): ProcessWorker
  /**
   * A process connects to another host: relay between its end of the
   * connection and a real socket.
   * @returns a function that closes the socket
   */
  connectOut(
    pipe: RemotePipe,
    host: string,
    port: number,
    options: ConnectOutOptions,
  ): () => void
}

/** Files in a SharedVolume */
export class VolumeFiles implements Files {
  constructor(readonly volume: SharedVolume) {}

  attach(): FileSource {
    return { buffer: this.volume.buffer, client: this.volume.attach() }
  }

  detach(source: FileSource) {
    if (typeof source !== 'string') this.volume.detach(source.client)
  }

  exists(path: string): boolean {
    return this.volume.stat(path) !== undefined
  }

  async read(path: string): Promise<string> {
    const content = this.volume.readFile(path)
    if (!content) throw new Error(`${path} does not exist`)
    return new TextDecoder().decode(content)
  }
}
