import { Mutex } from 'async-mutex'
import { BasePGlite } from './base.js'
import { loadExtensionBundle, loadExtensions } from './extensionUtils.js'
import {
  type Filesystem,
  loadFs,
  parseDataDir,
  WASM_PREFIX,
} from './fs/index.js'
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
  PGliteSessionOptions,
  Transaction,
} from './interface.js'
import PostgresModFactory, {
  fixLongjmpStateForExtensions,
  type PostgresMod,
} from './postgresMod.js'

// Importing the source as the built version is not ESM compatible
import { Parser as ProtocolParser, serialize } from '@electric-sql/pg-protocol'
import {
  BackendMessage,
  DatabaseError,
  NoticeMessage,
  NotificationResponseMessage,
} from '@electric-sql/pg-protocol/messages'

import { initdb } from './initdb'

import { pglUtils } from '@electric-sql/pglite-utils'
import { OS, PGliteOS, PostgresProcess, ProcessInfo } from './processUtils'

// import fs from 'fs';

const postgresExePath = '/pglite/bin/postgres'
const initdbExePath = '/pglite/bin/initdb'

// Marks the options of an instance created by PGlite.createPostmaster()
const POSTMASTER = Symbol('pglite.postmaster')

/**
 * What an instance is:
 * - single: Postgres in single-user mode, one process and one session
 *   (PGlite.create)
 * - postmaster: the Postgres server process; it runs no queries itself,
 *   sessions are created from it (PGlite.createPostmaster)
 * - subprocess: a process started by a postmaster; a session is a backend
 *   subprocess (postmaster.createSession)
 */
type ProcessMode = 'single' | 'postmaster' | 'subprocess'

