import { describe, it, expect } from 'vitest'
import { PGlite } from '../dist/index.js'

describe('query result cache', () => {
  it('caches read-only queries, returns fresh row clones, and invalidates on writes/DDL', async () => {
    const db = await PGlite.create({ cache: true })
    try {
      await db.exec(`
        CREATE TABLE counter (id INT PRIMARY KEY, n INT);
        INSERT INTO counter VALUES (1, 10);
        CREATE FUNCTION get_n() RETURNS INT AS $$ SELECT n FROM counter WHERE id = 1; $$ LANGUAGE SQL;
      `)
      const r1 = await db.query<{ id: number; n: number }>(
        'SELECT id, n FROM counter WHERE id = $1',
        [1],
      )
      const r2 = await db.query<{ id: number; n: number }>(
        'SELECT id, n FROM counter WHERE id = $1',
        [1],
      )
      expect(r1.rows).toEqual([{ id: 1, n: 10 }])
      expect(r2.rows).toEqual([{ id: 1, n: 10 }])
      expect(r1.rows[0]).not.toBe(r2.rows[0])

      expect(
        (await db.query<{ get_n: number }>('SELECT get_n()')).rows[0].get_n,
      ).toBe(10)
      await db.query('UPDATE counter SET n = 20 WHERE id = 1')
      expect(
        (await db.query<{ get_n: number }>('SELECT get_n()')).rows[0].get_n,
      ).toBe(20)

      await db.query('-- drop table\nDROP TABLE counter')
      await expect(db.query('SELECT * FROM counter')).rejects.toThrow()
    } finally {
      await db.close()
    }
  })

  it('supports disableEval with cache enabled', async () => {
    const db = await PGlite.create({ cache: true, disableEval: true })
    try {
      await db.exec('CREATE TABLE ev (a INT, b TEXT)')
      await db.query('INSERT INTO ev VALUES (1, $1)', ['ok'])
      const r1 = await db.query<{ a: number; b: string }>('SELECT a, b FROM ev')
      const r2 = await db.query<{ a: number; b: string }>('SELECT a, b FROM ev')
      expect(r1.rows).toEqual([{ a: 1, b: 'ok' }])
      expect(r2.rows).toEqual([{ a: 1, b: 'ok' }])
      expect(r1.rows[0]).not.toBe(r2.rows[0])
    } finally {
      await db.close()
    }
  })
})
