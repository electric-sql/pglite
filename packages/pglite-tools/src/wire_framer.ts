const SSL_REQUEST_CODE = 80877103
const GSSENC_REQUEST_CODE = 80877104

export interface PgWireFramer {
  push(chunk: Uint8Array, onMessage: (message: Uint8Array) => void): void
  hasPending(): boolean
}

interface FrameHeader {
  frameLen: number
  nextInStartup: boolean
}

export function createPgWireFramer(): PgWireFramer {
  let inStartup = true
  let pendingChunks: Uint8Array[] = []
  let pendingLength = 0
  let expectedFrameLen: number | null = null
  const headerScratch = new Uint8Array(8)
  const headerScratchView = new DataView(headerScratch.buffer)

  function clearPending() {
    pendingChunks = []
    pendingLength = 0
    expectedFrameLen = null
  }

  function readHeader(view: DataView, offset: number): FrameHeader {
    if (inStartup) {
      const len = view.getInt32(offset, false)
      const code = view.getInt32(offset + 4, false)
      if (len < 8) {
        clearPending()
        throw new RangeError(
          `Invalid PostgreSQL startup message length: ${len}`,
        )
      }
      if (code === SSL_REQUEST_CODE || code === GSSENC_REQUEST_CODE) {
        if (len !== 8) {
          clearPending()
          throw new RangeError(
            `Invalid PostgreSQL SSL/GSS request length: ${len}`,
          )
        }
        return { frameLen: 8, nextInStartup: true }
      }
      return { frameLen: len, nextInStartup: false }
    }

    const len = view.getInt32(offset + 1, false)
    if (len < 4) {
      clearPending()
      throw new RangeError(`Invalid PostgreSQL message length: ${len}`)
    }
    return { frameLen: 1 + len, nextInStartup: false }
  }

  function drainBuffer(
    buffer: Uint8Array,
    onMessage: (message: Uint8Array) => void,
  ) {
    const view = new DataView(
      buffer.buffer,
      buffer.byteOffset,
      buffer.byteLength,
    )
    let offset = 0

    while (offset < buffer.byteLength) {
      const remaining = buffer.byteLength - offset
      const headerSize = inStartup ? 8 : 5
      if (remaining < headerSize) {
        pendingChunks = [buffer.slice(offset)]
        pendingLength = remaining
        expectedFrameLen = null
        return
      }

      const header = readHeader(view, offset)
      if (remaining < header.frameLen) {
        pendingChunks = [buffer.slice(offset)]
        pendingLength = remaining
        expectedFrameLen = header.frameLen
        return
      }

      inStartup = header.nextInStartup
      if (offset === 0 && header.frameLen === buffer.byteLength) {
        onMessage(buffer)
        return
      }
      onMessage(buffer.subarray(offset, offset + header.frameLen))
      offset += header.frameLen
    }
  }

  function copyHeaderBytes(chunk: Uint8Array, needed: number) {
    let copied = 0
    for (const part of pendingChunks) {
      headerScratch.set(part, copied)
      copied += part.byteLength
    }
    headerScratch.set(chunk.subarray(0, needed - copied), copied)
  }

  return {
    push(chunk: Uint8Array, onMessage: (message: Uint8Array) => void) {
      if (chunk.byteLength === 0) {
        return
      }

      if (pendingLength === 0) {
        drainBuffer(chunk, onMessage)
        return
      }

      const totalLength = pendingLength + chunk.byteLength
      if (expectedFrameLen === null) {
        const headerSize = inStartup ? 8 : 5
        if (totalLength < headerSize) {
          pendingChunks.push(chunk.slice())
          pendingLength = totalLength
          return
        }
        copyHeaderBytes(chunk, headerSize)
        expectedFrameLen = readHeader(headerScratchView, 0).frameLen
      }

      if (totalLength < expectedFrameLen) {
        pendingChunks.push(chunk.slice())
        pendingLength = totalLength
        return
      }

      const combined = new Uint8Array(totalLength)
      let offset = 0
      for (const part of pendingChunks) {
        combined.set(part, offset)
        offset += part.byteLength
      }
      combined.set(chunk, offset)
      clearPending()
      drainBuffer(combined, onMessage)
    },

    hasPending() {
      return pendingLength > 0
    },
  }
}
