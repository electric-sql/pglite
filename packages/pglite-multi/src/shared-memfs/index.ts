/**
 * An in-memory file system that several threads can use at once.
 *
 * With PGlite, as any other file system:
 *
 *   const pg = await PGlite.create({ fs: new SharedMemFS() })
 *
 * The database lives in a SharedArrayBuffer (`fs.buffer`), outside of the
 * memory of Postgres, and stays there when PGlite is closed: as long as the
 * object or the buffer is kept, it can be opened again. Multi-process PGlite
 * has all of its processes work on it.
 *
 * At any time, only one server (PGlite or WorkerPostmaster) may use it.
 *
 * In a browser, SharedArrayBuffer needs a page that is cross-origin isolated.
 */
import type { PGlite, postgresMod } from '@electric-sql/pglite'
import { EmscriptenBuiltinFilesystem } from '@electric-sql/pglite/basefs'
import { mountSharedVolume } from './emscripten.js'
import { SharedVolume } from './volume.js'

export { mountSharedVolume } from './emscripten.js'
export {
  SharedVolume,
  VolumeError,
  type SharedVolumeOptions,
} from './volume.js'

type PostgresMod = postgresMod.PostgresMod

// where a PGlite has its database
const PGDATA = '/pglite/data'

export interface SharedMemFSOptions {
  /** Use the files in this buffer, the `buffer` of another SharedMemFS */
  buffer?: SharedArrayBuffer
  /**
   * The most memory the files can take, in bytes, at most 8 GB. Memory is
   * taken as needed, but not given back when files are deleted. Default:
   * 4 GB, or less where so much cannot be reserved.
   */
  maxSize?: number
}

export class SharedMemFS extends EmscriptenBuiltinFilesystem {
  readonly volume: SharedVolume

  constructor(options: SharedMemFSOptions = {}) {
    super()
    this.volume = new SharedVolume({ ...options, lockTimeout: 1000 })
  }

  /** The memory the files are in: can be posted to other threads */
  get buffer(): SharedArrayBuffer {
    return this.volume.buffer
  }

  async init(
    pg: PGlite,
    opts: Partial<PostgresMod>,
  ): Promise<{ emscriptenOpts: Partial<PostgresMod> }> {
    this.pg = pg
    const options: Partial<PostgresMod> = {
      ...opts,
      preRun: [
        ...(opts.preRun || []),
        (mod: PostgresMod) => mountSharedVolume(mod, this.volume, PGDATA),
      ],
    }
    return { emscriptenOpts: options }
  }

  async closeFs(): Promise<void> {
    // closes the files, the volume stays
    this.pg!.Module.FS.quit()
  }
}
