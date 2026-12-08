import { DatabaseError } from '@electric-sql/pg-protocol/messages'
import type { Parser, Serializer } from './types.js'
import { getRowBuilder, type RowBuilder } from './rowFactory.js'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const hasBuffer = typeof Buffer !== 'undefined'

const numScratchU8 = new Uint8Array(8)
const numScratchDV = new DataView(numScratchU8.buffer)

export const COL_TEXT = 0
export const COL_INT2_BIN = 1
export const COL_INT4_BIN = 2
export const COL_INT8_BIN = 3
export const COL_FLOAT8_BIN = 5
export const COL_BOOL_BIN = 6
export const COL_BYTEA_BIN = 7
export const COL_OID_BIN = 8
export const COL_CUSTOM = 9

let writeBuf = new Uint8Array(65536)
let writePos = 0

function ensureWriteSpace(extra: number): void {
  const need = writePos + extra
  if (need <= writeBuf.length) return
  let next = writeBuf.length * 2
  while (next < need) next *= 2
  const grown = new Uint8Array(next)
  grown.set(writeBuf.subarray(0, writePos))
  writeBuf = grown
}

function writeInt16(val: number): void {
  writeBuf[writePos++] = (val >>> 8) & 0xff
  writeBuf[writePos++] = val & 0xff
}

function writeInt32(val: number): void {
  writeBuf[writePos++] = (val >>> 24) & 0xff
  writeBuf[writePos++] = (val >>> 16) & 0xff
  writeBuf[writePos++] = (val >>> 8) & 0xff
  writeBuf[writePos++] = val & 0xff
}

function writeInt32At(offset: number, val: number): void {
  writeBuf[offset] = (val >>> 24) & 0xff
  writeBuf[offset + 1] = (val >>> 16) & 0xff
  writeBuf[offset + 2] = (val >>> 8) & 0xff
  writeBuf[offset + 3] = val & 0xff
}

function writeSync(): void {
  ensureWriteSpace(5)
  writeBuf[writePos++] = 0x53 // 'S'
  writeInt32(4)
}

function writeUtf8Body(str: string, extraAfter: number): void {
  const len = str.length
  if (len > 65536) {
    const encoded = textEncoder.encode(str)
    ensureWriteSpace(encoded.length + extraAfter)
    writeBuf.set(encoded, writePos)
    writePos += encoded.length
    return
  }
  ensureWriteSpace(len * 3 + extraAfter)
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(i)
    if (c > 127) {
      writePos += textEncoder.encodeInto(
        str,
        writeBuf.subarray(writePos),
      ).written
      return
    }
    writeBuf[writePos + i] = c
  }
  writePos += len
}

function writeCString(str: string): void {
  writeUtf8Body(str, 1)
  writeBuf[writePos++] = 0
}

function writeUtf8Prefixed(str: string): void {
  ensureWriteSpace(4)
  const lenPos = writePos
  writePos += 4
  const start = writePos
  writeUtf8Body(str, 0)
  writeInt32At(lenPos, writePos - start)
}

/** Encode Parse + Describe('S') + Sync in a single wire buffer. */
export function encodeParseDescribeSync(
  stmtName: string,
  sql: string,
): Uint8Array {
  writePos = 0
  ensureWriteSpace(5)
  writeBuf[writePos++] = 0x50 // 'P'
  const pLenPos = writePos
  writePos += 4
  writeCString(stmtName)
  writeCString(sql)
  ensureWriteSpace(2)
  writeInt16(0)
  writeInt32At(pLenPos, writePos - pLenPos)

  ensureWriteSpace(6)
  writeBuf[writePos++] = 0x44 // 'D'
  const dLenPos = writePos
  writePos += 4
  writeBuf[writePos++] = 0x53 // 'S'
  writeCString(stmtName)
  writeInt32At(dLenPos, writePos - dLenPos)

  writeSync()
  return writeBuf.subarray(0, writePos)
}

function binKindFor(kind: number, p: any): number {
  if (p === null || p === undefined) return 0
  if (kind === 2 && typeof p === 'number' && (p | 0) === p) return 2
  if (
    kind === 1 &&
    typeof p === 'number' &&
    (p | 0) === p &&
    p >= -32768 &&
    p <= 32767
  )
    return 1
  if (kind === 5 && typeof p === 'number') return 5
  if (kind === 6 && typeof p === 'boolean') return 6
  if (kind === 7 && p instanceof Uint8Array) return 7
  return 0
}

