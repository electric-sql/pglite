import type { PostgresMod } from '../postgresMod.js'

export type DumpTarCompressionOptions = 'none' | 'gzip' | 'auto'

export async function dumpTar(
  mod: PostgresMod,
  pgDataDir: string,
  dbname: string = 'pgdata',
  compression: DumpTarCompressionOptions = 'auto',
): Promise<File | Blob> {
  const tarball = createTarball(mod, pgDataDir)
  const [compressed, zipped] = await maybeZip(tarball, compression)
  const filename = dbname + (zipped ? '.tar.gz' : '.tar')
  const type = zipped ? 'application/x-gzip' : 'application/x-tar'
  if (typeof File !== 'undefined') {
    return new File([compressed], filename, {
      type,
    })
  } else {
    return new Blob([compressed], {
      type,
    })
  }
}

export async function loadTar(
  mod: PostgresMod,
  file: File | Blob,
  pgDataDir: string,
): Promise<void> {
  let tarball = new Uint8Array(await file.arrayBuffer())
  // Go by the content rather than by the mime type or the file name, those
  // are often missing or wrong.
  if (isGzipped(tarball)) {
    tarball = await unzip(tarball)
  }
  extractTarball(mod, tarball, pgDataDir)
}

function isGzipped(data: Uint8Array) {
  return data.length > 2 && data[0] === 0x1f && data[1] === 0x8b
}

// The tarball itself is handled by libtar inside the WASM module (see
// pgl_tar_create and pgl_tar_extract in pglitec.c). It never exists as a file,
// the module streams it to or from a callback, a chunk at a time.
function callTar(
  mod: PostgresMod,
  fn: (callback: number, path: number) => number,
  callback: (data: number, length: number) => number,
  path: string,
  action: string,
) {
  const callbackPtr = mod.addFunction(callback, 'ipi')
  const sp = mod.stackSave()
  let errno: number
  try {
    errno = fn(callbackPtr, mod.stringToUTF8OnStack(path))
  } finally {
    mod.stackRestore(sp)
    mod.removeFunction(callbackPtr)
  }
  if (errno !== 0) {
    throw new Error(
      `Failed to ${action}: ${mod.UTF8ToString(mod._strerror(errno))} (errno ${errno})`,
    )
  }
}

/**
 * Create an uncompressed tarball of everything inside a directory.
 * The members are named relative to the directory, with a leading slash.
 */
export function createTarball(mod: PostgresMod, directoryPath: string) {
  const chunks: Uint8Array[] = []
  let size = 0
  callTar(
    mod,
    (callback, path) => mod._pgl_tar_create(path, callback),
    (data, length) => {
      // HEAPU8 is replaced when the memory grows, don't hold on to it
      chunks.push(mod.HEAPU8.slice(data, data + length))
      size += length
      return length
    },
    directoryPath,
    `create a tarball of ${directoryPath}`,
  )
  const tarball = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    tarball.set(chunk, offset)
    offset += chunk.length
  }
  return tarball
}

/**
 * Unpack an uncompressed tarball into a directory, which is created if it
 * does not exist.
 */
export function extractTarball(
  mod: PostgresMod,
  tarball: Uint8Array,
  directoryPath: string,
) {
  mod.FS.mkdirTree(directoryPath)
  let offset = 0
  callTar(
    mod,
    (callback, path) => mod._pgl_tar_extract(callback, path),
    (data, length) => {
      const chunk = tarball.subarray(offset, offset + length)
      mod.HEAPU8.set(chunk, data)
      offset += chunk.length
      return chunk.length
    },
    directoryPath,
    `unpack the tarball into ${directoryPath}`,
  )
}

export async function maybeZip(
  file: Uint8Array,
  compression: DumpTarCompressionOptions = 'auto',
): Promise<[Uint8Array, boolean]> {
  if (compression === 'none') {
    return [file, false]
  } else if (typeof CompressionStream !== 'undefined') {
    return [await zipBrowser(file), true]
  } else if (
    typeof process !== 'undefined' &&
    process.versions &&
    process.versions.node
  ) {
    return [await zipNode(file), true]
  } else if (compression === 'auto') {
    return [file, false]
  } else {
    throw new Error('Compression not supported in this environment')
  }
}

export async function zipBrowser(file: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip')
  const writer = cs.writable.getWriter()
  const reader = cs.readable.getReader()

  writer.write(file)
  writer.close()

  const chunks: Uint8Array[] = []

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }

  const compressed = new Uint8Array(
    chunks.reduce((acc, chunk) => acc + chunk.length, 0),
  )
  let offset = 0
  chunks.forEach((chunk) => {
    compressed.set(chunk, offset)
    offset += chunk.length
  })

  return compressed
}

export async function zipNode(file: Uint8Array): Promise<Uint8Array> {
  const { promisify } = await import('util')
  const { gzip } = await import('zlib')
  const gzipPromise = promisify(gzip)
  return await gzipPromise(file)
}

export async function unzip(file: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    return await unzipBrowser(file)
  } else if (
    typeof process !== 'undefined' &&
    process.versions &&
    process.versions.node
  ) {
    return await unzipNode(file)
  } else {
    throw new Error('Unsupported environment for decompression')
  }
}

export async function unzipBrowser(file: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip')
  const writer = ds.writable.getWriter()
  const reader = ds.readable.getReader()

  writer.write(file)
  writer.close()

  const chunks: Uint8Array[] = []

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }

  const decompressed = new Uint8Array(
    chunks.reduce((acc, chunk) => acc + chunk.length, 0),
  )
  let offset = 0
  chunks.forEach((chunk) => {
    decompressed.set(chunk, offset)
    offset += chunk.length
  })

  return decompressed
}

export async function unzipNode(file: Uint8Array): Promise<Uint8Array> {
  const { promisify } = await import('util')
  const { gunzip } = await import('zlib')
  const gunzipPromise = promisify(gunzip)
  return await gunzipPromise(file)
}
