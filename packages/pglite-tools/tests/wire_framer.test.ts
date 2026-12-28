import { describe, it, expect } from 'vitest'
import { createPgWireFramer } from '../src/wire_framer'

const encoder = new TextEncoder()

function buildStartupMessage(
  params: Record<string, string> = { user: 'postgres' },
) {
  const parts: Uint8Array[] = []
  let bodyLen = 1
  for (const [k, v] of Object.entries(params)) {
    const kb = encoder.encode(k)
    const vb = encoder.encode(v)
    parts.push(kb, vb)
    bodyLen += kb.byteLength + 1 + vb.byteLength + 1
  }
  const totalLen = 8 + bodyLen
  const buf = new Uint8Array(totalLen)
  const view = new DataView(buf.buffer)
  view.setInt32(0, totalLen, false)
  view.setInt32(4, 196608, false) // protocol 3.0
  let offset = 8
  for (const part of parts) {
    buf.set(part, offset)
    offset += part.byteLength + 1
  }
  return buf
}

function buildCodePacket(code: number, length = 8) {
  const buf = new Uint8Array(Math.max(8, length))
  const view = new DataView(buf.buffer)
  view.setInt32(0, length, false)
  view.setInt32(4, code, false)
  return buf
}

function buildQueryMessage(sql: string) {
  const payload = encoder.encode(sql)
  const msgLen = 4 + payload.byteLength + 1
  const buf = new Uint8Array(1 + msgLen)
  buf[0] = 'Q'.charCodeAt(0)
  new DataView(buf.buffer).setInt32(1, msgLen, false)
  buf.set(payload, 5)
  return buf
}