function writeBindExecute(
  stmtName: string,
  params: any[],
  paramSerializers: (Serializer | undefined)[],
  paramBinOk: Uint8Array | null,
  resultFormatCodes: Uint8Array | null,
): void {
  ensureWriteSpace(5)
  writeBuf[writePos++] = 0x42 // 'B'
  const bLenPos = writePos
  writePos += 4
  writeBuf[writePos++] = 0 // unnamed portal
  writeCString(stmtName)

  const n = params.length
  let anyBin = false
  if (n > 0 && paramBinOk) {
    for (let i = 0; i < n; i++) {
      if (binKindFor(paramBinOk[i], params[i])) {
        anyBin = true
        break
      }
    }
  }

  if (anyBin) {
    ensureWriteSpace(4 + n * 2)
    writeInt16(n)
    for (let i = 0; i < n; i++) {
      writeInt16(binKindFor(paramBinOk![i], params[i]) ? 1 : 0)
    }
  } else {
    ensureWriteSpace(4)
    writeInt16(0)
  }

  writeInt16(n)
  for (let i = 0; i < n; i++) {
    const p = params[i]
    if (p === null || p === undefined) {
      ensureWriteSpace(4)
      writeInt32(-1)
      continue
    }
    const kind = anyBin ? binKindFor(paramBinOk![i], p) : 0
    if (kind === 2) {
      ensureWriteSpace(8)
      writeInt32(4)
      writeInt32(p)
    } else if (kind === 1) {
      ensureWriteSpace(6)
      writeInt32(2)
      writeInt16(p)
    } else if (kind === 5) {
      ensureWriteSpace(12)
      writeInt32(8)
      numScratchDV.setFloat64(0, p, false)
      writeBuf.set(numScratchU8, writePos)
      writePos += 8
    } else if (kind === 6) {
      ensureWriteSpace(5)
      writeInt32(1)
      writeBuf[writePos++] = p ? 1 : 0
    } else if (kind === 7) {
      ensureWriteSpace(4 + p.length)
      writeInt32(p.length)
      writeBuf.set(p, writePos)
      writePos += p.length
    } else {
      const ser = paramSerializers[i]
      writeUtf8Prefixed(ser ? ser(p) : String(p))
    }
  }

  if (resultFormatCodes) {
    const nc = resultFormatCodes.length
    ensureWriteSpace(2 + nc * 2)
    writeInt16(nc)
    for (let i = 0; i < nc; i++) writeInt16(resultFormatCodes[i])
  } else {
    ensureWriteSpace(2)
    writeInt16(0)
  }
  writeInt32At(bLenPos, writePos - bLenPos)

  ensureWriteSpace(10)
  writeBuf[writePos++] = 0x45 // 'E'
  writeInt32(9)
  writeBuf[writePos++] = 0
  writeInt32(0)
}

export function encodeBindExecuteDirectSync(
  stmtName: string,
  params: any[],
  paramSerializers: (Serializer | undefined)[],
  paramBinOk: Uint8Array | null,
  resultFormatCodes: Uint8Array | null,
): Uint8Array {
  writePos = 0
  writeBindExecute(
    stmtName,
    params,
    paramSerializers,
    paramBinOk,
    resultFormatCodes,
  )
  writeSync()
  return writeBuf.subarray(0, writePos)
}

export function encodeCloseStmtSync(stmtName: string): Uint8Array {
  writePos = 0
  ensureWriteSpace(6)
  writeBuf[writePos++] = 0x43 // 'C'
  const lenPos = writePos
  writePos += 4
  writeBuf[writePos++] = 0x53 // 'S'
  writeCString(stmtName)
  writeInt32At(lenPos, writePos - lenPos)
  writeSync()
  return writeBuf.subarray(0, writePos)
}

export function encodeSimpleQuery(sql: string): Uint8Array {
  writePos = 0
  ensureWriteSpace(5)
  writeBuf[writePos++] = 0x51 // 'Q'
  const lenPos = writePos
  writePos += 4
  writeCString(sql)
  writeInt32At(lenPos, writePos - lenPos)
  return writeBuf.subarray(0, writePos)
}

export interface PipelineEncodeItem {
  name: string
  params: any[]
  paramSerializers: (Serializer | undefined)[]
  paramBinOk: Uint8Array | null
  resultFormatCodes: Uint8Array | null
  staticBindExecMsg: Uint8Array | null
}

/**
 * Pack N [Bind + Execute + Sync] messages into writeBuf for a single WASM roundtrip.
 */
