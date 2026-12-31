import { describe, expect, it } from 'vitest'
import { PGlite } from '../dist/index.js'

function readDevBlob(db: PGlite): Uint8Array {
  const FS = (db as unknown as { mod: { FS: any } }).mod.FS
  const fd = FS.open('/dev/blob', 'r')
  try {
    const out = new Uint8Array(16)
    const read = FS.read(fd, out, 0, out.length, 0)
    return out.subarray(0, read)
  } finally {
    FS.close(fd)
  }
}

describe('blob buffer cleanup on error and recv buffer handling', () => {
  it('clears written blob chunks when COPY TO /dev/blob fails mid-query', async () => {
    const db = new PGlite()
    await db.waitReady
    try {
      await expect(
        db.exec(
          `COPY (SELECT CASE WHEN i = 5000 THEN (1 / 0)::text ELSE repeat('x', 100) END FROM generate_series(1, 5000) AS i) TO '/dev/blob'`,
        ),
      ).rejects.toThrow()

      const res = await db.query(`COPY (SELECT 'clean' AS val) TO '/dev/blob'`)
      expect(res.blob).toBeDefined()
      expect(await res.blob!.text()).toBe('clean\n')
    } finally {
      await db.close()
    }
  })

  it('clears read blob buffer when COPY FROM /dev/blob fails (query)', async () => {
    const db = new PGlite()
    await db.waitReady
    try {
      await db.exec('CREATE TABLE items (id int PRIMARY KEY)')
      const badBlob = new Blob(['1\nnot-an-integer\n'])

      await expect(
        db.query(`COPY items FROM '/dev/blob'`, undefined, { blob: badBlob }),
      ).rejects.toThrow()

      expect(() => readDevBlob(db)).toThrow(
        'No /dev/blob File or Blob provided to read from',
      )
    } finally {
      await db.close()
    }
  })

  it('clears read blob buffer when COPY FROM /dev/blob fails (exec)', async () => {
    const db = new PGlite()
    await db.waitReady
    try {
      await db.exec('CREATE TABLE items_exec (id int PRIMARY KEY)')
      const badBlob = new Blob(['1\nnot-an-integer\n'])

      await expect(
        db.exec(`COPY items_exec FROM '/dev/blob'`, { blob: badBlob }),
      ).rejects.toThrow()

      expect(() => readDevBlob(db)).toThrow(
        'No /dev/blob File or Blob provided to read from',
      )
    } finally {
      await db.close()
    }
  })

  it('handles responses larger than the default receive buffer cleanly', async () => {
    const db = new PGlite()
    await db.waitReady
    try {
      const payload = 'x'.repeat(2 * 1024 * 1024)
      const res = await db.query<{ s: string }>('SELECT $1::text AS s', [
        payload,
      ])
      expect(res.rows[0].s.length).toBe(payload.length)

      // Follow-up small query must continue to work normally.
      const next = await db.query<{ ok: number }>('SELECT 1 AS ok')
      expect(next.rows[0].ok).toBe(1)
    } finally {
      await db.close()
    }
  })
})