function concatBytes(...chunks: Uint8Array[]) {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

describe('createPgWireFramer', () => {
  it('passes complete startup and regular messages through without copying', () => {
    const framer = createPgWireFramer()
    const startup = buildStartupMessage()
    const query = buildQueryMessage('SELECT 1')
    const emitted: Uint8Array[] = []

    framer.push(startup, (msg) => emitted.push(msg))
    framer.push(query, (msg) => emitted.push(msg))

    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toBe(startup)
    expect(emitted[1]).toBe(query)
    expect(framer.hasPending()).toBe(false)
  })

  it('reassembles messages split across 8 KiB, 16 KiB, and 8192+1 boundaries', () => {
    const framer = createPgWireFramer()
    framer.push(buildStartupMessage(), () => {})

    const cases: Array<[number, number[]]> = [
      [8193, [8192, 1]],
      [11436, [8192, 3244]],
      [19036, [8192, 8192, 2652]],
    ]

    for (const [wireLen, splitSizes] of cases) {
      const sql = 'A'.repeat(wireLen - 6)
      const full = buildQueryMessage(sql)
      expect(full.byteLength).toBe(wireLen)

      const emitted: Uint8Array[] = []
      let offset = 0
      for (const size of splitSizes) {
        framer.push(full.subarray(offset, offset + size), (msg) =>
          emitted.push(msg.slice()),
        )
        offset += size
      }

      expect(emitted).toHaveLength(1)
      expect(emitted[0]).toEqual(full)
      expect(framer.hasPending()).toBe(false)
    }
  })

  it('reassembles split 8-byte startup headers and 5-byte regular headers', () => {
    const framer = createPgWireFramer()
    const startup = buildStartupMessage({ user: 'postgres', database: 'test' })
    const query = buildQueryMessage('SELECT 42')
    const emitted: Uint8Array[] = []

    framer.push(startup.subarray(0, 3), (m) => emitted.push(m.slice()))
    expect(emitted).toHaveLength(0)
    expect(framer.hasPending()).toBe(true)

    framer.push(startup.subarray(3, 8), (m) => emitted.push(m.slice()))
    expect(emitted).toHaveLength(0)

    framer.push(startup.subarray(8), (m) => emitted.push(m.slice()))
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toEqual(startup)

    framer.push(query.subarray(0, 2), (m) => emitted.push(m.slice()))
    framer.push(query.subarray(2, 5), (m) => emitted.push(m.slice()))
    expect(emitted).toHaveLength(1)

    framer.push(query.subarray(5), (m) => emitted.push(m.slice()))
    expect(emitted).toHaveLength(2)
    expect(emitted[1]).toEqual(query)
    expect(framer.hasPending()).toBe(false)
  })

  it('dispatches a complete message immediately when followed by a partial message', () => {
    const framer = createPgWireFramer()
    framer.push(buildStartupMessage(), () => {})

    const q1 = buildQueryMessage('SELECT 1')
    const q2 = buildQueryMessage('SELECT 2')
    const emitted: Uint8Array[] = []

    const chunk1 = concatBytes(q1, q2.subarray(0, 7))
    framer.push(chunk1, (m) => emitted.push(m.slice()))

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toEqual(q1)
    expect(framer.hasPending()).toBe(true)

    framer.push(q2.subarray(7), (m) => emitted.push(m.slice()))
    expect(emitted).toHaveLength(2)
    expect(emitted[1]).toEqual(q2)
    expect(framer.hasPending()).toBe(false)
  })

  it('splits batched [StartupMessage, Query] into separate frames', () => {
    const framer = createPgWireFramer()
    const startup = buildStartupMessage()
    const query = buildQueryMessage('SELECT 1')
    const emitted: Uint8Array[] = []

    framer.push(concatBytes(startup, query), (m) => emitted.push(m.slice()))

    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toEqual(startup)
    expect(emitted[1]).toEqual(query)
    expect(framer.hasPending()).toBe(false)
  })

  it('stays in startup phase across SSLRequest and GSSENCRequest', () => {
    const framer = createPgWireFramer()
    const ssl = buildCodePacket(80877103)
    const gss = buildCodePacket(80877104)
    const startup = buildStartupMessage()
    const query = buildQueryMessage('SELECT 1')
    const emitted: Uint8Array[] = []

    framer.push(concatBytes(ssl, gss, startup, query), (m) =>
      emitted.push(m.slice()),
    )

    expect(emitted).toHaveLength(4)
    expect(emitted[0]).toEqual(ssl)
    expect(emitted[1]).toEqual(gss)
    expect(emitted[2]).toEqual(startup)
    expect(emitted[3]).toEqual(query)
    expect(framer.hasPending()).toBe(false)
  })

  it('does not misclassify a leading 0x00 byte as a startup packet after startup', () => {
    const framer = createPgWireFramer()
    framer.push(buildStartupMessage(), () => {})

    const msg = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x06, 0xaa, 0xbb])
    const emitted: Uint8Array[] = []

    framer.push(msg.subarray(0, 4), (m) => emitted.push(m.slice()))
    framer.push(msg.subarray(4), (m) => emitted.push(m.slice()))

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toEqual(msg)
  })

  it('rejects invalid and negative signed int32 lengths and resets pending state', () => {
    const framer = createPgWireFramer()

    const shortStartup = buildCodePacket(196608, 4)
    expect(() => framer.push(shortStartup, () => {})).toThrow(
      new RangeError('Invalid PostgreSQL startup message length: 4'),
    )
    expect(framer.hasPending()).toBe(false)

    const longSsl = buildCodePacket(80877103, 12)
    expect(() => framer.push(longSsl, () => {})).toThrow(
      new RangeError('Invalid PostgreSQL SSL/GSS request length: 12'),
    )
    expect(framer.hasPending()).toBe(false)

    const negStartup = new Uint8Array([
      0x80, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00,
    ])
    expect(() => framer.push(negStartup, () => {})).toThrow(
      new RangeError('Invalid PostgreSQL startup message length: -2147483648'),
    )
    expect(framer.hasPending()).toBe(false)

    framer.push(buildStartupMessage(), () => {})

    for (const badLen of [0, 3, -1, -2147483648]) {
      const bad = new Uint8Array(5)
      bad[0] = 'Q'.charCodeAt(0)
      new DataView(bad.buffer).setInt32(1, badLen, false)

      framer.push(bad.subarray(0, 2), () => {})
      expect(framer.hasPending()).toBe(true)
      const tail = bad.subarray(2)
      expect(() => framer.push(tail, () => {})).toThrow(
        new RangeError(`Invalid PostgreSQL message length: ${badLen}`),
      )
      expect(framer.hasPending()).toBe(false)
    }
  })

  it('detaches pending bytes from aliased HEAPU8 buffers with non-zero byteOffset', () => {
    const framer = createPgWireFramer()
    framer.push(buildStartupMessage(), () => {})

    const full = buildQueryMessage('SELECT ' + 'x'.repeat(9000))
    const heap = new Uint8Array(16384)
    const chunk1Len = 8192
    heap.set(full.subarray(0, chunk1Len), 128)

    const emitted: Uint8Array[] = []
    framer.push(heap.subarray(128, 128 + chunk1Len), (m) =>
      emitted.push(m.slice()),
    )
    expect(emitted).toHaveLength(0)

    // Simulate libpq memmove / overwrite on WASM HEAPU8 immediately after write
    heap.fill(0xff)

    const rest = full.subarray(chunk1Len)
    heap.set(rest, 256)
    framer.push(heap.subarray(256, 256 + rest.byteLength), (m) =>
      emitted.push(m.slice()),
    )

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toEqual(full)
  })

  it('reassembles a 100 KiB message streamed in 1 KiB chunks', () => {
    const framer = createPgWireFramer()
    framer.push(buildStartupMessage(), () => {})

    const full = buildQueryMessage('SELECT ' + 'z'.repeat(100 * 1024))
    const emitted: Uint8Array[] = []

    for (let offset = 0; offset < full.byteLength; offset += 1024) {
      framer.push(full.subarray(offset, offset + 1024), (m) =>
        emitted.push(m.slice()),
      )
    }

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toEqual(full)
    expect(framer.hasPending()).toBe(false)
  })
})
