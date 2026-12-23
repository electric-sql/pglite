import { pglUtils } from '@electric-sql/pglite-utils'
import { checkWebSocketUrl, parseConnectionString } from './connection'
import PsqlModFactory, { type PsqlMod } from './psqlModFactory'

const PSQL_PATH = '/pglite/bin/psql'
// what psql is linked with (-sINITIAL_MEMORY)
const PSQL_INITIAL_MEMORY = 18 * 1024 * 1024

// psql prints its prompt to stdout, like any other output. We wrap it in these
// control characters in order to tell them apart.
const PROMPT_START = '\x01'
const PROMPT_END = '\x02'
// eslint-disable-next-line no-control-regex
const PROMPT_REGEX = /\x01([^\x02]*)\x02/g

export interface OutputChunk {
  stream: 'stdout' | 'stderr'
  text: string
}

export interface PsqlResult {
  output: OutputChunk[]
  /** The prompt psql is now showing, ex. `mydb=> `. Empty if psql exited. */
  prompt: string
  /** Set if psql exited */
  exitCode?: number
}

export interface PsqlOptions {
  /** postgresql://user:password@host/database */
  connectionString: string
  /**
   * WebSocket endpoint that forwards the raw bytes to Postgres. This is what
   * psql connects to, whatever the host in the connection string is.
   */
  webSocketUrl: string
  /** Extra psql command line arguments */
  args?: string[]
}

/**
 * An interactive psql process, connected to a remote Postgres over a WebSocket.
 */
export class Psql {
  #input: number[] = []
  #inputEnded = false
  #wakeStdin?: () => void

  #stream: OutputChunk['stream'] = 'stdout'
  #bytes: number[] = []
  #output: OutputChunk[] = []

  #exitCode?: number
  #settle?: { resolve: (r: PsqlResult) => void; reject: (e: Error) => void }

  private constructor() {}

  /**
   * Starts psql and resolves when it is connected and shows its first prompt.
   */
  static async connect(
    options: PsqlOptions,
  ): Promise<{ psql: Psql; greeting: PsqlResult }> {
    const psql = new Psql()
    const greeting = await psql.#start(options)
    if (greeting.exitCode !== undefined) {
      const message = greeting.output.map(({ text }) => text).join('')
      throw new Error(
        message.trim() || `psql exited with code ${greeting.exitCode}`,
      )
    }
    return { psql, greeting }
  }

  get exited(): boolean {
    return this.#exitCode !== undefined
  }

  /**
   * Sends a line (or several) to psql, as if typed by the user. Resolves when
   * psql has processed all of it and waits for more input, or when it exits.
   */
  async run(input: string): Promise<PsqlResult> {
    if (this.exited) {
      throw new Error('psql has exited')
    }
    if (!this.#wakeStdin) {
      throw new Error('psql is busy')
    }
    const result = this.#nextResult()
    for (const byte of new TextEncoder().encode(input + '\n')) {
      this.#input.push(byte)
    }
    this.#wake()
    return result
  }

  /** Sends EOF, which makes psql exit once it waits for input. */
  close() {
    this.#inputEnded = true
    this.#wake()
  }