export function encodePipelineBatchSync(
  items: PipelineEncodeItem[],
): Uint8Array {
  writePos = 0
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.params.length === 0 && it.staticBindExecMsg) {
      ensureWriteSpace(it.staticBindExecMsg.length)
      writeBuf.set(it.staticBindExecMsg, writePos)
      writePos += it.staticBindExecMsg.length
    } else {
      writeBindExecute(
        it.name,
        it.params,
        it.paramSerializers,
        it.paramBinOk,
        it.resultFormatCodes,
      )
      writeSync()
    }
  }
  return writeBuf.subarray(0, writePos)
}

// Fast string & binary decoding from a Uint8Array slice (cached Node Buffer + DataView)
let cachedArrayBuf: ArrayBufferLike | null = null
let cachedNodeBuf: Buffer | null = null
let cachedDV: DataView | null = null

function syncBufViews(buf: Uint8Array): void {
  if (buf.buffer !== cachedArrayBuf) {
    cachedArrayBuf = buf.buffer
    cachedNodeBuf = hasBuffer ? Buffer.from(buf.buffer) : null
    cachedDV = new DataView(buf.buffer)
  }
}

function decodeUtf8(buf: Uint8Array, start: number, end: number): string {
  const len = end - start
  if (len <= 0) return ''
  if (hasBuffer) {
    syncBufViews(buf)
    const base = buf.byteOffset
    return cachedNodeBuf!.toString('utf8', base + start, base + end)
  }
  if (len <= 16) {
    let s = ''
    for (let i = start; i < end; i++) {
      const b = buf[i]
      if (b > 127) return textDecoder.decode(buf.subarray(start, end))
      s += String.fromCharCode(b)
    }
    return s
  }
  return textDecoder.decode(buf.subarray(start, end))
}

function readInt16(buf: Uint8Array, off: number): number {
  return (buf[off] << 8) | buf[off + 1]
}

function readInt32(buf: Uint8Array, off: number): number {
  return (
    (buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]
  )
}

export interface FastField {
  name: string
  dataTypeID: number
}

export interface DirectResultCollector {
  fields: FastField[] | null
  colParsers: (Parser | undefined)[] | null
  colKinds: Uint8Array | null
  rowBuilder: RowBuilder | null
  rowBuf: any[] | null
  rowMode: 'object' | 'array'
  parsers: Record<number | string, Parser>
  internMap?: Map<string, string>
  onNotification?: (channel: string, payload: string) => void
  onEnd?: (c: DirectResultCollector) => void
  rows: any[]
  paramOids: number[] | null
  command: string | undefined
  rowCount: number | undefined
  affectedRows: number
  error: DatabaseError | null
  hasBytea: boolean
  hasHugePayload: boolean
  residual: Uint8Array | null
  residualLen: number
}

export function createCollector(
  parsers: Record<number | string, Parser>,
): DirectResultCollector {
  return {
    fields: null,
    colParsers: null,
    colKinds: null,
    rowBuilder: null,
    rowBuf: null,
    rowMode: 'object',
    parsers,
    rows: [],
    paramOids: null,
    command: undefined,
    rowCount: undefined,
    affectedRows: 0,
    error: null,
    hasBytea: false,
    hasHugePayload: false,
    residual: null,
    residualLen: 0,
  }
}

export function resetCollector(
  c: DirectResultCollector,
  fields: FastField[] | null,
  colParsers: (Parser | undefined)[] | null,
  rowBuilder: RowBuilder | null,
  rowBuf: any[] | null,
  rowMode: 'object' | 'array',
  parsers: Record<number | string, Parser>,
  internMap?: Map<string, string>,
  onNotification?: (channel: string, payload: string) => void,
  colKinds: Uint8Array | null = null,
  onEnd?: (c: DirectResultCollector) => void,
): void {
  c.fields = fields
  c.colParsers = colParsers
  c.colKinds = colKinds
  c.rowBuilder = rowBuilder
  c.rowBuf = rowBuf
  c.rowMode = rowMode
  c.parsers = parsers
  c.internMap = internMap
  c.onNotification = onNotification
  c.onEnd = onEnd
  c.rows = []
  c.paramOids = null
  c.command = undefined
  c.rowCount = undefined
  c.affectedRows = 0
  c.error = null
  c.hasBytea = false
  c.hasHugePayload = false
  c.residualLen = 0
}

