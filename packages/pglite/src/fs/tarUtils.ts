import { pglUtils } from '@electric-sql/pglite-utils'

export type DumpTarCompressionOptions = 'none' | 'gzip' | 'auto'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const ZERO_512 = new Uint8Array(512)

function align512(size: number): number {
  const rem = size % 512
  return rem === 0 ? size : size + (512 - rem)
}

function writeOctal(
  buf: Uint8Array,
  offset: number,
  width: number,
  val: number,
): void {
  const v = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0
  const str = v.toString(8)
  const digits = width - 1
  if (str.length > digits) {
    throw new RangeError(
      `Tar octal field overflow: ${v} (${str.length} > ${digits} digits)`,
    )
  }
  const pad = digits - str.length
  for (let i = 0; i < pad; i++) buf[offset + i] = 48 // '0'
  for (let i = 0; i < str.length; i++) {
    buf[offset + pad + i] = str.charCodeAt(i)
  }
  buf[offset + digits] = 0
}

function isPureAscii(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) >= 128) return false
  }
  return true
}

function writeString(
  buf: Uint8Array,
  offset: number,
  maxLen: number,
  str: string,
): void {
  // Fast path for pure ASCII filenames (100% of PGDATA paths)
  const len = Math.min(str.length, maxLen)
  let ascii = true
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(i)
    if (c >= 128) {
      ascii = false
      break
    }
    buf[offset + i] = c
  }
  if (!ascii) {
    const bytes = textEncoder.encode(str)
    const blen = Math.min(bytes.length, maxLen)
    buf.set(bytes.subarray(0, blen), offset)
  }
}

function splitTarName(name: string): { namePart: string; prefixPart: string } {
  if (name.length <= 100 && isPureAscii(name)) {
    return { namePart: name, prefixPart: '' }
  }
  const nameBytes = textEncoder.encode(name)
  if (nameBytes.length <= 100) {
    return { namePart: name, prefixPart: '' }
  }
  // Find the rightmost '/' whose UTF-8 prefix is <= 155 bytes and suffix <= 100 bytes
  let splitIdx = -1
  for (let i = Math.min(nameBytes.length - 1, 155); i > 0; i--) {
    if (nameBytes[i] === 47) {
      if (nameBytes.length - i - 1 <= 100) {
        splitIdx = i
      }
      break
    }
  }
  if (splitIdx > 0) {
    return {
      prefixPart: textDecoder.decode(nameBytes.subarray(0, splitIdx)),
      namePart: textDecoder.decode(nameBytes.subarray(splitIdx + 1)),
    }
  }
  throw new Error(
    `Tar entry name cannot fit in ustar header (${nameBytes.length} bytes): ${name}`,
  )
}

function writeTarHeader(
  out: Uint8Array,
  offset: number,
  name: string,
  mode: number,
  size: number,
  mtimeSec: number,
  typeFlag: number,
  linkName?: string,
): void {
  const { namePart, prefixPart } = splitTarName(name)
  if (linkName) {
    const linkLen = isPureAscii(linkName)
      ? linkName.length
      : textEncoder.encode(linkName).length
    if (linkLen > 100) {
      throw new Error(
        `Tar symlink target too long (${linkLen} > 100 bytes): ${linkName}`,
      )
    }
  }
  writeString(out, offset, 100, namePart)
  writeOctal(out, offset + 100, 8, mode & 0o7777)
  writeOctal(out, offset + 108, 8, 0)
  writeOctal(out, offset + 116, 8, 0)
  writeOctal(out, offset + 124, 12, size)
  writeOctal(out, offset + 136, 12, Math.floor(mtimeSec))
  out.fill(32, offset + 148, offset + 156)
  out[offset + 156] = typeFlag
  if (linkName) writeString(out, offset + 157, 100, linkName)
  writeString(out, offset + 257, 8, 'ustar\x0000')
  if (prefixPart) writeString(out, offset + 345, 155, prefixPart)
  let sum = 0
  for (let i = 0; i < 512; i++) sum += out[offset + i]
  writeOctal(out, offset + 148, 7, sum)
  out[offset + 155] = 32
}

function readOctal(buf: Uint8Array, offset: number, width: number): number {
  let val = 0
  for (let i = offset, end = offset + width; i < end; i++) {
    const c = buf[i]
    if (c === 0 || c === 32) {
      if (val > 0) break
    } else if (c >= 48 && c <= 55) val = val * 8 + (c - 48)
  }
  return val
}

