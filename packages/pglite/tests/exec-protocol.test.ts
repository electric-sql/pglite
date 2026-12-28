import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PGlite } from '../dist/index.js'
import { serialize } from '@electric-sql/pg-protocol'

describe('exec protocol', () => {
  let db: PGlite

  beforeAll(async () => {
    db = await PGlite.create()
  })

  afterAll(async () => {
    await db.close()
  })

  it('should perform a simple query', async () => {
    const result = await db.execProtocol(serialize.query('SELECT 1'))
    const messageNames = result.messages.map((msg) => msg.name)
    expect(messageNames).toEqual([
      'rowDescription',
      'dataRow',
      'commandComplete',
      'readyForQuery',
    ])
    expect(result.data.length).toEqual(66)
  })

  it('should perform an extended query', async () => {
    const r1 = await db.execProtocol(serialize.parse({ text: 'SELECT $1' }))
    const messageNames1 = r1.messages.map((msg) => msg.name)
    expect(messageNames1).toEqual([
      // 'notice',
      'parseComplete',
      // 'readyForQuery'
    ])

    const r2 = await db.execProtocol(serialize.bind({ values: ['1'] }))
    const messageNames2 = r2.messages.map((msg) => msg.name)
    expect(messageNames2).toEqual([
      // 'notice',
      'bindComplete',
    ])

    const r3 = await db.execProtocol(serialize.describe({ type: 'P' }))
    const messageNames3 = r3.messages.map((msg) => msg.name)
    expect(messageNames3).toEqual(['rowDescription'])

    const r4 = await db.execProtocol(serialize.execute({}))
    const messageNames4 = r4.messages.map((msg) => msg.name)
    expect(messageNames4).toEqual(['dataRow', 'commandComplete'])

    const r5 = await db.execProtocol(serialize.sync())
    const messageNames5 = r5.messages.map((msg) => msg.name)
    expect(messageNames5).toEqual(['readyForQuery'])
  })

  it('should handle error', async () => {
    const result = await db.execProtocol(serialize.query('invalid sql'), {
      throwOnError: false,
    })
    const messageNames = result.messages.map((msg) => msg.name)
    expect(messageNames).toEqual(['error', 'readyForQuery'])
  })

  it('should throw error', async () => {
    await expect(
      db.execProtocol(serialize.query('invalid sql')),
    ).rejects.toThrow()
  })

  it('should not leave the stream callback installed after execProtocolRawStream', async () => {
    const chunks: Uint8Array[] = []
    await db.execProtocolRawStream(serialize.query('SELECT 1'), {
      onRawData: (bytes) => chunks.push(bytes),
    })
    expect(chunks.length).toBeGreaterThan(0)
    const seen = chunks.length

    // A later sync call must return its own data instead of feeding the old callback
    const data = db.execProtocolRawSync(serialize.query('SELECT 2'))
    expect(data.length).toBeGreaterThan(0)
    expect(chunks.length).toEqual(seen)

    const result = await db.execProtocolRaw(serialize.query('SELECT 3'))
    expect(result.length).toBeGreaterThan(0)
    expect(chunks.length).toEqual(seen)
  })

  it('should throw instead of hanging on a truncated wire message', async () => {
    const badDb = await PGlite.create()
    const full = serialize.query('SELECT 1')
    const truncated = full.subarray(0, full.byteLength - 2)

    try {
      expect(() => badDb.execProtocolRawSync(truncated)).toThrow(
        /exited unexpectedly|made no progress/,
      )
      // Subsequent call after backend EOF must also fail fast rather than loop forever
      expect(() =>
        badDb.execProtocolRawSync(serialize.query('SELECT 1')),
      ).toThrow(/exited unexpectedly|made no progress/)
    } finally {
      await badDb.close()
    }
  })
})