function applyCommandComplete(
  c: DirectResultCollector,
  buf: Uint8Array,
  bodyStart: number,
  end: number,
): void {
  const b0 = buf[bodyStart]
  const b1 = buf[bodyStart + 1]
  const last = buf[end - 1]
  if (
    end - bodyStart >= 8 &&
    buf[bodyStart + 6] === 0x20 &&
    last >= 48 &&
    last <= 57 &&
    ((b0 === 0x53 && b1 === 0x45) ||
      (b0 === 0x55 && b1 === 0x50) ||
      (b0 === 0x44 && b1 === 0x45) ||
      (b0 === 0x49 && b1 === 0x4e && end - bodyStart >= 10))
  ) {
    let p = bodyStart + 7
    if (b0 === 0x49) {
      p = end - 1
      while (p > bodyStart && buf[p - 1] !== 0x20) p--
    }
    let num = 0
    for (; p < end; p++) num = num * 10 + (buf[p] - 48)
    c.command =
      b0 === 0x53
        ? 'SELECT'
        : b0 === 0x49
          ? 'INSERT'
          : b0 === 0x55
            ? 'UPDATE'
            : 'DELETE'
    c.rowCount = num
    if (b0 !== 0x53) c.affectedRows += num
    return
  }
  const tag = decodeUtf8(buf, bodyStart, end)
  const sp1 = tag.indexOf(' ')
  const cmd = sp1 < 0 ? tag : tag.slice(0, sp1)
  c.command = cmd
  if (sp1 >= 0) {
    const num = parseInt(tag.slice(tag.lastIndexOf(' ') + 1), 10)
    if (!Number.isNaN(num)) {
      c.rowCount = num
      if (
        cmd === 'INSERT' ||
        cmd === 'UPDATE' ||
        cmd === 'DELETE' ||
        cmd === 'COPY' ||
        cmd === 'MERGE'
      ) {
        c.affectedRows += num
      }
    }
  }
}

const ERR_MAP: Record<number, string> = {}
for (const pair of 'Sseverity,Ccode,Ddetail,Hhint,Pposition,pinternalPosition,qinternalQuery,Wwhere,sschema,ttable,ccolumn,ddataType,nconstraint,Ffile,Lline,Rroutine'.split(
  ',',
)) {
  ERR_MAP[pair.charCodeAt(0)] = pair.slice(1)
}

function parseError(
  buf: Uint8Array,
  start: number,
  end: number,
): DatabaseError {
  let pos = start
  const fields: Record<number, string> = {}
  while (pos < end) {
    const code = buf[pos++]
    if (code === 0) break
    let nul = pos
    while (nul < end && buf[nul] !== 0) nul++
    fields[code] = decodeUtf8(buf, pos, nul)
    pos = nul + 1
  }
  const err: any = new DatabaseError(fields[0x4d] || '', end - start, 'error')
  for (const code in ERR_MAP)
    if (fields[code]) err[ERR_MAP[code]] = fields[code]
  return err
}