function readCString(buf: Uint8Array, offset: number, maxLen: number): string {
  let end = offset,
    ascii = true
  for (const limit = offset + maxLen; end < limit; end++) {
    const b = buf[end]
    if (b === 0) break
    if (b >= 128) ascii = false
  }
  if (end === offset) return ''
  if (!ascii) return textDecoder.decode(buf.subarray(offset, end))
  let s = ''
  for (let i = offset; i < end; i++) s += String.fromCharCode(buf[i])
  return s
}

interface TarEntry {
  name: string
  mode: number
  mtimeSec: number
  isDir: boolean
  link?: string
  data: Uint8Array | null
  size: number
}

function collectTarEntries(
  FS: pglUtils.FS,
  directoryPath: string,
): { entries: TarEntry[]; totalBytes: number } {
  const fsAny = FS as any
  const normDir = directoryPath.replace(/\/+$/, '')
  const entries: TarEntry[] = []
  let totalBytes = 1024
  const push = (
    name: string,
    mode: number,
    mtimeSec: number,
    isDir: boolean,
    data: Uint8Array | null,
    size: number,
    link?: string,
  ) => {
    entries.push({ name, mode, mtimeSec, isDir, link, data, size })
    totalBytes += 512 + (isDir || link ? 0 : align512(size))
  }
  const rootNode = fsAny.lookupPath(normDir).node
  if (rootNode?.contents && typeof rootNode.contents === 'object') {
    const nowMs = Date.now()
    const walkMem = (dirNode: any, relPrefix: string) => {
      for (const name of Object.keys(dirNode.contents)) {
        if (name === '.' || name === '..') continue
        const child = dirNode.contents[name]
        const rel = relPrefix + '/' + name
        const mtimeSec =
          (typeof child.mtime === 'number'
            ? child.mtime
            : child.mtime instanceof Date
              ? child.mtime.getTime()
              : nowMs) / 1000
        if (FS.isDir(child.mode)) {
          push(rel, child.mode, mtimeSec, true, null, 0)
          walkMem(child, rel)
        } else if (FS.isLink(child.mode) && child.link) {
          push(rel, child.mode, mtimeSec, false, null, 0, child.link)
        } else if (FS.isFile(child.mode)) {
          const raw = child.contents
          const size = child.usedBytes ?? (raw ? raw.length : 0)
          const data =
            raw && size > 0
              ? raw instanceof Uint8Array
                ? raw.length === size
                  ? raw
                  : raw.subarray(0, size)
                : new Uint8Array(raw.slice(0, size))
              : null
          push(rel, child.mode, mtimeSec, false, data, size)
        }
      }
    }
    walkMem(rootNode, '')
  } else {
    const walkFs = (currentPath: string) => {
      for (const entry of FS.readdir(currentPath)) {
        if (entry === '.' || entry === '..') continue
        const fullPath = currentPath + '/' + entry
        const stats = FS.stat(fullPath)
        const rel = fullPath.substring(normDir.length)
        const mtimeSec =
          (stats.mtime instanceof Date
            ? stats.mtime.getTime()
            : Number(stats.mtime)) / 1000
        if (FS.isDir(stats.mode)) {
          push(rel, stats.mode, mtimeSec, true, null, 0)
          walkFs(fullPath)
        } else if (FS.isFile(stats.mode)) {
          const data = FS.readFile(fullPath, {
            encoding: 'binary',
          }) as Uint8Array
          push(rel, stats.mode, mtimeSec, false, data, data.length)
        }
      }
    }
    walkFs(normDir)
  }
  return { entries, totalBytes }
}

function createTarParts(FS: pglUtils.FS, directoryPath: string): Uint8Array[] {
  const { entries } = collectTarEntries(FS, directoryPath)
  const SMALL = 65536
  let smallBytes = 1024
  for (const e of entries) {
    smallBytes +=
      512 + (e.data && e.size > 0 && e.size < SMALL ? align512(e.size) : 0)
  }
  const slab = new Uint8Array(smallBytes)
  let slabPos = 0,
    slabStart = 0
  const parts: Uint8Array[] = []
  for (const e of entries) {
    writeTarHeader(
      slab,
      slabPos,
      e.name,
      e.mode,
      e.size,
      e.mtimeSec,
      e.isDir ? 53 : e.link ? 50 : 48,
      e.link,
    )
    slabPos += 512
    if (e.data && e.size > 0) {
      if (e.size < SMALL) {
        slab.set(e.data, slabPos)
        slabPos += align512(e.size)
      } else {
        parts.push(slab.subarray(slabStart, slabPos), e.data)
        slabStart = slabPos
        const rem = e.size % 512
        if (rem !== 0) parts.push(ZERO_512.subarray(0, 512 - rem))
      }
    }
  }
  parts.push(slab.subarray(slabStart, slabPos + 1024))
  return parts
}