  async #start({
    connectionString,
    webSocketUrl,
    args = [],
  }: PsqlOptions): Promise<PsqlResult> {
    const { host, port, user, password, database } =
      parseConnectionString(connectionString)

    const mod: PsqlMod = await PsqlModFactory({
      thisProgram: PSQL_PATH,
      // a plain memory: left to itself, a -pthread build makes a shared one,
      // and psql shares its memory with nobody
      wasmMemory: new WebAssembly.Memory({
        initial: PSQL_INITIAL_MEMORY / (64 * 1024),
        maximum: 32768,
      }),
      websocket: { url: checkWebSocketUrl(webSocketUrl), subprotocol: null },
      preRun: [
        (mod) => {
          Object.assign(mod.ENV, {
            PGHOST: host,
            PGPORT: port,
            PGUSER: user,
            PGPASSWORD: password,
            PGDATABASE: database,
            // encryption has to be provided by the WebSocket (wss://)
            PGSSLMODE: 'disable',
            PGCONNECT_TIMEOUT: '15',
            PGCLIENTENCODING: 'UTF8',
            PGAPPNAME: 'psql-websockets',
          })
          // psql looks for its own executable on startup
          mod.FS.mkdirTree('/pglite/bin')
          mod.FS.writeFile(PSQL_PATH, '')
          mod.FS.chmod(PSQL_PATH, 0o755)
        },
      ],
      stdin: () => this.#input.shift() ?? (this.#inputEnded ? null : undefined),
      stdout: (byte) => this.#write('stdout', byte),
      stderr: (byte) => this.#write('stderr', byte),
      onExit: (status) => {
        this.#exitCode = status
        this.#finish()
      },
      onAbort: (reason) => {
        this.#exitCode = -1
        this.#settle?.reject(new Error(`psql aborted: ${reason}`))
        this.#settle = undefined
      },
      instantiateWasm: (imports, receiveInstance) => {
        // Reading from stdin blocks in psql. Suspend it until there is input.
        const wasi = imports.wasi_snapshot_preview1
        const fdRead = wasi.fd_read
        const wasiImports = {
          ...wasi,
          fd_read: (fd: number, ...rest: number[]) =>
            fd === 0
              ? mod.Asyncify.handleAsync(async () => {
                  await this.#waitForInput()
                  return fdRead(fd, ...rest)
                })
              : fdRead(fd, ...rest),
        }
        instantiate({ ...imports, wasi_snapshot_preview1: wasiImports }).then(
          ({ instance, module }) => receiveInstance(instance, module),
          (e) => this.#settle?.reject(e as Error),
        )
        return {}
      },
    })

    // By default, sockets are emulated through callbacks, like PGlite needs it.
    // Use emscripten's sockets instead, which connect through a WebSocket.
    mod._pgl_set_use_native_sockets(1)

    // Make psql believe it runs in a terminal, otherwise it isn't interactive
    for (const fd of [0, 1]) {
      mod.FS.streams[fd].tty = { ops: { ioctl_tiocgwinsz: () => [24, 80] } }
    }

    const result = this.#nextResult()
    mod.callMain([
      '--no-psqlrc',
      '--no-password',
      '--pset=pager=off',
      `--set=PROMPT1=${PROMPT_START}%/%R%x%# ${PROMPT_END}`,
      `--set=PROMPT2=${PROMPT_START}%/%R%x%# ${PROMPT_END}`,
      `--set=PROMPT3=${PROMPT_START}>> ${PROMPT_END}`,
      ...args,
    ])
    return result
  }

  #nextResult(): Promise<PsqlResult> {
    return new Promise((resolve, reject) => {
      this.#settle = { resolve, reject }
    })
  }

  async #waitForInput() {
    if (this.#input.length > 0 || this.#inputEnded) return
    const input = new Promise<void>((resolve) => {
      this.#wakeStdin = resolve
    })
    // psql consumed everything it was given, so the last command is done
    this.#finish()
    await input
  }

  #wake() {
    const wake = this.#wakeStdin
    this.#wakeStdin = undefined
    wake?.()
  }

  #write(stream: OutputChunk['stream'], byte: number | null) {
    if (byte === null) return
    if (stream !== this.#stream) {
      this.#flush()
      this.#stream = stream
    }
    this.#bytes.push(byte)
  }

  #flush() {
    if (this.#bytes.length === 0) return
    // emscripten may hand us signed bytes, Uint8Array takes care of that
    const text = new TextDecoder().decode(new Uint8Array(this.#bytes))
    this.#bytes = []
    this.#output.push({ stream: this.#stream, text })
  }

  #finish() {
    this.#flush()
    let prompt = ''
    const output = this.#output
      .map(({ stream, text }) => ({
        stream,
        text:
          stream === 'stdout'
            ? text.replace(PROMPT_REGEX, (_, p: string) => {
                prompt = p
                return ''
              })
            : text,
      }))
      .filter(({ text }) => text !== '')
    this.#output = []
    const settle = this.#settle
    this.#settle = undefined
    settle?.resolve({
      output,
      prompt: this.exited ? '' : prompt,
      exitCode: this.#exitCode,
    })
  }
}

async function instantiate(
  imports: WebAssembly.Imports,
): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  const response = await fetch(new URL('../release/psql.wasm', import.meta.url))
  if (!response.ok) {
    throw new Error(`Could not load psql.wasm: HTTP ${response.status}`)
  }
  // psql is linked to import a shared memory, and runs in a plain one
  const bytes = new Uint8Array(await response.arrayBuffer())
  return WebAssembly.instantiate(
    pglUtils.setSharedMemoryImport(bytes, false) as BufferSource,
    imports,
  )
}
