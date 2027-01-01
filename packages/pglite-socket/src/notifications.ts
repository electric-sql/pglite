const HEADER_LENGTH = 5
const NOTIFICATION_RESPONSE = 0x41 // 'A'

/**
 * Finds the NotificationResponse messages in a stream of backend messages.
 * Chunks can split a message anywhere. Only an incomplete header or an
 * incomplete notification is kept until the next chunk.
 */
export class NotificationScanner {
  private pending: Buffer = Buffer.alloc(0)
  private skip = 0

  /** Returns a copy of each notification that this chunk completes. */
  scan(chunk: Uint8Array): Buffer[] {
    const data = Buffer.concat([this.pending, chunk])
    const notifications: Buffer[] = []

    let offset = this.skip
    while (offset + HEADER_LENGTH <= data.length) {
      // The length counts itself, but not the type byte
      const end = offset + 1 + data.readUInt32BE(offset + 1)
      if (data[offset] === NOTIFICATION_RESPONSE) {
        if (end > data.length) break
        notifications.push(Buffer.from(data.subarray(offset, end)))
      }
      offset = end
    }

    this.skip = Math.max(0, offset - data.length)
    this.pending = Buffer.from(data.subarray(offset))
    return notifications
  }
}