function makeTarBlob(
  parts: Uint8Array[],
  filename: string,
  type: string,
): File | Blob {
  return typeof File !== 'undefined'
    ? new File(parts, filename, { type })
    : new Blob(parts, { type })
}

export async function dumpTar(
  FS: pglUtils.FS,
  pgDataDir: string,
  dbname: string = 'pgdata',
  compression: DumpTarCompressionOptions = 'auto',
): Promise<File | Blob> {
  if (compression === 'none') {
    return makeTarBlob(
      createTarParts(FS, pgDataDir),
      dbname + '.tar',
      'application/x-tar',
    )
  }
  const [compressed, zipped] = await maybeZip(
    createTarball(FS, pgDataDir),
    compression,
  )
  return makeTarBlob(
    [compressed],
    dbname + (zipped ? '.tar.gz' : '.tar'),
    zipped ? 'application/x-gzip' : 'application/x-tar',
  )
}

const compressedMimeTypes = [
  'application/x-gtar',
  'application/x-tar+gzip',
  'application/x-gzip',
  'application/gzip',
]

function isGzipBytes(buf: Uint8Array): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
}

/**
 * Read and (if gzipped) decompress a tar File/Blob into raw tar bytes.
 * Safe to start at t=0 in parallel with WASM instantiation.
 */
export async function prepareTarBytes(file: File | Blob): Promise<Uint8Array> {
  let tarball = new Uint8Array(await file.arrayBuffer())
  const filename =
    typeof File !== 'undefined' && file instanceof File ? file.name : undefined
  const compressed =
    isGzipBytes(tarball) ||
    compressedMimeTypes.includes(file.type) ||
    filename?.endsWith('.tgz') ||
    filename?.endsWith('.tar.gz')
  if (compressed) {
    tarball = await unzip(tarball)
  }
  return tarball
}

function verifyTarChecksum(tarball: Uint8Array, pos: number): void {
  const storedSum = readOctal(tarball, pos + 148, 8)
  let unsignedSum = 256
  let signedSum = 256
  for (let i = 0; i < 148; i++) {
    const b = tarball[pos + i]
    unsignedSum += b
    signedSum += b < 128 ? b : b - 256
  }
  for (let i = 156; i < 512; i++) {
    const b = tarball[pos + i]
    unsignedSum += b
    signedSum += b < 128 ? b : b - 256
  }
  if (storedSum !== unsignedSum && storedSum !== signedSum) {
    throw new Error(`Invalid tar header checksum at offset ${pos}`)
  }
}

export interface UntarEntry {
  name: string
  mode: number
  size: number
  mtimeSec: number
  typeFlag: number
  data: Uint8Array
}

/**
 * Parse a raw (uncompressed) tar Uint8Array into entries whose `data` fields
 * are zero-copy subarray views into `tarball`.
 */
export function untarBytes(tarball: Uint8Array): UntarEntry[] {
  const entries: UntarEntry[] = []
  const len = tarball.length
  for (let pos = 0; pos + 512 <= len; ) {
    if (tarball[pos] === 0) {
      let allZero = true
      for (let i = 1; i < 512; i++)
        if (tarball[pos + i] !== 0) {
          allZero = false
          break
        }
      if (allZero) break
    }
    verifyTarChecksum(tarball, pos)
    const namePart = readCString(tarball, pos, 100)
    const name =
      tarball[pos + 345] !== 0
        ? `${readCString(tarball, pos + 345, 155)}/${namePart}`
        : namePart
    const mode = readOctal(tarball, pos + 100, 8)
    const size = readOctal(tarball, pos + 124, 12)
    const mtimeSec = readOctal(tarball, pos + 136, 12)
    const typeFlag = tarball[pos + 156]
    const dataStart = pos + 512
    const dataEnd = dataStart + size
    if (dataEnd > len) {
      throw new Error(
        `Truncated tar archive: entry "${name}" requires ${dataEnd} bytes, got ${len}`,
      )
    }
    pos = dataStart + align512(size)
    entries.push({
      name,
      mode,
      size,
      mtimeSec,
      typeFlag,
      data: tarball.subarray(dataStart, dataEnd),
    })
  }
  return entries
}