export class PGlite
  extends BasePGlite
  implements PGliteInterface, AsyncDisposable
{
  fs?: Filesystem
  protected mod?: PostgresMod

  // we handle Postgres' main longjmp manually, by intercepting it and exiting with this error code
  // keep in sync with pglitec.c->POSTGRES_MAIN_LONGJMP
  private readonly POSTGRES_MAIN_LONGJMP = 100
  // the instance running the postmaster, if there is one
  static #postmasterRunning: PGlite | undefined = undefined
  #mode: ProcessMode = 'single'
  // postmaster: the options it was created with, the defaults of its sessions
  #options: PGliteOptions = {}
  // postmaster: sessions are created one at a time
  #sessionMutex = new Mutex()
  // subprocess: the postmaster that started it
  #postmaster: PGlite | undefined = undefined
  #pendingChildProcesses = new Array<ProcessInfo>()
  #childProcesses = new Array<PostgresProcess>()
  // the Postgres process has run its exit sequence (proc_exit)
  #exited: boolean = false

  get isBackend(): boolean {
    return this.childType === 1
  }

  get isCheckpointer(): boolean {
    return this.childType === 10 // B_CHECKPOINTER
  }

  get isPostmaster(): boolean {
    return this.childType === PostgresProcess.PostmasterChildType
  }

  get ENV(): any {
    return this.mod?.ENV
  }

  readonly dataDir?: string

  #ready = false
  #closing = false
  #closed = false
  #relaxedDurability = false

  readonly waitReady: Promise<void>

  #queryMutex = new Mutex()
  #transactionMutex = new Mutex()
  #listenMutex = new Mutex()
  #fsSyncMutex = new Mutex()
  #fsSyncScheduled = false

  readonly debug: DebugLevel = 0

  #extensions: Extensions
  #extensionsClose: Array<() => Promise<void>> = []

  #protocolParser = new ProtocolParser()

  // These are the current ArrayBuffer that is being read or written to
  // during a query, such as COPY FROM or COPY TO.
  #queryReadBuffer?: ArrayBuffer
  #queryWriteChunks?: Uint8Array[]
  // postmaster: the session running a query. All processes use the
  // postmaster's filesystem, so its /dev/blob device serves every session.
  #activeSession: PGlite | undefined = undefined

  /** The instance whose query is reading or writing /dev/blob */
  get #blobOwner(): PGlite {
    return this.#activeSession ?? this
  }

  #notifyListeners = new Map<string, Set<(payload: string) => void>>()
  #globalNotifyListeners = new Set<(channel: string, payload: string) => void>()

  // receive data from wasm
  #pglite_socket_send: number = -1

  #currentResults: BackendMessage[] = []
  #currentThrowOnError: boolean = false
  #currentOnNotice: ((notice: NoticeMessage) => void) | undefined
  #currentOnRawData: ((data: Uint8Array) => void) | undefined

  // send data to wasm
  #pglite_socket_recv: number = -1
  // buffer that holds the data to be sent to wasm
  #outputData = new Uint8Array()
  // read index in the buffer
  #readOffset: number = 0
  #currentDatabaseError: DatabaseError | null = null

  #keepRawResponse: boolean = true
  // these are needed for point 2 above
  static readonly DEFAULT_RECV_BUF_SIZE: number = 1 * 1024 * 1024 // 1MB default
  static readonly MAX_BUFFER_SIZE: number = Math.pow(2, 30)
  // buffer that holds data received from wasm
  #inputData = new Uint8Array(0)
  // write index in the buffer
  #writeOffset: number = 0
  #running: boolean = false

  static readonly defParamsSingleMode = [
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
  ]

  static readonly defParams = [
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
    'listen_addresses=', // disable listening on TCP
    '-c',
    `unix_socket_directories=@pglite_abstract_socket`, // enable Unix-domain abstract socket
    // shared_memory_type: Postgres is built with EXEC_BACKEND, where only the
    // (default) sysv type exists
    '-c',
    `dynamic_shared_memory_type=mmap`, // shared memory in emscripten giving me a hard time
    // No parallel queries: the leader would have to wait for its workers in
    // the middle of the query, which a process cannot do yet.
    '-c',
    'max_parallel_workers_per_gather=0',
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
    super(
      options?.processInfo?.pid ??
        (dataDirOrPGliteOptions as any).processInfo?.pid ??
        PGliteOS.nextPid++,
      options?.processInfo?.childType ??
        (dataDirOrPGliteOptions as any).processInfo?.childType ??
        PostgresProcess.PostmasterChildType,
    )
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
    if (options.debug !== undefined) {
      this.debug = options.debug
    }

    // Enable relaxed durability if requested
    if (options.relaxedDurability !== undefined) {
      this.#relaxedDurability = options.relaxedDurability
    }

    // Save the extensions for later use
    this.#extensions = options.extensions ?? {}

    if (options.processInfo !== undefined) {
      this.#mode = 'subprocess'
      this.#postmaster = options.processInfo.parent as PGlite
    } else if ((options as any)[POSTMASTER]) {
      this.#mode = 'postmaster'
      this.#options = options
    }

    // Initialize the database, and store the promise so we can wait for it to be ready
    if (this.#mode === 'single') {
      this.waitReady = this.#initSingle(options)
    } else {
      this.waitReady = this.#initNormal(options)
    }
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
        : (dataDirOrPGliteOptions ?? {})

    const pg = new PGlite(resolvedOpts)
    await pg.waitReady
    return pg as any
  }

  /**
   * Create a postmaster: the Postgres server process of a multi-session
   * PGlite. It takes the same parameters as `PGlite.create()`.
   * The postmaster does not run queries itself; open sessions on it with
   * `createSession()`. Closing it closes its sessions.
   * @returns A promise that resolves to the postmaster when it's ready.
   */
  static async createPostmaster(options?: PGliteOptions): Promise<Postmaster>

  static async createPostmaster(
    dataDir?: string,
    options?: PGliteOptions,
  ): Promise<Postmaster>

  static async createPostmaster(
    dataDirOrPGliteOptions?: string | PGliteOptions,
    options?: PGliteOptions,
  ): Promise<Postmaster> {
    const resolvedOpts: PGliteOptions =
      typeof dataDirOrPGliteOptions === 'string'
        ? {
            dataDir: dataDirOrPGliteOptions,
            ...(options ?? {}),
          }
        : { ...(dataDirOrPGliteOptions ?? {}) }
    ;(resolvedOpts as any)[POSTMASTER] = true

    // The emulated OS (process table, common memory, shared memory
    // segments) exists once: it can host one Postgres server at a time.
    if (PGlite.#postmasterRunning) {
      throw new Error(
        'A postmaster is already running: close it before creating another one',
      )
    }
    const pg = new PGlite(resolvedOpts)
    PGlite.#postmasterRunning = pg
    try {
      await pg.waitReady
      return new Postmaster(pg)
    } catch (e) {
      PGlite.#postmasterRunning = undefined
      throw e
    }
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

  async #initSingle(options: PGliteOptions) {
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
      pglUtils.startWasmDownload(
        new URL('../release/pglite.wasm', import.meta.url),
      )
    }

    if (!options.initdbWasmModule) {
      // Start the wasm download in the background so it's ready when we need it
      pglUtils.startWasmDownload(
        new URL('../release/initdb.wasm', import.meta.url),
      )
    }

    // Get the fs bundle
    // We don't await the loading of the fs bundle at this point as we can continue
    // with other work.
    // It's resolved value `fsBundleBuffer` is set and used in `getPreloadedPackage`
    // which is called via `PostgresModFactory` after we have awaited
    // `fsBundleBufferPromise` below.
    const fsBundleUrl = new URL('../release/pglite.data', import.meta.url)
    const fsBundleBufferPromise = options.fsBundle
      ? options.fsBundle.arrayBuffer()
      : pglUtils.getFsBundle(fsBundleUrl)
    let fsBundleBuffer: ArrayBuffer
    fsBundleBufferPromise.then((buffer) => {
      fsBundleBuffer = buffer
    })

    const wasmMemory = new WebAssembly.Memory({
      initial: options.initialMemory
        ? options.initialMemory / (64 * 1024)
        : 2048,
      maximum: 32768,
      shared: true,
    })

    let emscriptenOpts: Partial<PostgresMod> = {
      thisProgram: postgresExePath,
      WASM_PREFIX,
      arguments: args,
      noExitRuntime: true,
      wasmMemory: wasmMemory,
      // Provide a stdin that returns EOF to avoid browser prompt
      stdin: () => null,
      print: (text: string) => {
        this.#print(text)
      },
      printErr: (text: string) => {
        this.#printErr(text)
      },
      instantiateWasm: (imports, successCallback) => {
        const moduleUrl = new URL('../release/pglite.wasm', import.meta.url)

        pglUtils
          .instantiateWasm(imports, moduleUrl, options.pgliteWasmModule)
          .then(({ instance, module }) => {
            // @ts-ignore wrong type in Emscripten typings
            successCallback(instance, module)
          })
        return {}
      },
      getPreloadedPackage: (remotePackageName, remotePackageSize) => {
        if (remotePackageName === 'pglite.data') {
          if (!options.masterFS) {
            if (fsBundleBuffer.byteLength !== remotePackageSize) {
              throw new Error(
                `Invalid FS bundle size: ${fsBundleBuffer.byteLength} !== ${remotePackageSize}`,
              )
            }
            return fsBundleBuffer
          } else {
            return new ArrayBuffer(0)
          }
        }
        throw new Error(`Unknown package: ${remotePackageName}`)
      },
      preRun: [
        (mod: PostgresMod) => {
          this.mod = mod
        },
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
          mod.ENV.PGDATA = pglUtils.PGDATA
          mod.ENV.PGUSER = options.username ?? 'postgres'
          mod.ENV.PGDATABASE = options.database ?? 'postgres'
          mod.ENV.LC_CTYPE = 'en_US.UTF-8'
          mod.ENV.TZ = 'UTC'
          mod.ENV.PGTZ = 'UTC'
          mod.ENV.PGCLIENTENCODING = 'UTF8'

          // some extensions might need their own ENV variables
          // TODO: move this to the extension init function
          for (const [extName] of Object.entries(this.#extensions)) {
            if (extName === 'postgis') {
              mod.ENV.PROJ_DATA = `${WASM_PREFIX}/share/proj`
            }
          }
        },
        (mod: PostgresMod) => {
          mod.FS.chmod('/home/postgres/.pgpass', 0o0600) // https://www.postgresql.org/docs/current/libpq-pgpass.html
          mod.FS.chmod(initdbExePath, 0o0555)
          mod.FS.chmod(postgresExePath, 0o0555)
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
      }
    }
    emscriptenOpts['pg_extensions'] = extensionBundlePromises

    // Await the fs bundle - we do this just before calling PostgresModFactory
    // as it needs the fs bundle to be ready.
    await fsBundleBufferPromise

    // Load the database engine
    this.mod = await PostgresModFactory(emscriptenOpts)

    // Sync the filesystem from any previous store
    await this.fs!.initialSyncFs()

    if (!options.noInitDb) {
      // If the user has provided a tarball to load the database from, do that now.
      // We do this after the initial sync so that we can throw if the database
      // already exists.
      if (options.loadDataDir) {
        if (this.mod.FS.analyzePath(pglUtils.PGDATA + '/PG_VERSION').exists) {
          throw new Error('Database already exists, cannot load from tarball')
        }
        this.#log('pglite: loading data from tarball')
        await loadTar(this.mod.FS, options.loadDataDir, pglUtils.PGDATA)
      } else {
        // Check if the database exists in the file system, if not we run initdb
        if (this.mod.FS.analyzePath(pglUtils.PGDATA + '/PG_VERSION').exists) {
          this.#log('pglite: found DB, resuming')
        } else {
          this.#log('pglite: no db in filesystem, running initdb')

          const pgInitDbOpts = { ...options }
          pgInitDbOpts.noInitDb = true
          pgInitDbOpts.dataDir = undefined
          pgInitDbOpts.extensions = undefined
          pgInitDbOpts.loadDataDir = undefined
          const pg_initDb = await PGlite.create(pgInitDbOpts)

          // Initialize the database
          const initdbResult = await initdb({
            pg: pg_initDb,
            debug: options.debug,
            args: options.initdbArgs,
            wasmModule: options.initdbWasmModule,
          })

          if (initdbResult.exitCode !== 0) {
            if (!initdbResult.stderr.includes('exists but is not empty')) {
              throw new Error(
                'INITDB failed to initialize: ' + initdbResult.stderr,
              )
            }
          }

          const pgdatatar = await pg_initDb.dumpDataDir('none')
          pg_initDb.close()
          await loadTar(this.mod.FS, pgdatatar, pglUtils.PGDATA)

          // Sync any changes back to the persisted store (if there is one)
          // TODO: only sync here if initdb did init db.
          await this.syncToFs()
        }
      }

      // Start compiling dynamic extensions present in FS.
      await loadExtensions(this.mod, (...args) => this.#log(...args))

      this.mod!._pgl_setPGliteActive(1)
      this.mod!._pgl_setPGliteSingleMode(1)

      let startParams
      if (this.#mode === 'single') {
        startParams = [
          '--single', // selects single-user mode (must be first argument)
          ...(options.startParams || PGlite.defParamsSingleMode),
          ...(this.debug ? ['-d', this.debug.toString()] : []),
        ]
      } else {
        startParams = [
          ...(options.startParams || PGlite.defParams),
          ...(this.debug ? ['-d', this.debug.toString()] : []),
        ]
      }

      this.#start({
        pgDataFolder: pglUtils.PGDATA,
        startParams,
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
  }

  /**
   * Initialize the database in normal mode
   * @returns A promise that resolves when the database is ready
   */
  async #initNormal(options: PGliteOptions) {
    if (this.isPostmaster) {
      return this.#createPostmaster(options)
    } else {
      return this.#createSubprocess(options)
    }
  }

  async #createSubprocess(options: PGliteOptions<Extensions>) {
    // Get the fs bundle
    const fsBundleUrl = new URL('../release/pglite.data', import.meta.url)
    const fsBundleBufferPromise = options.fsBundle
      ? options.fsBundle.arrayBuffer()
      : pglUtils.getFsBundle(fsBundleUrl)

    const fsBundleBuffer = await fsBundleBufferPromise

    const emscriptenOpts: Partial<PostgresMod> = this.getPostgresMod(
      options,
      [],
      fsBundleBuffer,
    )

    // Load the database engine
    this.mod = await PostgresModFactory(emscriptenOpts)

    const processInfo = options.processInfo!
    if (!processInfo.childKind || !processInfo.paramFile) {
      throw new Error(`Process ${this.pid} has no launch parameters`)
    }

    // All processes see the same files and the same file descriptors.
    // The child finds its parameter file and the descriptors it inherits
    // from the postmaster (client socket, postmaster death pipe) by number.
    this.mod.setFS(options.masterFS)
    this.fs = options.fs

    this.mod._pgl_setPGliteActive(1)

    if (this.isBackend) {
      // the backend reads the startup packet from its client socket
      const enc = new TextEncoder()
      const params = [
        ...enc.encode('user\0postgres\0'),
        // ...enc.encode('database\0postgres\0'),
        // ...enc.encode('application_name\0pglite\0'),
        // ...enc.encode('client_encoding\0UTF8\0'),
        // ...enc.encode('DateStyle\0ISO, MDY\0'),
        0x00, // terminator
      ]
      const len = 4 + 4 + params.length // length field + version + params
      const buf = new Uint8Array(len)
      const view = new DataView(buf.buffer)
      view.setInt32(0, len) // length (big-endian)
      view.setInt32(4, 0x00030000) // protocol 3.0
      buf.set(params, 8)
      this.#outputData = buf
    }

    // This is what the postmaster's execv() would have started:
    //   postgres --forkchild=<kind> <param file>
    // main() dispatches to SubPostmasterMain(), which reads the parameter
    // file, re-attaches to shared memory and runs the child's main function.
    let exitStatus: number | undefined
    try {
      exitStatus = this.mod.callMain([
        `--forkchild=${processInfo.childKind}`,
        processInfo.paramFile,
      ])
    } catch (e: any) {
      this.#log('SubPostmasterMain', e.toString())
      if (e.status !== null && e.status !== undefined) {
        exitStatus = e.status
      } else {
        console.error('unknown error occured', e.toString())
      }
    }

    if (exitStatus !== undefined) {
      if (exitStatus === 102) {
        // PGlite intentional exit on poll and no self latch set - good
        this.#log('exit on empty poll + no self latch set', this.pid)
      } else if (exitStatus === 0) {
        this.#log('child exited normally', this.pid)
        this.#exited = true
        PGliteOS.reportChildExit(processInfo.parent.pid, this.pid, exitStatus)
        processInfo.parent.Module._PostmasterServerLoopOnce()
      } else if (exitStatus === 99) {
        // B_BACKEND exit on no more data
        console.log('B_BACKEND: no more data to process')
      } else {
        console.error('unhandled exit status', exitStatus)
        // exit(103) is the backend waiting for its client; anything else
        // went through proc_exit()
        this.#exited = exitStatus !== 103
      }
    }

    this.#running = true

    this.#ready = true

    if (this.isBackend) {
      // const result = await this.exec('SELECT version()')
      // console.log(JSON.stringify(result))

      if (options.username) {
        await this.exec(`SET ROLE ${options.username};`)
      }

      // Init array types
      await this._initArrayTypes()
    }
  }

  async #createPostmaster(options: PGliteOptions<Extensions>) {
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
      pglUtils.startWasmDownload(
        new URL('../release/pglite.wasm', import.meta.url),
      )
    }

    if (!options.initdbWasmModule) {
      // Start the wasm download in the background so it's ready when we need it
      pglUtils.startWasmDownload(
        new URL('../release/initdb.wasm', import.meta.url),
      )
    }

    // Get the fs bundle
    const fsBundleUrl = new URL('../release/pglite.data', import.meta.url)
    const fsBundleBufferPromise = options.fsBundle
      ? options.fsBundle.arrayBuffer()
      : pglUtils.getFsBundle(fsBundleUrl)

    const fsBundleBuffer = await fsBundleBufferPromise
    let emscriptenOpts: Partial<PostgresMod> = this.getPostgresMod(
      options,
      args,
      fsBundleBuffer,
    )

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
      }
    }
    emscriptenOpts['pg_extensions'] = extensionBundlePromises

    // Await the fs bundle - we do this just before calling PostgresModFactory
    // as it needs the fs bundle to be ready.
    await fsBundleBufferPromise

    // Load the database engine
    this.mod = await PostgresModFactory(emscriptenOpts)

    // Sync the filesystem from any previous store
    await this.fs!.initialSyncFs()

    if (!options.noInitDb) {
      // If the user has provided a tarball to load the database from, do that now.
      // We do this after the initial sync so that we can throw if the database
      // already exists.
      if (options.loadDataDir) {
        if (this.mod.FS.analyzePath(pglUtils.PGDATA + '/PG_VERSION').exists) {
          throw new Error('Database already exists, cannot load from tarball')
        }
        this.#log('pglite: loading data from tarball')
        await loadTar(this.mod.FS, options.loadDataDir, pglUtils.PGDATA)
      } else {
        // Check if the database exists in the file system, if not we run initdb
        if (this.mod.FS.analyzePath(pglUtils.PGDATA + '/PG_VERSION').exists) {
          this.#log('pglite: found DB, resuming')
        } else {
          this.#log('pglite: no db in filesystem, running initdb')

          const pgInitDbOpts = { ...options }
          pgInitDbOpts.noInitDb = true
          pgInitDbOpts.dataDir = undefined
          pgInitDbOpts.extensions = undefined
          pgInitDbOpts.loadDataDir = undefined
          const pg_initDb = await PGlite.create(pgInitDbOpts)

          // Initialize the database
          const initdbResult = await initdb({
            pg: pg_initDb,
            debug: options.debug,
            args: options.initdbArgs,
            wasmModule: options.initdbWasmModule,
          })

          if (initdbResult.exitCode !== 0) {
            if (!initdbResult.stderr.includes('exists but is not empty')) {
              throw new Error(
                'INITDB failed to initialize: ' + initdbResult.stderr,
              )
            }
          }

          const pgdatatar = await pg_initDb.dumpDataDir('none')
          pg_initDb.close()

          // nuke shared wasm memory
          // PGliteOS.resetWasmMemory()
          // this.mod.wasmMemory = PGliteOS.wasmMemory

          await loadTar(this.mod.FS, pgdatatar, pglUtils.PGDATA)
          // const x = this.mod.FS.readFile('/pglite/data/global/1262')

          // await fs.writeFileSync(`/tmp/pglite.main.bin`, x)

          // Sync any changes back to the persisted store (if there is one)
          // TODO: only sync here if initdb did init db.
          await this.syncToFs()
        }
      }

      // Start compiling dynamic extensions present in FS.
      await loadExtensions(this.mod, (...args) => this.#log(...args))

      this.mod!._pgl_setPGliteActive(1)

      const startParams = [
        ...(options.startParams || PGlite.defParams),
        ...(this.debug ? ['-d', this.debug.toString()] : []),
      ]

      await this.#start({
        pgDataFolder: pglUtils.PGDATA,
        startParams,
      })

      this.#running = true
      this.#ready = true
    }
  }

  private getPostgresMod(
    options: PGliteOptions<Extensions>,
    args: string[] | undefined,
    fsBundleBuffer?: ArrayBuffer,
  ) {
    // A process of a multi-process PGlite lives in its own part of the
    // memory common to all processes. Otherwise (single mode, or the helper
    // instance used to run initdb) the process has a memory of its own.
    const useCommonMemory =
      options.processInfo !== undefined ||
      (this.#mode === 'postmaster' && !options.noInitDb)
    if (useCommonMemory) {
      this.memoryBase = PGliteOS.allocProcessMemory(this.pid)
    }
    const memoryBase = this.memoryBase
    // Where the glue thinks the stack of the module is (it knows nothing
    // about our placement), and what was in memory at the end of that stack
    let glueStack: { low: number; high: number; saved: Uint32Array } | undefined
    let wasmExports: any
    // the guard an assertions build of the glue keeps at the end of the stack
    const STACK_COOKIE = [0x02135467, 0x89bacdfe]

    const emscriptenOpts: Partial<PostgresMod> = {
      thisProgram: postgresExePath,
      WASM_PREFIX,
      arguments: args,
      noExitRuntime: true,
      wasmMemory: useCommonMemory ? PGliteOS.wasmMemory : undefined,
      // Provide a stdin that returns EOF to avoid browser prompt
      stdin: () => null,
      print: (text: string) => {
        this.#print(text)
      },
      printErr: (text: string) => {
        this.#printErr(text)
      },
      instantiateWasm: (imports, successCallback) => {
        const moduleUrl = new URL('../release/pglite.wasm', import.meta.url)
        if (memoryBase) {
          // The module asks the glue where its heap and stack are through
          // these three entries. The glue fills in the ones that are still
          // unset after instantiation, so set them now: to this process'
          // part of the common memory.
          const env = (imports as any).env
          const gotMem = (imports as any)['GOT.mem']
          // The stack limits only exist in a build with stack checks
          // (debug); asking for an entry the glue cannot resolve makes it
          // fail later.
          for (const name of ['__heap_base', '__stack_high', '__stack_low']) {
            if (typeof env[name] !== 'number') continue
            gotMem[name].value = env[name] + memoryBase
          }
          if (typeof env.__stack_low === 'number') {
            glueStack = {
              low: env.__stack_low,
              high: env.__stack_high,
              saved: new Uint32Array(
                PGliteOS.wasmMemory.buffer,
                env.__stack_low,
                2,
              ).slice(),
            }
          }
        }
        pglUtils
          .instantiateWasm(
            imports,
            moduleUrl,
            options.pgliteWasmModule,
            memoryBase,
          )
          .then(({ instance, module }) => {
            wasmExports = instance.exports
            // @ts-ignore wrong type in Emscripten typings
            successCallback(instance, module)
          })
        return {}
      },
      getPreloadedPackage: (remotePackageName, remotePackageSize) => {
        if (remotePackageName === 'pglite.data') {
          if (!options.masterFS) {
            if (fsBundleBuffer!.byteLength !== remotePackageSize) {
              throw new Error(
                `Invalid FS bundle size: ${fsBundleBuffer!.byteLength} !== ${remotePackageSize}`,
              )
            }
            return fsBundleBuffer!
          } else {
            return new ArrayBuffer(0)
          }
        }
        throw new Error(`Unknown package: ${remotePackageName}`)
      },
      preRun: [
        (mod: PostgresMod) => {
          this.mod = mod
        },
        () => {
          // A glue built with assertions has, just before this, set the
          // stack limits to where it thinks the stack is and written its
          // guard there. That place belongs to somebody else (the shared
          // region): put back what was there and move limits and guard to
          // our own stack.
          if (!memoryBase || !glueStack) return
          const buffer = PGliteOS.wasmMemory.buffer
          const guard = new Uint32Array(buffer, glueStack.low, 2)
          if (guard[0] === STACK_COOKIE[0] && guard[1] === STACK_COOKIE[1]) {
            guard.set(glueStack.saved)
            new Uint32Array(buffer, glueStack.low + memoryBase, 2).set(
              STACK_COOKIE,
            )
            wasmExports.emscripten_stack_set_limits(
              glueStack.high + memoryBase,
              glueStack.low + memoryBase,
            )
          }
        },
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
              const buf = this.#blobOwner.#queryReadBuffer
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
              const owner = this.#blobOwner
              owner.#queryWriteChunks ??= []
              owner.#queryWriteChunks.push(
                buffer.slice(offset, offset + length),
              )
              return length
            },
            llseek: (stream: any, offset: number, whence: number) => {
              const buf = this.#blobOwner.#queryReadBuffer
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
          mod.ENV.PGDATA = pglUtils.PGDATA
          mod.ENV.PGUSER = options.username ?? 'postgres'
          mod.ENV.PGDATABASE = options.database ?? 'postgres'
          mod.ENV.LC_CTYPE = 'en_US.UTF-8'
          mod.ENV.TZ = 'UTC'
          mod.ENV.PGTZ = 'UTC'
          mod.ENV.PGCLIENTENCODING = 'UTF8'

          // some extensions might need their own ENV variables
          // TODO: move this to the extension init function
          for (const [extName] of Object.entries(this.#extensions)) {
            if (extName === 'postgis') {
              mod.ENV.PROJ_DATA = `${WASM_PREFIX}/share/proj`
            }
          }
        },
        (mod: PostgresMod) => {
          mod.FS.chmod('/home/postgres/.pgpass', 0o0600) // https://www.postgresql.org/docs/current/libpq-pgpass.html
          mod.FS.chmod(initdbExePath, 0o0555)
          mod.FS.chmod(postgresExePath, 0o0555)
        },
        // (mod: PostgresMod) => {
        //   if (options.proxyFS) {
        //     mod.FS = options.proxyFS
        //     // try {
        //     //   mod.FS.mkdir(pglUtils.PG_ROOT)
        //     // } catch (e: any) {
        //     //   console.error(e.toString())
        //     // }
        //     // mod.FS.mount(
        //     //   mod.PROXYFS,
        //     //   {
        //     //     root: pglUtils.PG_ROOT,
        //     //     fs: options.proxyFS,
        //     //   },
        //     //   pglUtils.PG_ROOT
        //     // )
        //     // mod.PIPEFS = options.processInfo!.parent.Module.PIPEFS
        //   }
        // },
      ],
    }
    return emscriptenOpts
  }

  #onRuntimeInitialized(mod: PostgresMod) {
    fixLongjmpStateForExtensions(mod)
    if (this.memoryBase !== undefined) {
      // the heap must stay inside this process' part of the common memory
      mod._pgl_set_heap_limit(this.memoryBase + OS.PROCESS_SIZE)
    }
    this.addOsFunctions(PGliteOS)
    PGliteOS.registerProcess(this)

    // set the socket send callback
    this.#pglite_socket_send = mod.addFunction(
      (_fd: number, ptr: number, length: number, _flags: number) => {
        ptr >>>= 0 // a pointer from wasm, see OS.MEMORY_SIZE
        let bytes
        try {
          bytes = this.mod!.HEAPU8.subarray(ptr, ptr + length)
        } catch (e: any) {
          console.error('error', e)
          throw e
        }
        this.#protocolParser.parse(bytes, (msg) => {
          const parsedMsg = this.#parse(msg)
          if (parsedMsg) {
            this.#currentResults.push(parsedMsg)
          }
        })
        if (this.#keepRawResponse) {
          const copied = bytes.slice()
          if (this.#currentOnRawData) {
            try {
              this.#currentOnRawData(copied)
            } catch (e) {
              // swallow
              this.#log('Error in onRawData() callback', e)
            }
          } else {
            let requiredSize = this.#writeOffset + copied.length
            if (requiredSize > this.#inputData.length) {
              const newSize =
                this.#inputData.length +
                (this.#inputData.length >> 1) +
                requiredSize
              if (requiredSize > PGlite.MAX_BUFFER_SIZE) {
                requiredSize = PGlite.MAX_BUFFER_SIZE
              }
              const newBuffer = new Uint8Array(newSize)
              newBuffer.set(this.#inputData.subarray(0, this.#writeOffset))
              this.#inputData = newBuffer
            }
            this.#inputData.set(copied, this.#writeOffset)
            this.#writeOffset += copied.length
          }
        }
        return length
      },
      'iipii',
    )

    // set the socket recv callback
    this.#pglite_socket_recv = mod.addFunction(
      (_fd: number, ptr: number, max_length: number, _flags: number) => {
        ptr >>>= 0
        // copy current data to wasm buffer
        let length = this.#outputData.length - this.#readOffset
        if (length > max_length) {
          length = max_length
        }

        if (length === 0) {
          // no more data to read, exit!
          // first, reset message reading
          this.mod!._pq_endmsgread()
          // now exit with specific code so we can intercept it
          this.mod!._exit(103)
        }

        this.mod!.HEAP8.set(
          (this.#outputData as Uint8Array).subarray(
            this.#readOffset,
            this.#readOffset + length,
          ),
          ptr,
        )
        this.#readOffset += length

        return length
      },
      'iipii',
    )

    mod._pgl_set_send_fn(this.#pglite_socket_send)
    mod._pgl_set_recv_fn(this.#pglite_socket_recv)
  }
  /**
   * The Postgres Emscripten Module
   */
  get Module() {
    return this.mod!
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
    await this._checkReady()
    this.#closing = true

    if (this.#mode === 'subprocess') {
      this.#closeSubprocess()
      return
    }

    if (this.#mode === 'postmaster') {
      // Stop the processes started by this postmaster, last started first:
      // the backends go before the auxiliary processes they rely on.
      this.#pendingChildProcesses.length = 0
      for (const child of this.#childProcesses.reverse()) {
        // a session may have been closed by its user already
        if ((child as PGlite).closed) continue
        try {
          await (child as PGlite).close()
        } catch (e: any) {
          this.#log(`Error closing process ${child.pid}`, e.toString())
        }
      }
      this.#childProcesses = []
    }

    // Close all extensions
    for (const closeFn of this.#extensionsClose) {
      await closeFn()
    }

    // Close the database
    try {
      this.mod!._pgl_setPGliteActive(0)
      if (this.#mode === 'single') {
        await this.execProtocol(serialize.end())
      }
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
      this.mod!.removeFunction(this.#pglite_socket_recv)
      this.mod!.removeFunction(this.#pglite_socket_send)
      // The process is gone for the OS: its part of the common memory is
      // free again and its shared memory attachments are dropped.
      this.removeOsFunctions()
      PGliteOS.unregisterProcess(this)
      if (this.#mode === 'postmaster') {
        // (the helper instance that runs initdb is not the running one)
        if (PGlite.#postmasterRunning === this) {
          PGlite.#postmasterRunning = undefined
        }
        PGliteOS.postmasterListenSocket = -1
      }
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
      this.mod!._emscripten_force_exit(/* exit code */ 0)
    } catch (e: any) {
      this.#log(e)
      if (e.status !== 0) {
        this.#log('Error when exiting', e.toString())
      }
    }
  }

  /**
   * Stop a process started by a postmaster.
   *
   * The process is not running: it left its main loop the last time it had
   * nothing to do. So we cannot signal it and let it shut down by itself;
   * instead we run what its exit would have run (Postgres' proc_exit
   * callbacks: release the PGPROC, locks, shared memory...), and then tell
   * the OS that the process is gone.
   * The filesystem belongs to the postmaster and is left alone.
   */
  #closeSubprocess() {
    const mod = this.mod!
    try {
      mod._pgl_setPGliteActive(0)
      if (!this.#exited) {
        if (this.isCheckpointer) {
          // What the checkpointer does when the postmaster tells it to shut
          // down: write the shutdown checkpoint. It is the last process to
          // be stopped, nobody else writes anymore.
          mod._ShutdownXLOG(0, 0)
        }
        mod._pgl_run_atexit_funcs()
        this.#exited = true
      }
    } catch (e: any) {
      const err = e as { name: string; status: number }
      if (!(err.name === 'ExitStatus' && err.status === 0)) {
        this.#log(`Error closing process ${this.pid}`, e.toString())
      }
    } finally {
      mod.removeFunction(this.#pglite_socket_recv)
      mod.removeFunction(this.#pglite_socket_send)
      this.removeOsFunctions()
      const postmaster = this.#postmaster
      if (postmaster && !postmaster.#closing && !postmaster.closed) {
        // closed on its own (a session ended by its user): the postmaster
        // gets SIGCHLD and reaps the process, as for any exiting child
        try {
          PGliteOS.reportChildExit(postmaster.pid, this.pid, 0)
          postmaster.postmasterLoopOnce()
        } catch (e: any) {
          this.#log(`Error reporting exit of ${this.pid}`, e.toString())
        }
        postmaster.#childProcesses = postmaster.#childProcesses.filter(
          (proc) => proc !== this,
        )
      }
      PGliteOS.unregisterProcess(this)
    }

    this.#closed = true
    this.#closing = false
    this.#ready = false
    this.#running = false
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
    this.#queryReadBuffer = blob ? await blob.arrayBuffer() : undefined
  }

  /**
   * Cleanup the current file
   */
  async _cleanupBlob() {
    this.#queryReadBuffer = undefined
  }

  /**
   * Get the written blob from the current query
   * @returns The written blob
   */
  async _getWrittenBlob(): Promise<Blob | undefined> {
    if (!this.#queryWriteChunks) {
      return undefined
    }
    const blob = new Blob(this.#queryWriteChunks)
    this.#queryWriteChunks = undefined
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
  execProtocolRawSync(message: Uint8Array) {
    if (this.#mode === 'postmaster') {
      throw new Error('A postmaster does not run queries')
    }
    const mod = this.mod!
    if (this.#postmaster) {
      this.#postmaster.#activeSession = this
    }

    this.#readOffset = 0
    this.#writeOffset = 0
    this.#outputData = message.slice() // make a copy of the message

    if (
      this.#keepRawResponse &&
      this.#inputData.length !== PGlite.DEFAULT_RECV_BUF_SIZE
    ) {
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
        try {
          mod._PostgresMainLoopOnce()
        } catch (e: any) {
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

    this.#outputData = new Uint8Array()

    if (this.#keepRawResponse && this.#writeOffset) {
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
  ) {
    this.#currentOnRawData = onRawData
    this.execProtocolRawSync(message)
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
    this.#currentThrowOnError = throwOnError
    this.#currentOnNotice = onNotice
    this.#currentResults = []
    this.#currentDatabaseError = null

    const data = await this.execProtocolRaw(message, { syncToFs })

    const databaseError = this.#currentDatabaseError
    this.#currentThrowOnError = false
    this.#currentOnNotice = undefined
    this.#currentDatabaseError = null
    const result = { messages: this.#currentResults, data }
    this.#currentResults = []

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
    this.#currentThrowOnError = throwOnError
    this.#currentOnNotice = onNotice
    this.#currentResults = []
    this.#currentDatabaseError = null

    this.#keepRawResponse = false

    await this.execProtocolRaw(message, { syncToFs })

    this.#keepRawResponse = true

    const databaseError = this.#currentDatabaseError
    this.#currentThrowOnError = false
    this.#currentOnNotice = undefined
    this.#currentDatabaseError = null
    const result = this.#currentResults
    this.#currentResults = []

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
    if (!this.#currentDatabaseError) {
      if (msg instanceof DatabaseError) {
        if (this.#currentThrowOnError) {
          this.#currentDatabaseError = msg
        }
        // TODO: Do we want to wrap the error in a custom error?
      } else if (msg instanceof NoticeMessage) {
        if (this.debug > 0) {
          // Notice messages are warnings, we should log them
          console.warn(msg)
        }
        if (this.#currentOnNotice) {
          this.#currentOnNotice(msg)
        }
      } else if (msg instanceof NotificationResponseMessage) {
        // We've received a notification, call the listeners
        const listeners = this.#notifyListeners.get(msg.channel)
        if (listeners) {
          listeners.forEach((cb) => {
            // We use queueMicrotask so that the callback is called after any
            // synchronous code has finished running.
            queueMicrotask(() => cb(msg.payload))
          })
        }
        this.#globalNotifyListeners.forEach((cb) => {
          queueMicrotask(() => cb(msg.channel, msg.payload))
        })
      }
      return msg
    }
    return null
  }

  /**
   * Check if the database is in a transaction
   * @returns True if the database is in a transaction, false otherwise
   */
  isInTransaction() {
    const result = this.mod!._IsTransactionBlock()
    return result !== 0
  }

  /**
   * Perform any sync operations implemented by the filesystem, this is
   * run after every query to ensure that the filesystem is synced.
   */
  async syncToFs() {
    if (this.#fsSyncScheduled) {
      return
    }
    this.#fsSyncScheduled = true

    const doSync = async () => {
      await this.#fsSyncMutex.runExclusive(async () => {
        this.#fsSyncScheduled = false
        await this.fs!.syncToFs(this.#relaxedDurability)
      })
    }

    if (this.#relaxedDurability) {
      doSync()
    } else {
      await doSync()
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
   * @returns The tarball as a File object where available, and fallback to a Blob
   */
  async dumpDataDir(
    compression?: DumpTarCompressionOptions,
  ): Promise<File | Blob> {
    await this._checkReady()
    const dbname = this.dataDir?.split('/').pop() ?? 'pgdata'
    return this.fs!.dumpTar(dbname, compression)
  }

  /**
   * Run a function in a mutex that's exclusive to queries
   * @param fn The query to run
   * @returns The result of the query
   */
  _runExclusiveQuery<T>(fn: () => Promise<T>): Promise<T> {
    return this.#queryMutex.runExclusive(fn)
  }

  /**
   * Run a function in a mutex that's exclusive to transactions
   * @param fn The function to run
   * @returns The result of the function
   */
  _runExclusiveTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const x = this.#transactionMutex.runExclusive(fn)
    return x
  }

  async clone(): Promise<PGliteInterface> {
    const dump = await this.dumpDataDir('none')
    return PGlite.create({ loadDataDir: dump, extensions: this.#extensions })
  }

  _runExclusiveListen<T>(fn: () => Promise<T>): Promise<T> {
    return this.#listenMutex.runExclusive(fn)
  }

  callMain(args: string[]): number {
    return this.mod!.callMain(args)
  }

  #setPGliteActive(): void {
    if (this.#mode !== 'single') {
      throw new Error('not in single mode')
    }
    if (this.#running) {
      throw new Error('PGlite single mode already running')
    }

    this.mod!._pgl_startPGlite()
    this.#running = true
  }

  async #start(opts: {
    pgDataFolder: string
    startParams: string[]
  }): Promise<void> {
    const args = [...opts.startParams, '-D', opts.pgDataFolder]
    const result = this.mod!.callMain(args)
    if (this.#mode === 'single') {
      if (result !== 99)
        throw new Error('PGlite (single mode) failed to initialize properly')
    } else {
      // the postmaster
      if (result === 102) {
        // it is now waiting for connections; start the processes it
        // launched on the way (checkpointer, background writer...)
        await this.#startPendingSubprocesses()
      } else {
        throw new Error('PGlite (normal mode) failed to initialize properly')
      }
    }
  }

  private postmasterLoopOnce() {
    try {
      this.mod!._PostmasterServerLoopOnce()
    } catch (e: any) {
      this.#log('Postmaster exited', JSON.stringify(e))
      if (e.status !== null && e.status !== undefined) {
        if (e.status === 102) {
          this.#log('Postmaster exit was expected')
        } else {
          throw new Error(`Unexpected Postmaster exit code ${e.status}`)
        }
      }
    }
  }

  #processStartupPacket(message: Uint8Array): Uint8Array {
    this.#readOffset = 0
    this.#writeOffset = 0
    this.#outputData = message.slice()
    const myProcPort = this.mod!._pgl_getMyProcPort()
    const result = this.mod!._ProcessStartupPacket(myProcPort, true, true)
    if (result !== 0) {
      throw new Error(`Cannot process startup packet + ${message.toString()}`)
    }

    this.mod!._pgl_sendConnData()

    this.mod!._pgl_pq_flush()
    this.#outputData = new Uint8Array()

    if (this.#writeOffset) return this.#inputData.subarray(0, this.#writeOffset)
    return new Uint8Array(0)
  }

  protected pglite_fork(
    childType: number,
    childKind: string,
    paramFile: string,
  ): number {
    const pid = PGliteOS.nextPid++

    this.#pendingChildProcesses.push({
      pid,
      childType,
      childKind,
      paramFile,
      parent: this,
    })

    return pid
  }

  /**
   * Start the processes the postmaster has launched.
   * @param sessionOptions options for the backends among them
   * @returns the processes started
   */
  async #startPendingSubprocesses(
    sessionOptions: PGliteSessionOptions = {},
  ): Promise<PGlite[]> {
    const started: PGlite[] = []
    let pendingProc = this.#pendingChildProcesses.shift()
    while (pendingProc) {
      const proc = await this.#startSubProcess(pendingProc, sessionOptions)
      this.#childProcesses.push(proc)
      started.push(proc)

      pendingProc = this.#pendingChildProcesses.shift()
    }
    return started
  }

  async #startSubProcess(
    processInfo: ProcessInfo,
    sessionOptions: PGliteSessionOptions,
  ): Promise<PGlite> {
    this.#log('starting process', processInfo.pid, processInfo.childType)
    const isBackend = processInfo.childType === 1 // B_BACKEND
    const newProcess = await PGlite.create({
      debug: this.#options.debug,
      ...(isBackend
        ? {
            username: this.#options.username,
            parsers: this.#options.parsers,
            serializers: this.#options.serializers,
            ...sessionOptions,
          }
        : {}),
      processInfo,
      masterFS: this.Module.FS,
      noInitDb: true,
      fs: this.fs,
    })
    return newProcess
  }

  /**
   * Start a backend for a new session. Used by Postmaster.createSession().
   * @internal
   */
  async _createSession(options: PGliteSessionOptions = {}): Promise<PGlite> {
    if (this.#mode !== 'postmaster') {
      throw new Error('Not a postmaster')
    }
    await this._checkReady()
    return this.#sessionMutex.runExclusive(async () => {
      // a client connects: the postmaster accepts and launches a backend
      this.triggerNewConnection()
      this.postmasterLoopOnce()
      const started = await this.#startPendingSubprocesses(options)
      const session = started.find((proc) => proc.isBackend)
      if (!session) {
        throw new Error('The postmaster did not start a backend')
      }
      return session
    })
  }
}

