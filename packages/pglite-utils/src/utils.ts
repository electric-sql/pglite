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

// This is a global cache of the Wasm modules to avoid having to re-download or
// compile them on subsequent calls.
const cachedWasmModules = new Map<string, WebAssembly.Module>()

// The compiled module of `moduleSource` (see instantiateWasm), for a caller
// that needs to look at the module before it can give it its imports.
async function compileWasm(
  moduleSource: WebAssembly.Module | (() => URL),
): Promise<WebAssembly.Module> {
  if (typeof moduleSource !== 'function') {
    return moduleSource
  }
  const moduleUrl = moduleSource()
  const key = moduleUrl.toString()
  if (!cachedWasmModules.has(key)) {
    let module: WebAssembly.Module
    if (IN_NODE) {
      const fs = await import('fs/promises')
      module = await WebAssembly.compile(await fs.readFile(moduleUrl))
    } else {
      if (!artifactDownloadPromises.has(key)) {
        startArtifactDownload(moduleUrl)
      }
      const response = await artifactDownloadPromises.get(key)
      module = await WebAssembly.compileStreaming(response!.clone())
    }
    cachedWasmModules.set(key, module)
  }
  return cachedWasmModules.get(key)!
}

// `moduleSource` is either a precompiled module or a function returning its URL.
// Callers that pass a precompiled module may run where `import.meta.url` is not
// a valid base URL (for example an IIFE or CJS bundle), so the URL must not be
// built eagerly.
// `imports` can be a function that makes the imports for the compiled module.
export async function instantiateWasm(
  imports:
    | WebAssembly.Imports
    | ((module: WebAssembly.Module) => WebAssembly.Imports),
  moduleSource: WebAssembly.Module | (() => URL),
): Promise<{
  instance: WebAssembly.Instance
  module: WebAssembly.Module
}> {
  if (typeof imports === 'function') {
    const module = await compileWasm(moduleSource)
    return {
      instance: await WebAssembly.instantiate(module, imports(module)),
      module,
    }
  }

  if (typeof moduleSource !== 'function') {
    return {
      instance: await WebAssembly.instantiate(moduleSource, imports),
      module: moduleSource,
    }
  }

  const moduleUrl = moduleSource()
  if (cachedWasmModules.has(moduleUrl.toString())) {
    const mod = cachedWasmModules.get(moduleUrl.toString())!
    return {
      instance: await WebAssembly.instantiate(mod, imports),
      module: mod,
    }
  }
  if (IN_NODE) {
    const fs = await import('fs/promises')
    const buffer = await fs.readFile(moduleUrl)
    const { module: newModule, instance } = await WebAssembly.instantiate(
      buffer,
      imports,
    )
    cachedWasmModules.set(moduleUrl.toString(), newModule)
    return {
      instance,
      module: newModule,
    }
  } else {
    if (!artifactDownloadPromises.has(moduleUrl.toString())) {
      startArtifactDownload(moduleUrl)
      // wasmDownloadPromises.set(moduleUrl, fetch(moduleUrl))
    }
    const response = await artifactDownloadPromises.get(moduleUrl.toString())
    const { module: newModule, instance } =
      await WebAssembly.instantiateStreaming(response!.clone(), imports)
    cachedWasmModules.set(moduleUrl.toString(), newModule)
    return {
      instance,
      module: newModule,
    }
  }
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