/**
 * Hydrate an already-decompressed tar Uint8Array directly into Emscripten MEMFS.
 * Note: on MEMFS, non-empty file nodes alias subarrays of `tarball` in-place
 * (zero-copy), so callers must not reuse the same `tarball` across multiple
 * mutable instances.
 */
export function loadTarBytes(
  FS: pglUtils.FS,
  tarball: Uint8Array,
  pgDataDir: string,
): void {
  const fsAny = FS as any
  const dirNodes = new Map<string, any>()
  const normRoot = pgDataDir.replace(/\/+$/, '')
  fsAny.mkdirTree(normRoot)
  const rootNode = fsAny.lookupPath(normRoot).node
  const isMemNode =
    rootNode?.contents !== null && typeof rootNode?.contents === 'object'
  dirNodes.set(normRoot, rootNode)
  let lastParentPath = normRoot,
    lastParentNode = rootNode

  const getDirNode = (dirPath: string): any => {
    if (dirPath === lastParentPath) return lastParentNode
    let node = dirNodes.get(dirPath)
    if (!node) {
      fsAny.mkdirTree(dirPath)
      dirNodes.set(dirPath, (node = fsAny.lookupPath(dirPath).node))
    }
    return (lastParentPath = dirPath), (lastParentNode = node)
  }
  const applyMeta = (fullPath: string, mode: number, mtimeMs: number) => {
    if (mode) {
      try {
        fsAny.chmod(fullPath, mode & 0o7777)
      } catch {
        // ignore chmod failures on virtual FS
      }
    }
    try {
      fsAny.utime(fullPath, mtimeMs, mtimeMs)
    } catch {
      // ignore utime failures on virtual FS
    }
  }

  const len = tarball.length,
    nowMs = Date.now()
  for (let pos = 0; pos + 512 <= len; ) {
    if (tarball[pos] === 0) {
      let allZero = true
      for (let i = 1; i < 512; i++)
        if (tarball[pos + i] !== 0) {
          allZero = false
          break
        }
      if (allZero) break
    }
    verifyTarChecksum(tarball, pos)
    const namePart = readCString(tarball, pos, 100)
    const rawName =
      tarball[pos + 345] !== 0
        ? `${readCString(tarball, pos + 345, 155)}/${namePart}`
        : namePart
    const mode = readOctal(tarball, pos + 100, 8)
    const size = readOctal(tarball, pos + 124, 12)
    const mtimeSec = readOctal(tarball, pos + 136, 12)
    const typeFlag = tarball[pos + 156]
    const dataStart = pos + 512
    const dataEnd = dataStart + size
    if (dataEnd > len) {
      throw new Error(
        `Truncated tar archive: entry "${rawName}" requires ${dataEnd} bytes, got ${len}`,
      )
    }
    pos = dataStart + align512(size)

    let s = 0,
      e = rawName.length
    while (s < e && rawName.charCodeAt(s) === 47) s++
    while (e > s && rawName.charCodeAt(e - 1) === 47) e--
    while (
      s + 1 < e &&
      rawName.charCodeAt(s) === 46 &&
      rawName.charCodeAt(s + 1) === 47
    ) {
      s += 2
      while (s < e && rawName.charCodeAt(s) === 47) s++
    }
    if (s === e) continue
    const cleanRel =
      s === 0 && e === rawName.length ? rawName : rawName.slice(s, e)
    if (cleanRel === '.') continue
    if (
      cleanRel === '..' ||
      cleanRel.startsWith('../') ||
      cleanRel.endsWith('/..') ||
      cleanRel.includes('/../')
    ) {
      throw new Error(`Invalid tar entry path (path traversal): ${rawName}`)
    }
    const mtimeMs = mtimeSec ? mtimeSec * 1000 : nowMs

    if (typeFlag === 53) {
      const fullPath = `${normRoot}/${cleanRel}`
      if (isMemNode) {
        const node = getDirNode(fullPath)
        if (mode) node.mode = (node.mode & ~0o7777) | (mode & 0o7777)
        node.mtime = node.atime = mtimeMs
      } else {
        fsAny.mkdirTree(fullPath)
        applyMeta(fullPath, mode, mtimeMs)
      }
    } else if (typeFlag === 50) {
      const linkTarget = readCString(tarball, dataStart - 512 + 157, 100)
      if (linkTarget) {
        const slash = cleanRel.lastIndexOf('/')
        const parentPath =
          slash === -1 ? normRoot : `${normRoot}/${cleanRel.slice(0, slash)}`
        if (isMemNode) getDirNode(parentPath)
        else fsAny.mkdirTree(parentPath)
        const fullPath = `${normRoot}/${cleanRel}`
        try {
          fsAny.unlink(fullPath)
        } catch {
          // ignore if absent
        }
        try {
          fsAny.symlink(linkTarget, fullPath)
        } catch {
          // ignore if symlink unsupported on target FS
        }
      }
    } else if (typeFlag === 48 || typeFlag === 0) {
      const slash = cleanRel.lastIndexOf('/')
      const parentPath =
        slash === -1 ? normRoot : `${normRoot}/${cleanRel.slice(0, slash)}`
      const baseName = slash === -1 ? cleanRel : cleanRel.slice(slash + 1)
      const fileData = tarball.subarray(dataStart, dataEnd)
      if (isMemNode) {
        const parentNode = getDirNode(parentPath)
        if (
          parentNode.contents &&
          Object.prototype.hasOwnProperty.call(parentNode.contents, baseName)
        ) {
          fsAny.unlink(`${parentPath}/${baseName}`)
        }
        const fileMode = ((mode || 0o600) & 0o7777) | 0o100000
        if (parentNode.node_ops?.mknod) {
          const node = parentNode.node_ops.mknod(
            parentNode,
            baseName,
            fileMode,
            0,
          )
          if (fileData.length > 0) {
            node.contents = fileData
            node.usedBytes = fileData.length
          }
          node.mtime = node.atime = mtimeMs
        } else {
          fsAny.createDataFile(parentNode, baseName, fileData, true, true, true)
          const node = parentNode.contents?.[baseName]
          if (node) {
            if (mode) node.mode = fileMode
            node.mtime = node.atime = mtimeMs
          }
        }
      } else {
        fsAny.mkdirTree(parentPath)
        const fullPath = `${parentPath}/${baseName}`
        fsAny.writeFile(fullPath, fileData.slice())
        applyMeta(fullPath, mode, mtimeMs)
      }
    }
  }
}

