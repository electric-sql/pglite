// Electron exposes a Node-like `process` in its renderer/worker/service-worker
// contexts, which must use the browser fs path. Its main and utility processes
// are real Node environments (#813).
function isElectronWebContext(): boolean {
  const type = (process as { type?: string }).type
  return type === 'renderer' || type === 'worker' || type === 'service-worker'
}

export const IN_NODE =
  typeof process === 'object' &&
  typeof process.versions === 'object' &&
  typeof process.versions.node === 'string' &&
  !isElectronWebContext()

export const WASM_PREFIX = '/pglite'

export const pgliteProc =
  globalThis && typeof globalThis.process !== 'undefined'
    ? globalThis.process
    : { exitCode: undefined }

const artifactDownloadPromises = new Map<string, Promise<Response>>()

export async function startArtifactDownload(url: URL) {
  if (IN_NODE || artifactDownloadPromises.has(url.toString())) {
    return
  }
  artifactDownloadPromises.set(url.toString(), fetch(url))
}

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]
const IMPORT_SECTION = 2
const KIND_FUNCTION = 0
const KIND_TABLE = 1
const KIND_MEMORY = 2
const KIND_GLOBAL = 3
const KIND_TAG = 4
// flags of the limits of a memory
const HAS_MAXIMUM = 1
const SHARED = 2
// what a 32-bit memory can have at most, in pages of 64 kB
const MAX_PAGES = 65536

export function isWasmModule(bytes: Uint8Array): boolean {
  return WASM_MAGIC.every((byte, i) => bytes[i] === byte)
}

/**
 * Make the memory a WebAssembly module imports a shared one, or a plain one.
 *
 * In the binary format, the import of a memory ends with its limits: flags,
 * the minimum size and, if the flags say so, the maximum size. One of the
 * flags says that the memory is shared, and a shared memory must have a
 * maximum. Only these few bytes change, and the length of the import section
 * they are in.
 *
 * @returns the module, or `bytes` itself if the import is as wanted already
 */
export function setSharedMemoryImport(
  bytes: Uint8Array,
  shared: boolean,
): Uint8Array {
  if (!isWasmModule(bytes)) throw new Error('Not a WebAssembly module')
  let at = 8
  // unsigned LEB128
  const read = () => {
    let value = 0
    let shift = 0
    let byte
    do {
      if (at >= bytes.length) throw new Error('Truncated WebAssembly module')
      byte = bytes[at++]
      value += (byte & 0x7f) * 2 ** shift
      shift += 7
    } while (byte & 0x80)
    return value
  }
  const encode = (value: number) => {
    const out: number[] = []
    do {
      const byte = value % 128
      value = Math.floor(value / 128)
      out.push(value ? byte | 0x80 : byte)
    } while (value)
    return out
  }
  const skipLimits = () => {
    const flags = read()
    read()
    if (flags & HAS_MAXIMUM) read()
  }

  while (at < bytes.length) {
    const sectionStart = at
    const id = bytes[at++]
    const size = read()
    const contentStart = at
    const sectionEnd = at + size
    if (id !== IMPORT_SECTION) {
      at = sectionEnd
      continue
    }
    const count = read()
    for (let i = 0; i < count; i++) {
      // (the names of the module and of the field)
      for (let name = 0; name < 2; name++) {
        const length = read()
        at += length
      }
      const kind = bytes[at++]
      if (kind === KIND_FUNCTION) {
        read()
      } else if (kind === KIND_TABLE) {
        at++
        skipLimits()
      } else if (kind === KIND_GLOBAL) {
        at += 2
      } else if (kind === KIND_TAG) {
        at++
        read()
      } else if (kind === KIND_MEMORY) {
        const limitsStart = at
        const flags = read()
        const minimum = read()
        const maximum = flags & HAS_MAXIMUM ? read() : undefined
        if (flags & ~(HAS_MAXIMUM | SHARED)) {
          throw new Error('Unsupported kind of memory (64-bit?)')
        }
        if (!!(flags & SHARED) === shared) return bytes
        const limits = shared
          ? [
              ...encode(HAS_MAXIMUM | SHARED),
              ...encode(minimum),
              ...encode(maximum ?? MAX_PAGES),
            ]
          : [...encode(0), ...encode(minimum)]
        const content = [
          ...bytes.subarray(contentStart, limitsStart),
          ...limits,
          ...bytes.subarray(at, sectionEnd),
        ]
        const header = [IMPORT_SECTION, ...encode(content.length)]
        const out = new Uint8Array(
          sectionStart +
            header.length +
            content.length +
            bytes.length -
            sectionEnd,
        )
        out.set(bytes.subarray(0, sectionStart))
        out.set(header, sectionStart)
        out.set(content, sectionStart + header.length)
        out.set(
          bytes.subarray(sectionEnd),
          sectionStart + header.length + content.length,
        )
        return out
      } else {
        throw new Error(`Unknown kind of import: ${kind}`)
      }
    }
    break
  }
  // imports no memory: nothing to do
  return bytes
}

