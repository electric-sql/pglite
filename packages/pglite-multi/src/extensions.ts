/**
 * Extensions of multi-instance PGlite: the `extensions` option.
 *
 * An extension comes as an archive of files for the installation (a library
 * in lib/postgresql, control and SQL files in share/postgresql/extension),
 * the same archive single-user PGlite takes. Its files are added to the
 * installation all processes use.
 *
 * A library is a WebAssembly module that imports the memory of its process.
 * Whether that memory is a shared one is part of the type of the import, and
 * the engine refuses a module whose import does not match. A library built
 * for both kinds of PGlite is published with a plain memory import, which is
 * what single-user PGlite has. Here all processes are in one shared memory,
 * so the import is rewritten when the library is installed, see
 * `setSharedMemoryImport()`. Nothing else of the module changes.
 *
 * This only makes the module load. The code in it has to be compiled for
 * shared memory (with -pthread, as the server is): code compiled without
 * would use plain reads and writes where Postgres needs atomic ones.
 */
import type { Extensions } from '@electric-sql/pglite'

/** An archive of files to add to the installation */
export interface ExtensionBundle {
  name: string
  url: URL
}

export interface ResolvedExtensions {
  bundles: ExtensionBundle[]
  /** Libraries the extensions want in shared_preload_libraries */
  preload: string[]
}

/** What to install for the `extensions` option */
export async function resolveExtensions(
  extensions: Extensions = {},
): Promise<ResolvedExtensions> {
  const bundles: ExtensionBundle[] = []
  const preload: string[] = []
  for (const [name, extension] of Object.entries(extensions)) {
    if (extension instanceof URL) {
      bundles.push({ name, url: extension })
      continue
    }
    const unsupported = (why: string) =>
      new Error(
        `Extension "${name}" cannot be used with multi-instance PGlite: ` +
          `${why}. Only extensions that are an archive of files are supported.`,
      )
    let result
    try {
      // there is no PGlite to give it: an extension that is only files
      // does not use it
      result = await extension.setup(undefined as any, {})
    } catch (e) {
      throw unsupported(`its setup failed (${(e as Error).message})`)
    }
    if (!result.bundlePath) throw unsupported('it has no files')
    if (result.namespaceObj || result.init || result.close) {
      throw unsupported('it adds to the interface of a PGlite')
    }
    bundles.push({ name, url: result.bundlePath })
    preload.push(...(result.sharedPreloadLibraries ?? []))
  }
  return { bundles, preload }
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

/**
 * A file of an extension as it goes in the installation: a library gets a
 * shared memory import, everything else stays as it is.
 */
export function forSharedMemory(name: string, data: Uint8Array): Uint8Array {
  return name.endsWith('.so') && isWasmModule(data)
    ? setSharedMemoryImport(data, true)
    : data
}
