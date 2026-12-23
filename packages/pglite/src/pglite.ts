import { Mutex } from 'async-mutex'
import { BasePGlite } from './base.js'
import {
  copyToFS,
  loadExtensionBundle,
  loadExtensions,
} from './extensionUtils.js'
import { type Filesystem, loadFs, parseDataDir } from './fs/index.js'
import { MemoryFS } from './fs/memoryfs.js'
import { DumpTarCompressionOptions, loadTar } from './fs/tarUtils.js'
import type {
  DebugLevel,
  ExecProtocolOptions,
  ExecProtocolOptionsStream,
  ExecProtocolResult,
  Extensions,
  PGliteInterface,
  PGliteInterfaceExtensions,
  PGliteOptions,
  QueryOptions,
  Results,
  Transaction,
} from './interface.js'
import PostgresModFactory, { type PostgresMod } from './postgresMod.js'

// Importing the source as the built version is not ESM compatible
import { Parser as ProtocolParser, serialize } from '@electric-sql/pg-protocol'
import {
  BackendMessage,
  DatabaseError,
  NoticeMessage,
  NotificationResponseMessage,
} from '@electric-sql/pg-protocol/messages'

import {
  ICU_DATA_PATH,
  initdb,
  INITDB_EXE_PATH,
  PG_ROOT,
  PGDATA,
  POSTGRES_EXE_PATH,
} from './initdb'

import { pglUtils } from '@electric-sql/pglite-utils'

const EVENT_TRIGGER_RE = /\bCREATE\s+EVENT\s+TRIGGER\b/i