// This is a global cache of the Wasm modules to avoid having to re-download or
// compile them on subsequent calls.
const cachedWasmModules = new Map<string, WebAssembly.Module>()

/**
 * PGlite runs in the memory it is given, a shared or a plain one. Everything
 * that depends on the kind of memory finds it out from the memory itself.
 */
export function isSharedMemory(memory: WebAssembly.Memory): boolean {
  // (a SharedArrayBuffer, a name that does not exist everywhere)
  return !(memory.buffer instanceof ArrayBuffer)
}

// `moduleSource` is either a precompiled module or a function returning its URL.
// Callers that pass a precompiled module may run where `import.meta.url` is not
// a valid base URL (for example an IIFE or CJS bundle), so the URL must not be
// built eagerly.
//
// The module is made to import the kind of memory that `imports` provide (see
// `setSharedMemoryImport`). A precompiled module cannot be changed anymore: it
// must have been compiled from bytes that import that kind of memory already.
export async function instantiateWasm(
  imports: WebAssembly.Imports,
  moduleSource: WebAssembly.Module | (() => URL),
): Promise<{
  instance: WebAssembly.Instance
  module: WebAssembly.Module
}> {
  if (typeof moduleSource !== 'function') {
    return {
      instance: await WebAssembly.instantiate(moduleSource, imports),
      module: moduleSource,
    }
  }

  const memory = imports.env?.memory
  const shared = memory instanceof WebAssembly.Memory && isSharedMemory(memory)
  const moduleUrl = moduleSource()
  // the two kinds of memory import make two different modules of one URL
  const cacheKey = `${moduleUrl}#${shared ? 'shared' : 'plain'}`
  const cached = cachedWasmModules.get(cacheKey)
  if (cached) {
    return {
      instance: await WebAssembly.instantiate(cached, imports),
      module: cached,
    }
  }

  let result: WebAssembly.WebAssemblyInstantiatedSource | undefined
  let bytes: Uint8Array
  if (IN_NODE) {
    const fs = await import('fs/promises')
    bytes = await fs.readFile(moduleUrl)
  } else {
    if (!artifactDownloadPromises.has(moduleUrl.toString())) {
      startArtifactDownload(moduleUrl)
    }
    const response = await artifactDownloadPromises.get(moduleUrl.toString())
    if (!shared) {
      // The modules are distributed importing a plain memory, the default:
      // there is nothing to change, the module compiles while it downloads.
      try {
        result = await WebAssembly.instantiateStreaming(
          response!.clone(),
          imports,
        )
      } catch (e) {
        // unless it is a module as it was linked, importing a shared memory
        if (!(e instanceof WebAssembly.LinkError)) throw e
      }
    }
    bytes = new Uint8Array(await response!.clone().arrayBuffer())
  }
  result ??= await WebAssembly.instantiate(
    setSharedMemoryImport(bytes, shared) as BufferSource,
    imports,
  )
  cachedWasmModules.set(cacheKey, result.module)
  return result
}

export async function getFsBundle(fsBundleUrl: URL): Promise<ArrayBuffer> {
  if (IN_NODE) {
    const fs = await import('fs/promises')
    const fileData = await fs.readFile(fsBundleUrl)
    return fileData.buffer
  } else {
    startArtifactDownload(fsBundleUrl)
    const response = await artifactDownloadPromises.get(fsBundleUrl.toString())
    return response!.clone().arrayBuffer()
  }
}

