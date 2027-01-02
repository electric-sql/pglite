import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '../dist/index.js'

describe('/dev/blob COPY and FS device', () => {
  let db: PGlite

  beforeEach(async () => {
    db = await PGlite.create()
  })

  afterEach(async () => {
    if (!db.closed) {
      await db.close()
    }
  })

  it('reads multi-chunk CSV payloads with exact parity via COPY FROM', async () => {
    await db.exec(`
      CREATE TABLE items (
        id INT NOT NULL,
        payload TEXT NOT NULL
      );
    `)

    const rowCount = 4000
    const lines: string[] = []
    for (let i = 0; i < rowCount; i++) {
      lines.push(`${i},row-${i}-${'x'.repeat(64)}`)
    }
    const csvText = lines.join('\n') + '\n'
    expect(csvText.length).toBeGreaterThan(256 * 1024)

    const copyRes = await db.query(
      "COPY items FROM '/dev/blob' WITH (FORMAT csv);",
      [],
      { blob: new Blob([csvText]) },
    )
    expect(copyRes.affectedRows).toBe(rowCount)

    const check = await db.query<{
      cnt: number
      first_id: number
      last_id: number
      last_payload: string
    }>(`
      SELECT
        COUNT(*)::int AS cnt,
        MIN(id)::int AS first_id,
        MAX(id)::int AS last_id,
        (SELECT payload FROM items WHERE id = ${rowCount - 1}) AS last_payload
      FROM items;
    `)
    expect(check.rows).toEqual([
      {
        cnt: rowCount,
        first_id: 0,
        last_id: rowCount - 1,
        last_payload: `row-${rowCount - 1}-${'x'.repeat(64)}`,
      },
    ])
  })

  it('preserves exact byte parity across 0x00..0xff in multi-chunk binary COPY', async () => {
    await db.exec(`
      CREATE TABLE bin_src (id INT NOT NULL, data BYTEA NOT NULL);
      CREATE TABLE bin_dst (id INT NOT NULL, data BYTEA NOT NULL);
    `)

    // 256 KB binary payload exercising every byte value 0x00..0xff
    const expected = new Uint8Array(256 * 1024)
    for (let i = 0; i < expected.length; i++) {
      expected[i] = i & 0xff
    }

    await db.query('INSERT INTO bin_src (id, data) VALUES ($1, $2);', [
      1,
      expected,
    ])
    const exported = await db.query(
      "COPY bin_src TO '/dev/blob' WITH (FORMAT binary);",
    )
    expect(exported.blob).toBeDefined()
    expect(exported.blob!.size).toBeGreaterThan(expected.length)

    const imported = await db.query(
      "COPY bin_dst FROM '/dev/blob' WITH (FORMAT binary);",
      [],
      { blob: exported.blob },
    )
    expect(imported.affectedRows).toBe(1)

    const res = await db.query<{ id: number; data: Uint8Array }>(
      'SELECT id, data FROM bin_dst;',
    )
    expect(res.rows.length).toBe(1)
    expect(res.rows[0].id).toBe(1)
    expect(res.rows[0].data).toEqual(expected)
  })

  it('handles empty blob (immediate EOF) in COPY FROM', async () => {
    await db.exec('CREATE TABLE empty_test (id INT, val TEXT);')
    const res = await db.query(
      "COPY empty_test FROM '/dev/blob' WITH (FORMAT csv);",
      [],
      { blob: new Blob([]) },
    )
    expect(res.affectedRows).toBe(0)

    const rows = await db.query('SELECT * FROM empty_test;')
    expect(rows.rows).toEqual([])
  })

  it('clears the cached read buffer after query cleanup', async () => {
    await db.exec('CREATE TABLE cleanup_test (id INT, val TEXT);')
    await db.query(
      "COPY cleanup_test FROM '/dev/blob' WITH (FORMAT csv);",
      [],
      { blob: new Blob(['1,hello\n']) },
    )
    const rows = await db.query('SELECT * FROM cleanup_test;')
    expect(rows.rows).toEqual([{ id: 1, val: 'hello' }])

    const fs = (db as unknown as { mod: { FS: any } }).mod.FS
    const stream = fs.open('/dev/blob', 'r')
    try {
      expect(() => fs.read(stream, new Uint8Array(8), 0, 8)).toThrow(
        'No /dev/blob File or Blob provided to read from',
      )
      expect(() => fs.llseek(stream, 0, 2)).toThrow(
        'No /dev/blob File or Blob provided to llseek',
      )
    } finally {
      fs.close(stream)
    }
  })

  it('supports multi-chunk FS.read, EOF, and llseek whence 0/1/2 + negative errors', async () => {
    const fs = (db as unknown as { mod: { FS: any } }).mod.FS
    const payload = new Uint8Array(100)
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (i * 7) & 0xff
    }

    await db._handleBlob(new Blob([payload]))
    const stream = fs.open('/dev/blob', 'r')
    try {
      // Multi-chunk read with offset + EOF
      const out = new Uint8Array(120)
      const first = fs.read(stream, out, 0, 40)
      expect(first).toBe(40)
      const second = fs.read(stream, out, 40, 80)
      expect(second).toBe(60)
      const eof = fs.read(stream, out, 100, 20)
      expect(eof).toBe(0)
      expect(out.subarray(0, 100)).toEqual(payload)

      // whence = 0 (SEEK_SET)
      expect(fs.llseek(stream, 25, 0)).toBe(25)
      const slice0 = new Uint8Array(5)
      expect(fs.read(stream, slice0, 0, 5)).toBe(5)
      expect(slice0).toEqual(payload.subarray(25, 30))

      // whence = 1 (SEEK_CUR) from current position 30
      expect(fs.llseek(stream, -10, 1)).toBe(20)
      const slice1 = new Uint8Array(4)
      expect(fs.read(stream, slice1, 0, 4)).toBe(4)
      expect(slice1).toEqual(payload.subarray(20, 24))

      // whence = 2 (SEEK_END)
      expect(fs.llseek(stream, 0, 2)).toBe(100)
      expect(fs.read(stream, slice1, 0, 4)).toBe(0)
      expect(fs.llseek(stream, -6, 2)).toBe(94)
      const tail = new Uint8Array(6)
      expect(fs.read(stream, tail, 0, 6)).toBe(6)
      expect(tail).toEqual(payload.subarray(94, 100))

      // Negative resulting positions must throw ErrnoError(28) (EINVAL)
      expect(() => fs.llseek(stream, -1, 0)).toThrow()
      expect(() => fs.llseek(stream, -200, 1)).toThrow()
      expect(() => fs.llseek(stream, -101, 2)).toThrow()
    } finally {
      fs.close(stream)
      await db._cleanupBlob()
    }

    const afterCleanup = fs.open('/dev/blob', 'r')
    try {
      expect(() => fs.read(afterCleanup, new Uint8Array(8), 0, 8)).toThrow(
        'No /dev/blob File or Blob provided to read from',
      )
      expect(() => fs.llseek(afterCleanup, 0, 2)).toThrow(
        'No /dev/blob File or Blob provided to llseek',
      )
    } finally {
      fs.close(afterCleanup)
    }
  })
})