export function feedWireBytes(
  c: DirectResultCollector,
  chunk: Uint8Array,
): number {
  let buf = chunk
  let totalLen = chunk.length
  if (c.residualLen > 0) {
    totalLen = c.residualLen + chunk.length
    if (!c.residual || c.residual.length < totalLen) {
      let next = c.residual ? c.residual.length * 2 : 4096
      while (next < totalLen) next *= 2
      const grown = new Uint8Array(next)
      if (c.residual) grown.set(c.residual.subarray(0, c.residualLen))
      c.residual = grown
    }
    c.residual.set(chunk, c.residualLen)
    c.residualLen = 0
    buf = c.residual
  }

  let pos = 0
  while (pos + 5 <= totalLen) {
    const type = buf[pos]
    const msgLen = readInt32(buf, pos + 1)
    if (msgLen < 4) break
    const frameEnd = pos + 1 + msgLen
    if (frameEnd > totalLen) break

    const bodyStart = pos + 5
    pos = frameEnd

    if (c.error && !c.onEnd) continue

    if (type === 0x44) {
      // 'D' DataRow
      const fields = c.fields!
      const nc = fields.length
      const colParsers = c.colParsers!
      const colKinds = c.colKinds
      let p = bodyStart + 2
      const isObj = c.rowMode === 'object'
      const target = isObj ? c.rowBuf! : new Array(nc)

      for (let i = 0; i < nc; i++) {
        const flen = readInt32(buf, p)
        p += 4
        if (flen === -1) {
          target[i] = null
        } else {
          const end = p + flen
          const kind = colKinds ? colKinds[i] : 9
          if (kind === 2) {
            target[i] = readInt32(buf, p)
          } else if (kind === 5) {
            syncBufViews(buf)
            target[i] = cachedDV!.getFloat64(buf.byteOffset + p, false)
          } else if (kind === 3) {
            const hi = readInt32(buf, p)
            const lo = readInt32(buf, p + 4) >>> 0
            if (hi > -2097152 && hi <= 2097151) {
              target[i] = hi * 4294967296 + lo
            } else {
              syncBufViews(buf)
              const bi = cachedDV!.getBigInt64(buf.byteOffset + p, false)
              target[i] =
                bi < -9007199254740991n || bi > 9007199254740991n
                  ? bi
                  : Number(bi)
            }
          } else if (kind === 1) {
            target[i] = (((buf[p] << 8) | buf[p + 1]) << 16) >> 16
          } else if (kind === 6) {
            target[i] = buf[p] !== 0
          } else if (kind === 7) {
            c.hasBytea = true
            if (flen > 65536) c.hasHugePayload = true
            target[i] = buf.slice(p, end)
          } else if (kind === 8) {
            target[i] = readInt32(buf, p) >>> 0
          } else if (kind === 0 || (!colKinds && !colParsers[i])) {
            if (flen > 65536) c.hasHugePayload = true
            let s = decodeUtf8(buf, p, end)
            const intern = c.rows.length >= 16 ? c.internMap : undefined
            if (intern && flen >= 2 && flen <= 48) {
              const prev = intern.get(s)
              if (prev !== undefined) s = prev
              else if (intern.size < 256) intern.set(s, s)
            }
            target[i] = s
          } else {
            const oid = fields[i].dataTypeID
            if (oid === 17) c.hasBytea = true
            if (flen > 65536) c.hasHugePayload = true
            target[i] = colParsers[i]!(decodeUtf8(buf, p, end), oid)
          }
          p = end
        }
      }
      c.rows.push(isObj ? c.rowBuilder!(target) : target)
    } else if (type === 0x54) {
      // 'T' RowDescription
      const nc = readInt16(buf, bodyStart)
      let p = bodyStart + 2
      const fields = new Array<FastField>(nc)
      const names = new Array<string>(nc)
      const colParsers = new Array<Parser | undefined>(nc)
      for (let i = 0; i < nc; i++) {
        let nul = p
        while (nul < frameEnd && buf[nul] !== 0) nul++
        const name = decodeUtf8(buf, p, nul)
        p = nul + 1
        const dataTypeID = readInt32(buf, p + 6)
        p += 18
        fields[i] = { name, dataTypeID }
        names[i] = name
        colParsers[i] = c.parsers[dataTypeID]
      }
      c.fields = fields
      c.colParsers = colParsers
      c.rowBuilder = getRowBuilder(names)
      c.rowBuf = new Array(nc)
    } else if (type === 0x74) {
      // 't' ParameterDescription
      const np = readInt16(buf, bodyStart)
      const oids = new Array<number>(np)
      for (let i = 0, p = bodyStart + 2; i < np; i++, p += 4) {
        oids[i] = readInt32(buf, p)
      }
      c.paramOids = oids
    } else if (type === 0x43) {
      applyCommandComplete(c, buf, bodyStart, frameEnd - 1)
      c.onEnd?.(c)
    } else if (type === 0x49) {
      c.onEnd?.(c)
    } else if (type === 0x45) {
      c.error = parseError(buf, bodyStart, frameEnd)
      c.onEnd?.(c)
    } else if (type === 0x41 && c.onNotification) {
      let p = bodyStart + 4
      let nul = p
      while (nul < frameEnd && buf[nul] !== 0) nul++
      const ch = decodeUtf8(buf, p, nul)
      p = nul + 1
      nul = p
      while (nul < frameEnd && buf[nul] !== 0) nul++
      c.onNotification(ch, decodeUtf8(buf, p, nul))
    }
  }

  const rem = totalLen - pos
  if (rem > 0) {
    if (!c.residual || c.residual.length < rem) {
      c.residual = new Uint8Array(Math.max(4096, rem))
    }
    c.residual.set(buf.subarray(pos, totalLen), 0)
    c.residualLen = rem
  }
  return chunk.length
}

export function releaseLargeWireBuffers(c?: DirectResultCollector): void {
  if (writeBuf.length > 262144) writeBuf = new Uint8Array(65536)
  if (cachedArrayBuf && cachedArrayBuf.byteLength > 1048576) {
    cachedArrayBuf = cachedNodeBuf = cachedDV = null
  }
  if (c && c.residual && c.residual.length > 32768 && c.residualLen === 0) {
    c.residual = null
  }
}

export { getRowBuilder, type RowBuilder }