export const uuid = (): string => {
  // best case, `crypto.randomUUID` is available
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }

  const bytes = new Uint8Array(16)

  if (globalThis.crypto?.getRandomValues) {
    // `crypto.getRandomValues` is available even in non-secure contexts
    globalThis.crypto.getRandomValues(bytes)
  } else {
    // fallback to Math.random, if the Crypto API is completely missing
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40 // Set the 4 most significant bits to 0100
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // Set the 2 most significant bits to 10

  const hexValues: string[] = []
  bytes.forEach((byte) => {
    hexValues.push(byte.toString(16).padStart(2, '0'))
  })

  return (
    hexValues.slice(0, 4).join('') +
    '-' +
    hexValues.slice(4, 6).join('') +
    '-' +
    hexValues.slice(6, 8).join('') +
    '-' +
    hexValues.slice(8, 10).join('') +
    '-' +
    hexValues.slice(10).join('')
  )
}

/**
 * Postgresql handles quoted names as CaseSensitive and unquoted as lower case.
 * If input is quoted, returns an unquoted string (same casing)
 * If input is unquoted, returns a lower-case string
 */
export function toPostgresName(input: string): string {
  let output
  if (input.startsWith('"') && input.endsWith('"')) {
    // Postgres sensitive case
    output = input.substring(1, input.length - 1)
  } else {
    // Postgres case insensitive - all to lower
    output = input.toLowerCase()
  }
  return output
}

interface MinimalFS {
  readdir(path: string): string[]
  unlink(path: string): void
  rmdir(path: string): void
}

export function rmdirRecursive(fs: MinimalFS, path: string) {
  try {
    // If readdir succeeds it's a directory
    const entries = fs.readdir(path).filter((n: any) => n !== '.' && n !== '..')
    for (const name of entries) {
      const child = path + '/' + name
      // Recurse or unlink depending on whether child is a directory
      try {
        fs.readdir(child)
        rmdirRecursive(fs, child)
      } catch (e) {
        // readdir failed => not a directory
        fs.unlink(child)
      }
    }
    fs.rmdir(path)
  } catch (e) {
    // not a directory: try unlink
    try {
      fs.unlink(path)
    } catch (_) {
      /* ignore if already gone */
    }
  }
}

export type IDBFS = Emscripten.FileSystemType & {
  quit: () => void
  dbs: Record<string, IDBDatabase>
}

export type FS = typeof FS & {
  filesystems: {
    MEMFS: Emscripten.FileSystemType
    NODEFS: Emscripten.FileSystemType
    IDBFS: IDBFS
  }
  quit: () => void
}

export function pathExists(fs: FS, path: string) {
  try {
    fs.stat(path)
    return true
  } catch (err: any) {
    if (err.name === 'ErrnoError' && err.errno === 44) return false
    throw err // Don’t hide other filesystem errors
  }
}

export function copyDir(
  FS: FS,
  fromPath: string,
  toPath: string,
  recursive: boolean = true,
): void {
  const fromStat = FS.stat(fromPath)
  if (!FS.isDir(fromStat.mode)) {
    throw new Error(`copyDir: '${fromPath}' is not a directory`)
  }
  FS.mkdirTree(toPath, fromStat.mode)
  for (const entry of FS.readdir(fromPath)) {
    if (entry === '.' || entry === '..') continue
    const from = `${fromPath}/${entry}`
    const to = `${toPath}/${entry}`
    const stat = FS.lstat(from)
    if (FS.isDir(stat.mode)) {
      if (recursive) {
        copyDir(FS, from, to, true)
      }
    } else if (FS.isLink(stat.mode)) {
      try {
        FS.unlink(to)
      } catch {
        // nothing to replace
      }
      FS.symlink(FS.readlink(from), to)
    } else if (FS.isFile(stat.mode)) {
      // `readFile` returns a private copy, so the filesystem can adopt the
      // buffer (MEMFS does) instead of copying it a second time.
      FS.writeFile(to, FS.readFile(from), {
        mode: stat.mode,
        canOwn: true,
      } as any)
      FS.utime(to, stat.atime.getTime(), stat.mtime.getTime())
    }
  }
  // set last, as creating the entries above updates the directory's mtime
  FS.utime(toPath, fromStat.atime.getTime(), fromStat.mtime.getTime())
}