function quoteIdent(id: string): string {
  return '"' + id.replace(/"/g, '""') + '"'
}

let sharedHost: PGlite | null = null
let sharedHostPromise: Promise<PGlite> | null = null
let sharedActiveOwner: PGlite | null = null
function setSharedActiveOwner(owner: PGlite | null): void {
  sharedActiveOwner = owner
}
let sharedSchemaSeq = 0

function isLightweightMemoryOpts(options: PGliteOptions): boolean {
  if (
    (options.dataDir && options.dataDir !== 'memory://') ||
    options.fs ||
    options.loadDataDir ||
    options.pgDataProxyFs ||
    options.noInitDb ||
    options.icuDataDir ||
    options.postgresqlconf ||
    options.startParams ||
    options.initDbStartParams ||
    options.username ||
    options.database ||
    options.initialMemory ||
    options.pgliteWasmModule ||
    options.initdbWasmModule ||
    options.fsBundle ||
    options.onStdout ||
    options.onStderr ||
    options.debug ||
    options.parsers ||
    options.serializers
  ) {
    return false
  }
  if (options.extensions) {
    for (const ext of Object.values(options.extensions)) {
      if (ext instanceof URL || ext.name !== 'Live Queries') {
        return false
      }
    }
  }
  return true
}

function getSharedHost(): Promise<PGlite> {
  if (sharedHost && sharedHost.ready) {
    return Promise.resolve(sharedHost)
  }
  if (!sharedHostPromise) {
    sharedHostPromise = PGlite.create({ sharedHost: false })
      .then((pg) => {
        sharedHost = pg
        return pg
      })
      .catch((err) => {
        sharedHostPromise = null
        throw err
      })
  }
  return sharedHostPromise
}

class CurrentQuery {
  results: BackendMessage[] = []
  throwOnError: boolean = false
  onNotice: ((notice: NoticeMessage) => void) | undefined
  databaseError: DatabaseError | null = null

  constructor(
    opts: {
      results?: BackendMessage[]
      throwOnError?: boolean
      onNotice?: (notice: NoticeMessage) => void
      databaseError?: DatabaseError | null
    } = {
      results: [],
      throwOnError: false,
      onNotice: undefined,
      databaseError: null,
    },
  ) {
    this.results = opts.results || []
    this.throwOnError = opts.throwOnError || false
    this.onNotice = opts.onNotice
    this.databaseError =
      opts.databaseError === undefined ? null : opts.databaseError
  }
}

export class PGlite
  extends BasePGlite
  implements PGliteInterface, AsyncDisposable
{
  fs?: Filesystem
  protected mod?: PostgresMod

  // we handle Postgres' main longjmp manually, by intercepting it and exiting with this error code
  // keep in sync with pglitec.c->POSTGRES_MAIN_LONGJMP
  private readonly POSTGRES_MAIN_LONGJMP = 100
  private readonly PGLITE_EXIT_ALIVE = 99
  #onData: ((bytes: Uint8Array) => number) | undefined

  get ENV(): any {
    return this._getTarget().mod?.ENV
  }

  readonly dataDir?: string

  #ready = false
  #closing = false
  #closed = false
  #relaxedDurability = false
  private _sharedHost: PGlite | null = null
  private _schemaName = ''
  private _schemaCreated = false
  private _createdAtMs = Date.now()

  readonly waitReady: Promise<void>

  #queryMutex = new Mutex()
  #transactionMutex = new Mutex()
  #listenMutex = new Mutex()
  #fsSyncMutex = new Mutex()
  #fsSyncScheduled = false
  #fsSyncScheduledPromise?: Promise<void>

  readonly debug: DebugLevel = 0

  #extensions: Extensions
  #extensionsClose: Array<() => Promise<void>> = []

  #protocolParser = new ProtocolParser()

  // These are the current ArrayBuffer that is being read or written to
  // during a query, such as COPY FROM or COPY TO.
  #queryReadBuffer?: ArrayBuffer
  #queryWriteChunks?: Uint8Array[]

  #notifyListeners = new Map<string, Set<(payload: string) => void>>()
  #globalNotifyListeners = new Set<(channel: string, payload: string) => void>()

  // receive data from wasm
  #pglite_socket_write: number = -1

  #currentQuery = new CurrentQuery()

  // send data to wasm
  #pglite_socket_read: number = -1
  // buffer that holds the data to be sent to wasm
  #outputData: any = []
  // read index in the buffer
  #readOffset: number = 0

  static readonly paths = {
    PG_ROOT,
    PGDATA,
    ICU_DATA_PATH,
    INITDB_EXE_PATH,
    POSTGRES_EXE_PATH,
  } as const

  static readonly DEFAULT_RECV_BUF_SIZE: number = 1 * 1024 * 1024 // 1MB default
  static readonly MAX_BUFFER_SIZE: number = Math.pow(2, 30)
  // buffer that holds data received from wasm
  #inputData = new Uint8Array(0)
  // write index in the buffer
  #writeOffset: number = 0
  #system_fn: number = -1
  #popen_fn: number = -1
  #pclose_fn: number = -1
  externalCommandStreamFd: number | null = null
  #running: boolean = false

  static readonly defaultStartParams = [
    '--single', // selects single-user mode (must be first argument)
    '-F', // turn fsync off
    '-O', // allow system table structure changes
    '-j', // do not use newline as interactive query delimiter
    '-c',
    'search_path=public',
    '-c',
    'exit_on_error=false',
    '-c',
    'log_checkpoints=false',
    '-c',
    'max_worker_processes=0',
    '-c',
    'max_parallel_workers=0',
    '-c',
    'max_parallel_workers_per_gather=0',
    '-c',
    'io_method=sync',
    '-c',
    'max_parallel_maintenance_workers=0',
  ]

  /**
   * Create a new PGlite instance
   * @param dataDir The directory to store the database files
   *                Prefix with idb:// to use indexeddb filesystem in the browser
   *                Use memory:// to use in-memory filesystem
   * @param options PGlite options
   */
  constructor(dataDir?: string, options?: PGliteOptions)

  /**
   * Create a new PGlite instance
   * @param options PGlite options including the data directory
   */
  constructor(options?: PGliteOptions)

  constructor(
    dataDirOrPGliteOptions: string | PGliteOptions = {},
    options: PGliteOptions = {},
  ) {
    super()
    if (typeof dataDirOrPGliteOptions === 'string') {
      options = {
        dataDir: dataDirOrPGliteOptions,
        ...options,
      }
    } else {
      options = dataDirOrPGliteOptions
    }
    this.dataDir = options.dataDir

    // Override default parsers and serializers if requested
    if (options.parsers !== undefined) {
      this.parsers = { ...this.parsers, ...options.parsers }
    }
    if (options.serializers !== undefined) {
      this.serializers = { ...this.serializers, ...options.serializers }
    }

    // Enable debug logging if requested
    if (options?.debug !== undefined) {
      this.debug = options.debug
    }

    // Enable relaxed durability if requested
    if (options?.relaxedDurability !== undefined) {
      this.#relaxedDurability = options.relaxedDurability
    }

    // Save the extensions for later use
    this.#extensions = options.extensions ?? {}

    if (options.sharedHost === true && isLightweightMemoryOpts(options)) {
      this._schemaName = `_pgl_${++sharedSchemaSeq}`
      if (sharedHost && sharedHost.ready) {
        this._attachToSharedHost(sharedHost)
        this.waitReady =
          Object.keys(this.#extensions).length === 0
            ? Promise.resolve()
            : this._initJsExtensions()
        return
      }
      this.waitReady = getSharedHost().then(async (host) => {
        this._attachToSharedHost(host)
        if (Object.keys(this.#extensions).length > 0) {
          await this._initJsExtensions()
        }
      })
      return
    }

    // Initialize the database, and store the promise so we can wait for it to be ready
    this.waitReady = this.#init(options ?? {})
  }

  private _attachToSharedHost(host: PGlite): void {
    this._sharedHost = host
    this.serializers = host.serializers
    this.parsers = host.parsers
    this._markArrayTypesInitialized()
    this.#ready = true
  }

  private async _initJsExtensions(): Promise<void> {
    const initFns: Array<() => Promise<void>> = []
    for (const [extName, ext] of Object.entries(this.#extensions)) {
      if (ext instanceof URL) continue
      const extRet = await ext.setup(this, {})
      if (extRet.namespaceObj) {
        ;(this as any)[extName] = extRet.namespaceObj
      }
      if (extRet.init) initFns.push(extRet.init)
      if (extRet.close) this.#extensionsClose.push(extRet.close)
    }
    for (const fn of initFns) await fn()
  }

  private _getTarget(): PGlite {
    return this._sharedHost ?? this
  }

  private _runSimpleSync(sql: string): void {
    this.execProtocolRawSync(serialize.query(sql))
  }

  private _activateOnHost(): void {
    const host = this._sharedHost
    if (!host || sharedActiveOwner === this) return
    const qSchema = quoteIdent(this._schemaName)
    if (!this._schemaCreated) {
      this._schemaCreated = true
      host._runSimpleSync(`CREATE SCHEMA IF NOT EXISTS ${qSchema}`)
    }
    host._runSimpleSync(`SET search_path TO ${qSchema}`)
    setSharedActiveOwner(this)
  }

  private async _detachToStandalone(): Promise<void> {
    const host = this._sharedHost
    if (!host) return
    if (this._schemaCreated && host.ready) {
      try {
        host._runSimpleSync(
          `DROP SCHEMA IF EXISTS ${quoteIdent(this._schemaName)} CASCADE`,
        )
      } catch {
        // ignore
      }
      this._schemaCreated = false
    }
    if (sharedActiveOwner === this) sharedActiveOwner = null
    this._sharedHost = null
    this.#ready = false
    await this.#init({ sharedHost: false })
    for (const ch of this.#notifyListeners.keys()) {
      await super.exec(`LISTEN ${quoteIdent(ch)}`)
    }
  }

  override exec(
    query: string,
    options?: QueryOptions,
  ): Promise<Array<Results>> {
    if (this._sharedHost && EVENT_TRIGGER_RE.test(query)) {
      return this._detachToStandalone().then(() => super.exec(query, options))
    }
    return super.exec(query, options)
  }

  /**
   * Create a new PGlite instance with extensions on the Typescript interface
   * (The main constructor does enable extensions, however due to the limitations
   * of Typescript, the extensions are not available on the instance interface)
   * @param options PGlite options including the data directory
   * @returns A promise that resolves to the PGlite instance when it's ready.
   */

  static async create<O extends PGliteOptions>(
    options?: O,
  ): Promise<PGlite & PGliteInterfaceExtensions<O['extensions']>>

  /**
   * Create a new PGlite instance with extensions on the Typescript interface
   * (The main constructor does enable extensions, however due to the limitations
   * of Typescript, the extensions are not available on the instance interface)
   * @param dataDir The directory to store the database files
   *                Prefix with idb:// to use indexeddb filesystem in the browser
   *                Use memory:// to use in-memory filesystem
   * @param options PGlite options
   * @returns A promise that resolves to the PGlite instance when it's ready.
   */
  static async create<O extends PGliteOptions>(
    dataDir?: string,
    options?: O,
  ): Promise<PGlite & PGliteInterfaceExtensions<O['extensions']>>

  static async create<TExtensions extends Extensions = Extensions>(
    dataDirOrPGliteOptions?: string | PGliteOptions<TExtensions>,
    options?: PGliteOptions<TExtensions>,
  ): Promise<PGlite & PGliteInterface<TExtensions>> {
    const resolvedOpts: PGliteOptions =
      typeof dataDirOrPGliteOptions === 'string'
        ? {
            dataDir: dataDirOrPGliteOptions,
            ...(options ?? {}),
          }
        : (dataDirOrPGliteOptions ?? options ?? {})

    const pg = new PGlite(resolvedOpts)
    await pg.waitReady
    return pg as any
  }

  #print(text: string): void {
    if (this.debug) {
      console.debug(text)
    }
  }

  #printErr(text: string): void {
    if (this.debug) {
      console.error(text)
    }
  }

  handleExternalCmd(cmd: string, mode: string) {
    if (cmd.startsWith('locale -a') && mode === 'r') {
      const filePath = this.mod!.stringToUTF8OnStack('/pglite/locale-a')
      const smode = this.mod!.stringToUTF8OnStack(mode)
      return this.mod!._fopen(filePath, smode)
    }
    throw new Error('Unhandled cmd')
  }

  /**
   * Initialize the database
   * @returns A promise that resolves when the database is ready
   */
  async #init(options: PGliteOptions) {
    if (options.fs) {
      this.fs = options.fs
    } else {
      const { dataDir, fsType } = parseDataDir(options.dataDir)
      this.fs = await loadFs(dataDir, fsType)
    }

    const extensionBundlePromises: Record<string, Promise<Blob | null>> = {}
    const extensionInitFns: Array<() => Promise<void>> = []

    const args = [
      // "-F", // Disable fsync (TODO: Only for in-memory mode?)
      ...(this.debug ? ['-d', this.debug.toString()] : []),
    ]

    if (!options.pgliteWasmModule) {
      // Start the wasm download in the background so it's ready when we need it
      pglUtils.startArtifactDownload(
        new URL('../release/pglite.wasm', import.meta.url),
      )
    }

    if (!options.initdbWasmModule) {
      // Start the wasm download in the background so it's ready when we need it
      pglUtils.startArtifactDownload(
        new URL('../release/initdb.wasm', import.meta.url),
      )
    }

    // Get the fs bundle
    // We don't await the loading of the fs bundle at this point as we can continue
    // with other work.
    // It's resolved value `fsBundleBuffer` is set and used in `getPreloadedPackage`
    // which is called via `PostgresModFactory` after we have awaited
    // `fsBundleBufferPromise` below.
    const fsBundleBufferPromise = options.fsBundle
      ? options.fsBundle.arrayBuffer()
      : pglUtils.getFsBundle(new URL('../release/pglite.data', import.meta.url))
    let fsBundleBuffer: ArrayBuffer
    fsBundleBufferPromise.then((buffer) => {
      fsBundleBuffer = buffer
    })

    const wasmMemory = new WebAssembly.Memory({
      initial: options.initialMemory
        ? options.initialMemory / (64 * 1024)
        : 2048,
      maximum: 32768,
    })

    let emscriptenOpts: Partial<PostgresMod> = {
      thisProgram: POSTGRES_EXE_PATH,
      PGLITE_ENV: {},
      WASM_PREFIX: pglUtils.WASM_PREFIX,
      arguments: args,
      noExitRuntime: true,
      wasmMemory: wasmMemory,
      // Provide a stdin that returns EOF to avoid browser prompt
      stdin: () => null,
      print: (text: string) => {
        if (options.onStdout) {
          if (options.onStdout(text)) {
            return this.#print(text)
          }
        }
        this.#print(text)
      },
      printErr: (text: string) => {
        if (options.onStderr) {
          if (options.onStderr(text)) {
            return this.#printErr(text)
          }
        }
        this.#printErr(text)
      },
      instantiateWasm: (imports, successCallback) => {
        pglUtils
          .instantiateWasm(
            imports,
            options.pgliteWasmModule ??
              (() => new URL('../release/pglite.wasm', import.meta.url)),
          )
          .then(({ instance, module }) => {
            // @ts-ignore wrong type in Emscripten typings
            successCallback(instance, module)
          })
        return {}
      },
      getPreloadedPackage: (remotePackageName, remotePackageSize) => {
        if (remotePackageName === 'pglite.data') {
          if (fsBundleBuffer.byteLength !== remotePackageSize) {
            throw new Error(
              `Invalid FS bundle size: ${fsBundleBuffer.byteLength} !== ${remotePackageSize}`,
            )
          }
          return fsBundleBuffer
        }
        throw new Error(`Unknown package: ${remotePackageName}`)
      },
      preRun: [
        (mod: PostgresMod) => {
          mod.onRuntimeInitialized = () => {
            this.#onRuntimeInitialized(mod)
          }
        },
        (mod: PostgresMod) => {
          // Register /dev/blob device
          // This is used to read and write blobs when used in COPY TO/FROM
          // e.g. COPY mytable TO '/dev/blob' WITH (FORMAT binary)
          // The data is returned by the query as a `blob` property in the results
          const devId = mod.FS.makedev(64, 0)
          const devOpt = {
            open: (_stream: any) => {},
            close: (_stream: any) => {},
            read: (
              _stream: any,
              buffer: Uint8Array,
              offset: number,
              length: number,
              position: number,
            ) => {
              const buf = this.#queryReadBuffer
              if (!buf) {
                throw new Error(
                  'No /dev/blob File or Blob provided to read from',
                )
              }
              const contents = new Uint8Array(buf)
              if (position >= contents.length) return 0
              const size = Math.min(contents.length - position, length)
              for (let i = 0; i < size; i++) {
                buffer[offset + i] = contents[position + i]
              }
              return size
            },
            write: (
              _stream: any,
              buffer: Uint8Array,
              offset: number,
              length: number,
              _position: number,
            ) => {
              this.#queryWriteChunks ??= []
              this.#queryWriteChunks.push(buffer.slice(offset, offset + length))
              return length
            },
            llseek: (stream: any, offset: number, whence: number) => {
              const buf = this.#queryReadBuffer
              if (!buf) {
                throw new Error('No /dev/blob File or Blob provided to llseek')
              }
              let position = offset
              if (whence === 1) {
                position += stream.position
              } else if (whence === 2) {
                position = new Uint8Array(buf).length
              }
              if (position < 0) {
                throw new mod.FS.ErrnoError(28)
              }
              return position
            },
          }
          mod.FS.registerDevice(devId, devOpt)
          mod.FS.mkdev('/dev/blob', devId)
        },
        (mod: PostgresMod) => {
          mod.ENV.HOME = '/home/postgres'
          mod.ENV.USER = 'postgres'
          mod.ENV.LOGNAME = 'postgres'
          mod.ENV.PGDATA = PGDATA
          mod.ENV.PGUSER = options.username ?? 'postgres'
          mod.ENV.PGDATABASE = options.database ?? 'postgres'
          mod.ENV.LANG = mod.ENV.LC_COLLATE = mod.ENV.LC_CTYPE = 'en_US.UTF-8'
          mod.ENV.TZ = 'UTC'
          mod.ENV.PGTZ = 'UTC'
          mod.ENV.PGCLIENTENCODING = 'UTF8'
          mod.ENV.ICU_DATA = ICU_DATA_PATH

          if (mod.PGLITE_ENV) {
            Object.assign(mod.ENV, mod.PGLITE_ENV)
          }
        },
        (mod: PostgresMod) => {
          if (options.pgDataProxyFs) {
            if (options.pgDataProxyFs.readOnly) {
              const tempDir = `/tmp/_pgDataProxyFs_${Date.now()}`
              try {
                mod.FS.mkdir(tempDir)
                mod.FS.mount(
                  mod.PROXYFS,
                  {
                    root: options.pgDataProxyFs.pgDataPath ?? PGDATA,
                    fs: options.pgDataProxyFs.fs,
                  },
                  tempDir,
                )
                pglUtils.copyDir(mod.FS, tempDir, PGDATA, true)
                mod.FS.unmount(tempDir)
              } finally {
                mod.FS.rmdir(tempDir)
              }
            } else {
              mod.FS.mkdirTree(PGDATA)
              mod.FS.mount(
                mod.PROXYFS,
                {
                  root: options.pgDataProxyFs.pgDataPath ?? PGDATA,
                  fs: options.pgDataProxyFs.fs,
                },
                PGDATA,
              )
            }
          }
        },
      ],
    }

    const { emscriptenOpts: amendedEmscriptenOpts } = await this.fs!.init(
      this,
      emscriptenOpts,
    )
    emscriptenOpts = amendedEmscriptenOpts

    // # Setup extensions
    // This is the first step of loading PGlite extensions
    // We loop through each extension and call the setup function
    // This amends the emscriptenOpts and can return:
    // - emscriptenOpts: The updated emscripten options
    // - namespaceObj: The namespace object to attach to the PGlite instance
    // - init: A function to initialize the extension/plugin after the database is ready
    // - close: A function to close/tidy-up the extension/plugin when the database is closed
    const extSharedPreloadLibraries: string[] = []
    for (const [extName, ext] of Object.entries(this.#extensions)) {
      if (ext instanceof URL) {
        // Extension with only a URL to a bundle
        extensionBundlePromises[extName] = loadExtensionBundle(ext)
      } else {
        // Extension with JS setup function
        const extRet = await ext.setup(this, emscriptenOpts)
        if (extRet.emscriptenOpts) {
          emscriptenOpts = extRet.emscriptenOpts
        }
        if (extRet.namespaceObj) {
          const instance = this as any
          instance[extName] = extRet.namespaceObj
        }
        if (extRet.bundlePath) {
          extensionBundlePromises[extName] = loadExtensionBundle(
            extRet.bundlePath,
          ) // Don't await here, this is parallel
        }
        if (extRet.init) {
          extensionInitFns.push(extRet.init)
        }
        if (extRet.close) {
          this.#extensionsClose.push(extRet.close)
        }
        extSharedPreloadLibraries.push(...(extRet.sharedPreloadLibraries ?? []))
      }
    }
    emscriptenOpts['pg_extensions'] = extensionBundlePromises

    // Await the fs bundle - we do this just before calling PostgresModFactory
    // as it needs the fs bundle to be ready.
    await fsBundleBufferPromise

    // Load the database engine
    this.mod = await PostgresModFactory(emscriptenOpts)

    // set file and folder flags
    this.mod.FS.chmod('/home/postgres/.pgpass', 0o0600) // https://www.postgresql.org/docs/current/libpq-pgpass.html
    this.mod.FS.chmod(INITDB_EXE_PATH, 0o0555)
    this.mod.FS.chmod(POSTGRES_EXE_PATH, 0o0555)

    // Sync the filesystem from any previous store
    await this.fs!.initialSyncFs()

    if (options.icuDataDir) {
      await this.#fillIcuDataDir(options.icuDataDir)
    }

    if (options.noInitDb === true) {
      return
    }

    // If the user has provided a tarball to load the database from, do that now.
    // We do this after the initial sync so that we can throw if the database
    // already exists.
    if (options.loadDataDir) {
      if (pglUtils.pathExists(this.mod.FS, PGDATA + '/PG_VERSION')) {
        throw new Error('Database already exists, cannot load from tarball')
      }
      this.#log('pglite: loading data from tarball')
      await loadTar(this.mod.FS, options.loadDataDir, PGDATA)
    } else {
      // Check if the database exists in the file system, if not we run initdb
      if (pglUtils.pathExists(this.mod.FS, PGDATA + '/PG_VERSION')) {
        this.#log('pglite: found DB, resuming')
      } else {
        this.#log('pglite: no db in filesystem, running initdb')

        const pgInitDbOpts = { ...options }
        pgInitDbOpts.noInitDb = true
        pgInitDbOpts.dataDir = undefined
        pgInitDbOpts.extensions = undefined
        pgInitDbOpts.loadDataDir = undefined
        // The initdb instance must run on its own scratch filesystem: a
        // user-provided `fs` must not leak into it, or its second `init()`
        // collides with resources the outer instance already holds (e.g. an
        // OPFS VFS's sync access handles, which are exclusive per file).
        pgInitDbOpts.fs = undefined
        // An in-memory PGDATA can be proxied so initdb operates on it directly.
        // Other filesystems get the result copied over once initdb is done:
        // it is faster for them, and an interrupted initdb can't leave a
        // partial database in persistent storage.
        const proxyPgData = this.fs instanceof MemoryFS
        if (proxyPgData) {
          this.mod.FS.mkdirTree(PGDATA, 0o700)
          pgInitDbOpts.pgDataProxyFs = {
            fs: this.mod.FS,
            readOnly: false,
            pgDataPath: PGDATA,
          }
        }

        const pgliteForInitDb = await PGlite.create(pgInitDbOpts)

        try {
          // Initialize the database
          const initDbResult = await initdb({
            pg: pgliteForInitDb,
            debug: options.debug,
            wasmModule: options.initdbWasmModule,
            args: options.initDbStartParams,
          })

          if (initDbResult.exitCode !== 0) {
            if (!initDbResult.stderr.includes('exists but is not empty')) {
              throw new Error(
                'INITDB failed to initialize: ' + initDbResult.stderr,
              )
            }
          }

          if (!proxyPgData) {
            const pgdatatar = await pgliteForInitDb.dumpDataDir('none')
            await loadTar(this.mod.FS, pgdatatar, PGDATA)
          }
        } finally {
          await pgliteForInitDb.close()
        }
        // Sync any changes back to the persisted store (if there is one)
        // TODO: only sync here if initdb did init db.
        await this.syncToFs()
      }
    }
    // Start compiling dynamic extensions present in FS.
    await loadExtensions(this.mod, (...args) => this.#log(...args))

    this.#handlePostgresqlConf(extSharedPreloadLibraries, options)

    this.mod!._pgl_setPGliteActive(1)
    this.#startInSingleMode({
      pgDataFolder: PGDATA,
      startParams: [
        ...(options.startParams || PGlite.defaultStartParams),
        ...(this.debug ? ['-d', this.debug.toString()] : []),
      ],
    })
    this.#setPGliteActive()

    this.#ready = true

    if (options.username) {
      await this.exec(`SET ROLE ${options.username};`)
    }

    // Init array types
    await this._initArrayTypes()

    // Init extensions
    for (const initFn of extensionInitFns) {
      await initFn()
    }
  }

  #handlePostgresqlConf(
    extSharedPreloadLibraries: string[],
    options: PGliteOptions<Extensions>,
  ) {
    if (extSharedPreloadLibraries.length && !options.postgresqlconf) {
      options.postgresqlconf = new Array<string>()
    }

    if (options.postgresqlconf) {
      let conf =
        typeof options.postgresqlconf === 'string'
          ? options.postgresqlconf
          : options.postgresqlconf.join('\n')

      if (extSharedPreloadLibraries.length) {
        const splMatch = conf.match(/^(shared_preload_libraries\s*=\s*)(.*)$/m)
        // A list of more than one library must be quoted, an unquoted comma is
        // a syntax error in postgresql.conf.
        if (splMatch) {
          const quoted = splMatch[2].match(/^'((?:[^']|'')*)'/)
          const existing = (
            quoted ? quoted[1].replace(/''/g, "'") : splMatch[2].split('#')[0]
          )
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
          const merged = [
            ...new Set([...existing, ...extSharedPreloadLibraries]),
          ]
          conf = conf.replace(
            splMatch[0],
            () => `${splMatch[1]}'${merged.join(',').replace(/'/g, "''")}'`,
          )
        } else {
          conf += `\nshared_preload_libraries='${extSharedPreloadLibraries.join(',')}'`
        }
      }
      copyToFS(
        this.mod!.FS,
        `${PGDATA}/postgresql.conf`,
        new TextEncoder().encode(conf),
      )
    }
  }

  async #fillIcuDataDir(icuDataDir: Blob | File) {
    this.#log(
      `pglite: icuDataDir specified, removing default icu data dir at ${ICU_DATA_PATH}`,
    )
    pglUtils.rmdirRecursive(this.mod!.FS, ICU_DATA_PATH)
    this.#log(`pglite: loading icu data from tarball ${icuDataDir}`)
    this.mod!.FS.mkdirTree(ICU_DATA_PATH)
    await loadTar(this.mod!.FS, icuDataDir, ICU_DATA_PATH)
  }

  #onRuntimeInitialized(mod: PostgresMod) {
    // we override system() to intercept any calls that might generate unexpected output
    this.#system_fn = mod.addFunction((cmd_ptr: number) => {
      this.#log(
        `Postgres tried to execute ${mod.UTF8ToString(cmd_ptr)}, returning 1.`,
      )
      return 1
    }, 'pi')

    mod._pgl_set_system_fn(this.#system_fn)

    this.#popen_fn = mod.addFunction((cmd_ptr: number, mode: number) => {
      const smode = mod.UTF8ToString(mode)
      const args = mod.UTF8ToString(cmd_ptr)
      this.externalCommandStreamFd = this.handleExternalCmd(args, smode)
      return this.externalCommandStreamFd!
    }, 'ppp')

    mod._pgl_set_popen_fn(this.#popen_fn)

    this.#pclose_fn = mod.addFunction((stream: number) => {
      if (stream === this.externalCommandStreamFd) {
        this.mod!._fclose(this.externalCommandStreamFd!)
        this.externalCommandStreamFd = null
      } else {
        throw `Unhandled pclose ${stream}`
      }
      this.#log('pclose_fn', stream)
    }, 'pi')

    mod._pgl_set_pclose_fn(this.#pclose_fn)

    // set the write callback
    this.#pglite_socket_write = mod.addFunction(
      (ptr: number, length: number) => {
        let bytes
        try {
          bytes = this.mod!.HEAPU8.subarray(ptr, ptr + length)
        } catch (e: any) {
          console.error('error', e)
          throw e
        }
        return this.#onData!(bytes)
      },
      'ipi',
    )

    // set the read callback
    this.#pglite_socket_read = mod.addFunction(
      (ptr: number, max_length: number) => {
        // copy current data to wasm buffer
        let length = this.#outputData.length - this.#readOffset
        if (length > max_length) {
          length = max_length
        }
        this.mod!.HEAPU8.set(
          (this.#outputData as Uint8Array).subarray(
            this.#readOffset,
            this.#readOffset + length,
          ),
          ptr,
        )
        this.#readOffset += length

        return length
      },
      'ipi',
    )

    mod._pgl_set_rw_cbs(this.#pglite_socket_read, this.#pglite_socket_write)
  }

  #defaultOnData(bytes: Uint8Array): number {
    const copied = bytes.slice()
    let requiredSize = this.#writeOffset + copied.length
    if (requiredSize > this.#inputData.length) {
      const newSize =
        this.#inputData.length + (this.#inputData.length >> 1) + requiredSize
      if (requiredSize > PGlite.MAX_BUFFER_SIZE) {
        requiredSize = PGlite.MAX_BUFFER_SIZE
      }
      const newBuffer = new Uint8Array(newSize)
      newBuffer.set(this.#inputData.subarray(0, this.#writeOffset))
      this.#inputData = newBuffer
    }
    this.#inputData.set(copied, this.#writeOffset)
    this.#writeOffset += copied.length
    return this.#parseData(copied)
  }

  #parseData(bytes: Uint8Array): number {
    this.#protocolParser.parse(bytes, (msg) => {
      const parsedMsg = this.#parse(msg)
      if (parsedMsg) {
        this.#currentQuery.results.push(parsedMsg)
      }
    })
    return bytes.length
  }

  /**
   * The Postgres Emscripten Module
   */
  get Module() {
    return this._getTarget().mod!
  }

  /**
   * The ready state of the database
   */
  get ready() {
    return this.#ready && !this.#closing && !this.#closed
  }

  /**
   * The closed state of the database
   */
  get closed() {
    return this.#closed
  }

  /**
   * Close the database
   * @returns A promise that resolves when the database is closed
   */
  async close() {
    if (this._sharedHost) {
      if (this.#closed) return
      const host = this._sharedHost
      if (!this.#ready) await this.waitReady
      await host.#transactionMutex.runExclusive(() =>
        host.#queryMutex.runExclusive(async () => {
          if (this.#closing) throw new Error('PGlite is closing')
          if (this.#closed) throw new Error('PGlite is closed')
          this.#closing = true
          if (this._schemaCreated && host.ready) {
            try {
              host._runSimpleSync(
                `DROP SCHEMA IF EXISTS ${quoteIdent(this._schemaName)} CASCADE`,
              )
            } catch {
              // ignore cleanup error on close
            }
            this._schemaCreated = false
          }
          if (sharedActiveOwner === this) sharedActiveOwner = null
        }),
      )
      for (const closeFn of this.#extensionsClose) await closeFn()
      this._sharedHost = null
      this.#closed = true
      this.#closing = false
      this.#ready = false
      return
    }
    // make sure the initialization has finished by awaiting ready
    // do not acquire the mutex, since init might need it
    await this._checkReady()
    // wait for pending queries and transactions to finish. Public query(),
    // exec() and transaction() calls take the transaction mutex before the
    // query mutex, so taking only the query mutex here would let a call that
    // was issued before close() reach the query mutex after teardown.
    await this.#transactionMutex.runExclusive(async () => {
      await this.#queryMutex.runExclusive(async () => {
        await this._checkReady() // a concurrent close() may have run first
        this.#closing = true
      })
    })

    // Close all extensions
    for (const closeFn of this.#extensionsClose) {
      await closeFn()
    }

    // Close the database
    try {
      this.mod!._pgl_setPGliteActive(0)
      await this.execProtocol(serialize.end())
      this.mod!._pgl_run_atexit_funcs()
    } catch (e: any) {
      const err = e as { name: string; status: number }
      if (err.name === 'ExitStatus' && err.status === 0) {
        // Database closed successfully
        // An earlier build of PGlite would throw an error here when closing
        // leaving this here for now. I believe it was a bug in Emscripten.
      } else {
        this.#log(`An error occured while closing the db`, e.toString())
      }
    } finally {
      this.mod!.removeFunction(this.#pglite_socket_read)
      this.mod!.removeFunction(this.#pglite_socket_write)
    }

    // Close the filesystem
    await this.fs!.closeFs()

    this.#closed = true
    this.#closing = false
    this.#ready = false
    this.#running = false

    try {
      // exit the runtime. since we're using `noExitRuntime: true` on our module,
      // we need to do this explicitly
      this.mod!._emscripten_force_exit(0)
    } catch (e: any) {
      this.#log(e)
      if (e.status !== 0) {
        this.#log('Error when exiting', e.toString())
      }
    } finally {
      // clear mod to release memory
      this.mod = undefined
    }
  }

  /**
   * Close the database when the object exits scope
   * Stage 3 ECMAScript Explicit Resource Management
   * https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-2.html#using-declarations-and-explicit-resource-management
   */
  async [Symbol.asyncDispose]() {
    await this.close()
  }

  /**
   * Handle a file attached to the current query
   * @param file The file to handle
   */
  async _handleBlob(blob?: File | Blob) {
    this._getTarget().#queryReadBuffer = blob
      ? await blob.arrayBuffer()
      : undefined
  }

  /**
   * Cleanup the current file
   */
  async _cleanupBlob() {
    this._getTarget().#queryReadBuffer = undefined
  }

  /**
   * Get the written blob from the current query
   * @returns The written blob
   */
  async _getWrittenBlob(): Promise<Blob | undefined> {
    const t = this._getTarget()
    if (!t.#queryWriteChunks) {
      return undefined
    }
    const blob = new Blob(t.#queryWriteChunks)
    t.#queryWriteChunks = undefined
    return blob
  }

  /**
   * Wait for the database to be ready
   */
  async _checkReady() {
    if (this.#closing) {
      throw new Error('PGlite is closing')
    }
    if (this.#closed) {
      throw new Error('PGlite is closed')
    }
    if (!this.#ready) {
      // Starting the database can take a while and it might not be ready yet
      // We'll wait for it to be ready before continuing
      await this.waitReady
    }
  }

  /**
   * Execute a postgres wire protocol synchronously
   * @param message The postgres wire protocol message to execute
   * @returns The direct message data response produced by Postgres
   */
  execProtocolRawSync(message: Uint8Array): Uint8Array {
    if (this._sharedHost) {
      this._activateOnHost()
      return this._sharedHost.execProtocolRawSync(message)
    }
    const mod = this.mod!

    this.#readOffset = 0
    this.#writeOffset = 0
    this.#outputData = message

    if (!this.#onData) {
      this.#onData = this.#defaultOnData
    }

    if (this.#inputData.length !== PGlite.DEFAULT_RECV_BUF_SIZE) {
      // the previous call might have increased the size of the buffer so reset it to its default
      this.#inputData = new Uint8Array(PGlite.DEFAULT_RECV_BUF_SIZE)
    }

    if (message[0] === 'X'.charCodeAt(0)) {
      // ignore exit
      return new Uint8Array(0)
    }

    if (message[0] === 0) {
      // startup pass
      const result = this.#processStartupPacket(message)
      return result
    }

    // execute the message
    try {
      // a single message might contain multiple batched queries
      // postgresMainLoopOnce returns after each one
      while (
        this.#readOffset < message.length ||
        mod._pq_buffer_remaining_data() > 0
      ) {
        let sp: number
        try {
          sp = mod.stackSave()
          mod._PostgresMainLoopOnce()
        } catch (e: any) {
          mod.stackRestore(sp!)
          // we catch here only the "known" exceptions
          if (e.status === this.POSTGRES_MAIN_LONGJMP) {
            // this is the siglongjmp call that a Database exception has occured
            // the original Postgres code makes a longjmp into main, handles the exception,
            // then re-enters the processing loop
            // to keep original code changes to a minimum, we extract the exception handling to a separate function
            // that we call whenever the exception longjmp is executed
            // like this we also just need to setjmp only once, in a similar fashion to the original code.
            mod._PostgresMainLongJmp()
          }
          // even if there is an exception caused by one of the batched queries,
          // we need to continue processing the rest without throwing.
          // the first error will be saved in this.#currentDatabaseError
          // and returned to the caller for handling
        }
      }
    } finally {
      mod._PostgresSendReadyForQueryIfNecessary()
      mod._pgl_pq_flush()
    }

    this.#outputData = []

    if (this.#writeOffset) {
      // reusing the buffer might lead to unexpected behavior if a previous query has a view into the buffer
      // therefore, better return a copy of the response
      return new Uint8Array(this.#inputData.subarray(0, this.#writeOffset))
    }
    return new Uint8Array(0)
  }

  /**
   * Execute a postgres wire protocol message directly without wrapping the response.
   * Only use if `execProtocol()` doesn't suite your needs.
   *
   * **Warning:** This bypasses PGlite's protocol wrappers that manage error/notice messages,
   * transactions, and notification listeners. Only use if you need to bypass these wrappers and
   * don't intend to use the above features.
   *
   * @param message The postgres wire protocol message to execute
   * @returns The direct message data response produced by Postgres
   */
  async execProtocolRaw(
    message: Uint8Array,
    { syncToFs = true }: ExecProtocolOptions = {},
  ) {
    const data = this.execProtocolRawSync(message)
    if (syncToFs) {
      await this.syncToFs()
    }
    return data
  }

  /**
   * Execute a postgres wire protocol message directly without wrapping the response.
   * Only use if `execProtocol()` doesn't suite your needs.
   *
   * **Warning:** This bypasses PGlite's protocol wrappers that manage error/notice messages,
   * transactions, and notification listeners. Only use if you need to bypass these wrappers and
   * don't intend to use the above features.
   *
   * @param message The postgres wire protocol message to execute
   * @param options.onRawData Callback to receive results as streaming data
   */
  async execProtocolRawStream(
    message: Uint8Array,
    { syncToFs = true, onRawData }: ExecProtocolOptionsStream,
  ): Promise<void> {
    if (this._sharedHost) {
      this._activateOnHost()
      return this._sharedHost.execProtocolRawStream(message, {
        syncToFs,
        onRawData,
      })
    }
    this.#onData = (bytes: Uint8Array) => {
      onRawData(bytes)
      return bytes.length
    }
    try {
      this.execProtocolRawSync(message)
    } finally {
      // don't leave the streaming callback installed for later raw/sync calls
      this.#onData = undefined
    }
    if (syncToFs) {
      await this.syncToFs()
    }
  }

  /**
   * Execute a postgres wire protocol message
   * @param message The postgres wire protocol message to execute
   * @returns The result of the query
   */
  async execProtocol(
    message: Uint8Array,
    {
      syncToFs = true,
      throwOnError = true,
      onNotice,
    }: ExecProtocolOptions = {},
  ): Promise<ExecProtocolResult> {
    if (this._sharedHost) {
      this._activateOnHost()
      const res = await this._sharedHost.execProtocol(message, {
        syncToFs,
        throwOnError,
        onNotice,
      })
      this._forwardNotifications(res.messages)
      return res
    }
    this.#currentQuery = new CurrentQuery({
      throwOnError,
      onNotice,
    })

    const data = await this.execProtocolRaw(message, { syncToFs })

    const databaseError = this.#currentQuery.databaseError
    const result = { messages: this.#currentQuery.results, data }

    this.#currentQuery = new CurrentQuery()
    this.#onData = undefined

    if (throwOnError && databaseError) {
      this.#protocolParser = new ProtocolParser() // Reset the parser
      throw databaseError
    }

    return result
  }

  /**
   * Execute a postgres wire protocol message
   * @param message The postgres wire protocol message to execute
   * @returns The parsed results of the query
   */
  async execProtocolStream(
    message: Uint8Array,
    { syncToFs, throwOnError = true, onNotice }: ExecProtocolOptions = {},
  ): Promise<BackendMessage[]> {
    if (this._sharedHost) {
      this._activateOnHost()
      const res = await this._sharedHost.execProtocolStream(message, {
        syncToFs,
        throwOnError,
        onNotice,
      })
      this._forwardNotifications(res)
      return res
    }
    this.#currentQuery = new CurrentQuery({
      throwOnError,
      onNotice,
    })

    // we are only interested in BackendMessage, so it's safe to
    // parse them directly
    this.#onData = this.#parseData

    await this.execProtocolRaw(message, { syncToFs })

    const databaseError = this.#currentQuery.databaseError
    const result = this.#currentQuery.results

    this.#currentQuery = new CurrentQuery()
    this.#onData = undefined

    if (throwOnError && databaseError) {
      this.#protocolParser = new ProtocolParser() // Reset the parser
      throw databaseError
    }

    return result
  }

  #parse(msg: BackendMessage) {
    // keep the existing logic of throwing the first db exception
    // as soon as there is a db error, we're not interested in the remaining data
    // but since the parser is plugged into the pglite_socket_write callback, we can't just throw
    // and need to ack the messages received from the db
    if (!this.#currentQuery.databaseError) {
      if (msg instanceof DatabaseError) {
        if (this.#currentQuery.throwOnError) {
          this.#currentQuery.databaseError = msg
        }
        // TODO: Do we want to wrap the error in a custom error?
      } else if (msg instanceof NoticeMessage) {
        if (this.debug > 0) {
          // Notice messages are warnings, we should log them
          console.warn(msg)
        }
        if (this.#currentQuery.onNotice) {
          this.#currentQuery.onNotice(msg)
        }
      } else if (msg instanceof NotificationResponseMessage) {
        this._dispatchNotification(msg.channel, msg.payload)
      }
      return msg
    }
    return null
  }

  private _forwardNotifications(messages: BackendMessage[]): void {
    for (const msg of messages) {
      if (msg instanceof NotificationResponseMessage) {
        this._dispatchNotification(msg.channel, msg.payload)
      }
    }
  }

  private _dispatchNotification(channel: string, payload: string): void {
    const listeners = this.#notifyListeners.get(channel)
    if (listeners) {
      listeners.forEach((cb) => {
        queueMicrotask(() => cb(payload))
      })
    }
    this.#globalNotifyListeners.forEach((cb) => {
      queueMicrotask(() => cb(channel, payload))
    })
  }

  /**
   * Check if the database is in a transaction
   * @returns True if the database is in a transaction, false otherwise
   */
  isInTransaction() {
    const target = this._getTarget()
    if (!target.mod) return false
    return target.mod._IsTransactionBlock() !== 0
  }

  /**
   * Perform any sync operations implemented by the filesystem, this is
   * run after every query to ensure that the filesystem is synced.
   */
  async syncToFs() {
    if (this._sharedHost) return
    if (this.#fsSyncScheduled) {
      // A sync has been requested but has not started yet, so it will also
      // persist this caller's writes. Wait for it rather than resolving early.
      if (!this.#relaxedDurability) {
        await this.#fsSyncScheduledPromise
      }
      return
    }
    this.#fsSyncScheduled = true

    const doSync = async () => {
      await this.#fsSyncMutex.runExclusive(async () => {
        this.#fsSyncScheduled = false
        await this.fs!.syncToFs(this.#relaxedDurability)
      })
    }

    this.#fsSyncScheduledPromise = doSync()
    if (!this.#relaxedDurability) {
      await this.#fsSyncScheduledPromise
    }
  }

  /**
   * Internal log function
   */
  #log(...args: any[]) {
    if (this.debug > 0) {
      console.log(...args)
    }
  }

  /**
   * Listen for a notification
   * @param channel The channel to listen on
   * @param callback The callback to call when a notification is received
   */
  async listen(
    channel: string,
    callback: (payload: string) => void,
    tx?: Transaction,
  ) {
    return this._runExclusiveListen(() => this.#listen(channel, callback, tx))
  }

  async #listen(
    channel: string,
    callback: (payload: string) => void,
    tx?: Transaction,
  ) {
    const pgChannel = pglUtils.toPostgresName(channel)
    const pg = tx ?? this
    if (!this.#notifyListeners.has(pgChannel)) {
      this.#notifyListeners.set(pgChannel, new Set())
    }
    this.#notifyListeners.get(pgChannel)!.add(callback)
    try {
      await pg.exec(`LISTEN ${channel}`)
    } catch (e) {
      this.#notifyListeners.get(pgChannel)!.delete(callback)
      if (this.#notifyListeners.get(pgChannel)?.size === 0) {
        this.#notifyListeners.delete(pgChannel)
      }
      throw e
    }
    return async (tx?: Transaction) => {
      await this.unlisten(pgChannel, callback, tx)
    }
  }

  /**
   * Stop listening for a notification
   * @param channel The channel to stop listening on
   * @param callback The callback to remove
   */
  async unlisten(
    channel: string,
    callback?: (payload: string) => void,
    tx?: Transaction,
  ) {
    return this._runExclusiveListen(() => this.#unlisten(channel, callback, tx))
  }

  async #unlisten(
    channel: string,
    callback?: (payload: string) => void,
    tx?: Transaction,
  ) {
    const pgChannel = pglUtils.toPostgresName(channel)
    const pg = tx ?? this
    const cleanUp = async () => {
      await pg.exec(`UNLISTEN ${channel}`)
      // While that query was running, another query might have subscribed
      // so we need to check again
      if (this.#notifyListeners.get(pgChannel)?.size === 0) {
        this.#notifyListeners.delete(pgChannel)
      }
    }
    if (callback) {
      this.#notifyListeners.get(pgChannel)?.delete(callback)
      if (this.#notifyListeners.get(pgChannel)?.size === 0) {
        await cleanUp()
      }
    } else {
      await cleanUp()
    }
  }

  /**
   * Listen to notifications
   * @param callback The callback to call when a notification is received
   */
  onNotification(
    callback: (channel: string, payload: string) => void,
  ): () => void {
    this.#globalNotifyListeners.add(callback)
    return () => {
      this.#globalNotifyListeners.delete(callback)
    }
  }

  /**
   * Stop listening to notifications
   * @param callback The callback to remove
   */
  offNotification(callback: (channel: string, payload: string) => void) {
    this.#globalNotifyListeners.delete(callback)
  }

  /**
   * Dump the PGDATA dir from the filesystem to a gzipped tarball.
   * @param compression The compression options to use - 'gzip', 'auto', 'none'
   * @param doCheckpoint Run a `CHECKPOINT` before dumping, so that sequences
   * continue where the source stopped when the dump is loaded. Defaults to
   * `true`. Pass `false` to skip it, which is faster, but a sequence of the
   * loaded copy may jump ahead by up to 32 values.
   * @returns The tarball as a File object where available, and fallback to a Blob
   */
  async dumpDataDir(
    compression?: DumpTarCompressionOptions,
    doCheckpoint = true,
  ): Promise<File | Blob> {
    return await this._withPublicSchema(doCheckpoint, (target) => {
      if (this._sharedHost && !this._schemaCreated && target.mod) {
        try {
          target.mod.FS.utime(
            PGDATA + '/PG_VERSION',
            this._createdAtMs,
            this._createdAtMs,
          )
        } catch {
          // ignore if PG_VERSION is not present
        }
      }
      const dbname = this.dataDir?.split('/').pop() ?? 'pgdata'
      return target.fs!.dumpTar(dbname, compression)
    })
  }

  private async _withPublicSchema<T>(
    doCheckpoint: boolean,
    fn: (target: PGlite) => Promise<T>,
  ): Promise<T> {
    await this._checkReady()
    const target = this._getTarget()
    return await target.#queryMutex.runExclusive(async () => {
      const swapSchema = this._sharedHost !== null && this._schemaCreated
      const qSchema = quoteIdent(this._schemaName)
      if (swapSchema) {
        target._runSimpleSync(
          `ALTER SCHEMA public RENAME TO _pgl_pub_bak; ALTER SCHEMA ${qSchema} RENAME TO public`,
        )
      }
      try {
        if (doCheckpoint) await this.#doCheckpoint()
        return await fn(target)
      } finally {
        if (swapSchema) {
          try {
            target._runSimpleSync(
              `ALTER SCHEMA public RENAME TO ${qSchema}; ALTER SCHEMA _pgl_pub_bak RENAME TO public; SET search_path TO ${qSchema}`,
            )
            setSharedActiveOwner(this)
          } catch {
            // ignore schema restore error
          }
        }
      }
    })
  }

  async #doCheckpoint() {
    const target = this._getTarget()
    if (!target.#running || target.#transactionMutex.isLocked()) return
    try {
      await target.execProtocol(serialize.query('CHECKPOINT'), {
        syncToFs: false,
        throwOnError: false,
      })
    } catch {
      // a failed checkpoint must not block the copy
    }
  }

  _runExclusiveQuery<T>(fn: () => Promise<T>): Promise<T> {
    return this._getTarget().#queryMutex.runExclusive(fn)
  }

  _runExclusiveTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this._getTarget().#transactionMutex.runExclusive(fn)
  }

  async clone(doCheckpoint = true): Promise<PGliteInterface> {
    return await this._withPublicSchema(doCheckpoint, (target) =>
      PGlite.create({
        pgDataProxyFs: {
          fs: target.Module.FS,
          readOnly: true,
          pgDataPath: PGDATA,
        },
        extensions: this.#extensions,
      }),
    )
  }

  _runExclusiveListen<T>(fn: () => Promise<T>): Promise<T> {
    return this.#listenMutex.runExclusive(fn)
  }

  callMain(args: string[]): number {
    return this._getTarget().mod!.callMain(args)
  }

  #setPGliteActive(): void {
    if (this.#running) {
      throw new Error('PGlite single mode already running')
    }

    this.mod!._pgl_startPGlite()
    this.#running = true
  }

  #startInSingleMode(opts: {
    pgDataFolder: string
    startParams: string[]
  }): void {
    const singleModeArgs = [
      ...opts.startParams,
      '-D',
      opts.pgDataFolder,
      this.mod!.ENV.PGDATABASE,
    ]
    let mainReturnValue = -1

    mainReturnValue = this.mod!.callMain(singleModeArgs)

    if (mainReturnValue !== this.PGLITE_EXIT_ALIVE) {
      throw new Error('PGlite failed to initialize properly')
    }
  }

  #processStartupPacket(message: Uint8Array): Uint8Array {
    this.#readOffset = 0
    this.#writeOffset = 0
    this.#outputData = message
    const myProcPort = this.mod!._pgl_getMyProcPort()
    const result = this.mod!._ProcessStartupPacket(myProcPort, true, true)
    if (result !== 0) {
      throw new Error(`Cannot process startup packet + ${message.toString()}`)
    }

    this.mod!._pgl_sendConnData()

    this.mod!._pgl_pq_flush()
    this.#outputData = []

    if (this.#writeOffset) return this.#inputData.subarray(0, this.#writeOffset)
    return new Uint8Array(0)
  }

  copyToFS(filePath: string, data: Uint8Array, mode?: number) {
    copyToFS(this._getTarget().mod!.FS, filePath, data, mode)
  }
}