/**
 * The Postgres server process of a multi-session PGlite.
 *
 * A postmaster runs no queries. It owns the database files and the
 * background processes, and sessions are opened on it: each session is a
 * Postgres backend process of its own, with the interface of a PGlite.
 *
 * Create one with `PGlite.createPostmaster()`.
 */
export class Postmaster implements AsyncDisposable {
  // the instance running the postmaster process
  #pg: PGlite

  /** @internal use `PGlite.createPostmaster()` */
  constructor(pg: PGlite) {
    this.#pg = pg
  }

  /** The directory the database files are stored in */
  get dataDir(): string | undefined {
    return this.#pg.dataDir
  }

  /** The debug level the postmaster was created with */
  get debug(): DebugLevel {
    return this.#pg.debug
  }

  /** True until the postmaster starts closing */
  get ready(): boolean {
    return this.#pg.ready
  }

  /** True once the postmaster is closed */
  get closed(): boolean {
    return this.#pg.closed
  }

  /**
   * Open a new session: a Postgres backend process of its own, sharing the
   * database with the other sessions.
   * @param options Session options; each defaults to the postmaster's
   * @returns A PGlite instance for the session. Closing it ends the session.
   */
  async createSession(options: PGliteSessionOptions = {}): Promise<PGlite> {
    return this.#pg._createSession(options)
  }

  /**
   * Dump the data directory to a tarball.
   * Taken from a running server: loading it requires crash recovery.
   */
  async dumpDataDir(
    compression?: DumpTarCompressionOptions,
  ): Promise<File | Blob> {
    return this.#pg.dumpDataDir(compression)
  }

  /** Write pending changes to the persistent filesystem, if there is one */
  async syncToFs(): Promise<void> {
    return this.#pg.syncToFs()
  }

  /**
   * Shut down: close the sessions still open, stop the background
   * processes and close the filesystem.
   */
  async close(): Promise<void> {
    return this.#pg.close()
  }

  async [Symbol.asyncDispose]() {
    await this.close()
  }
}
