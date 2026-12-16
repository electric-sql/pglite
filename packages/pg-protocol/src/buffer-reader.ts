const emptyBuffer = new ArrayBuffer(0)

export class BufferReader {
  #bufferView: DataView = new DataView(emptyBuffer)
  #offset: number

  // TODO(bmc): support non-utf8 encoding?
  readonly #encoding: string = 'utf-8' as const
  readonly #decoder = new TextDecoder(this.#encoding, { ignoreBOM: true })
  readonly #littleEndian: boolean = false as const

  constructor(offset: number = 0) {
    this.#offset = offset
  }

  public setBuffer(offset: number, buffer: ArrayBuffer): void {
    this.#offset = offset
    this.#bufferView = new DataView(buffer)
  }

  public int16(): number {
    // const result = this.buffer.readInt16BE(this.#offset)
    const result = this.#bufferView.getInt16(this.#offset, this.#littleEndian)
    this.#offset += 2
    return result
  }

  public uint16(): number {
    const result = this.#bufferView.getUint16(this.#offset, this.#littleEndian)
    this.#offset += 2
    return result
  }

  public byte(): number {
    // const result = this.bufferView[this.#offset]
    const result = this.#bufferView.getUint8(this.#offset)
    this.#offset++
    return result
  }

  public int32(): number {
    // const result = this.buffer.readInt32BE(this.#offset)
    const result = this.#bufferView.getInt32(this.#offset, this.#littleEndian)
    this.#offset += 4
    return result
  }

  public string(length: number): string {
    // TextDecoder consumes the view synchronously; bytes() retains its owning copy.
    const bytes = new Uint8Array(this.#bufferView.buffer).subarray(
      this.#offset,
      this.#offset + length,
    )
    this.#offset += length
    return this.#decoder.decode(bytes)
  }

  public cstring(): string {
    // const start = this.#offset
    // let end = start
    // while (this.#bufferView[end++] !== 0) {}

    const start = this.#offset
    let end = start
    while (this.#bufferView.getUint8(end++) !== 0) {
      // no-op - increment until terminator reached
    }
    const result = this.string(end - start - 1)
    this.#offset = end
    return result
  }

  public bytes(length: number): Uint8Array {
    // const result = this.buffer.slice(this.#offset, this.#offset + length)
    const result = this.#bufferView.buffer.slice(
      this.#offset,
      this.#offset + length,
    )
    this.#offset += length
    return new Uint8Array(result)
  }
}