export async function loadTar(
  FS: pglUtils.FS,
  file: File | Blob,
  pgDataDir: string,
): Promise<void> {
  const tarball = await prepareTarBytes(file)
  loadTarBytes(FS, tarball, pgDataDir)
}

export function createTarball(
  FS: pglUtils.FS,
  directoryPath: string,
): Uint8Array {
  const { entries, totalBytes } = collectTarEntries(FS, directoryPath)
  const out = new Uint8Array(totalBytes)
  let pos = 0
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    writeTarHeader(
      out,
      pos,
      e.name,
      e.mode,
      e.size,
      e.mtimeSec,
      e.isDir ? 53 : e.link ? 50 : 48,
      e.link,
    )
    pos += 512
    if (e.data && e.size > 0) {
      out.set(e.data, pos)
      pos += align512(e.size)
    }
  }
  return out
}

export async function maybeZip(
  file: Uint8Array,
  compression: DumpTarCompressionOptions = 'auto',
): Promise<[Uint8Array, boolean]> {
  if (compression === 'none') {
    return [file, false]
  } else if (pglUtils.IN_NODE) {
    return [await zipNode(file), true]
  } else if (typeof CompressionStream !== 'undefined') {
    return [await zipBrowser(file), true]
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

let cachedZlibGzip:
  | ((buf: Uint8Array, opts?: any) => Promise<Uint8Array>)
  | null = null
let cachedZlibGunzip: ((buf: Uint8Array) => Promise<Uint8Array>) | null = null

export async function zipNode(file: Uint8Array): Promise<Uint8Array> {
  if (!cachedZlibGzip) {
    const [{ promisify }, { gzip }] = await Promise.all([
      import('util'),
      import('zlib'),
    ])
    cachedZlibGzip = promisify(gzip)
  }
  return await cachedZlibGzip(file, { level: 1 })
}

export async function unzip(file: Uint8Array): Promise<Uint8Array> {
  if (pglUtils.IN_NODE) {
    return await unzipNode(file)
  } else if (typeof DecompressionStream !== 'undefined') {
    return await unzipBrowser(file)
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
  if (!cachedZlibGunzip) {
    const [{ promisify }, { gunzip }] = await Promise.all([
      import('util'),
      import('zlib'),
    ])
    cachedZlibGunzip = promisify(gunzip)
  }
  return await cachedZlibGunzip(file)
}
