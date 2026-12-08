import { describe, it, expect } from 'vitest'
import { PGlite } from '../dist/index.js'

describe('sharedHost', () => {
  it('isolates schemas and serializes concurrent transactions across sharedHost instances', async () => {
    const db1 = await PGlite.create({ sharedHost: true })
    const db2 = await PGlite.create({ sharedHost: true })
    try {
      await db1.exec('CREATE TABLE t (id INT)')
      await db2.exec('CREATE TABLE t (id INT)')

      const tx1 = db1.transaction(async (tx) => {
        await tx.query('INSERT INTO t VALUES (1)')
        await new Promise((r) => setTimeout(r, 25))
        await tx.query('INSERT INTO t VALUES (2)')
        await tx.rollback()
      })
      const q2 = db2.query('INSERT INTO t VALUES (100)')

      await Promise.all([tx1, q2])

      expect(
        (await db1.query<{ id: number }>('SELECT id FROM t')).rows,
      ).toEqual([])
      expect(
        (await db2.query<{ id: number }>('SELECT id FROM t')).rows,
      ).toEqual([{ id: 100 }])
    } finally {
      await db1.close()
      await db2.close()
    }
  })

  it('supports clone and dumpDataDir from a sharedHost instance', async () => {
    const db = await PGlite.create({ sharedHost: true })
    try {
      await db.exec(
        "CREATE TABLE items (name TEXT); INSERT INTO items VALUES ('ok')",
      )
      const cloned = await db.clone()
      try {
        const res = await cloned.query<{ name: string }>(
          'SELECT name FROM items',
        )
        expect(res.rows).toEqual([{ name: 'ok' }])
      } finally {
        await cloned.close()
      }

      const dump = await db.dumpDataDir('none')
      const restored = await PGlite.create({ loadDataDir: dump })
      try {
        const res = await restored.query<{ name: string }>(
          'SELECT name FROM items',
        )
        expect(res.rows).toEqual([{ name: 'ok' }])
      } finally {
        await restored.close()
      }
    } finally {
      await db.close()
    }
  })
})
