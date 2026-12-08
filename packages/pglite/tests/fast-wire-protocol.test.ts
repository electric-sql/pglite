import { describe, it, expect } from 'vitest'
import { PGlite } from '../dist/index.js'

describe('fast wire protocol', () => {
  it('decodes int8 binary boundary values accurately', async () => {
    const db = await PGlite.create()
    try {
      const res = await db.query<{
        min_safe: number | bigint
        below_min_safe: number | bigint
        max_safe: number | bigint
        above_max_safe: number | bigint
      }>(`
        SELECT
          -9007199254740991::int8 AS min_safe,
          -9007199254740992::int8 AS below_min_safe,
          9007199254740991::int8 AS max_safe,
          9007199254740992::int8 AS above_max_safe
      `)
      const row = res.rows[0]
      expect(row.min_safe).toBe(-9007199254740991)
      expect(typeof row.min_safe).toBe('number')
      expect(row.below_min_safe).toBe(-9007199254740992n)
      expect(typeof row.below_min_safe).toBe('bigint')
      expect(row.max_safe).toBe(9007199254740991)
      expect(typeof row.max_safe).toBe('number')
      expect(row.above_max_safe).toBe(9007199254740992n)
      expect(typeof row.above_max_safe).toBe('bigint')
    } finally {
      await db.close()
    }
  })

  it('keeps independent implicit transactions across pipelined queries on error', async () => {
    const db = await PGlite.create()
    try {
      await db.exec('CREATE TABLE items (id INT PRIMARY KEY, val TEXT)')
      const results = await Promise.allSettled([
        db.query('INSERT INTO items VALUES ($1, $2)', [1, 'first']),
        db.query('INSERT INTO items VALUES ($1, $2)', [1, 'dup']),
        db.query('INSERT INTO items VALUES ($1, $2)', [2, 'second']),
      ])
      expect(results[0].status).toBe('fulfilled')
      expect(results[1].status).toBe('rejected')
      expect(results[2].status).toBe('fulfilled')

      const rows = await db.query<{ id: number; val: string }>(
        'SELECT id, val FROM items ORDER BY id',
      )
      expect(rows.rows).toEqual([
        { id: 1, val: 'first' },
        { id: 2, val: 'second' },
      ])
    } finally {
      await db.close()
    }
  })

  it('preserves ordering between queued query() and subsequent sql`` calls', async () => {
    const db = await PGlite.create()
    try {
      await db.exec('CREATE TABLE ord (id INT)')
      const p1 = db.query('INSERT INTO ord VALUES ($1)', [42])
      const p2 = db.sql<{ id: number }>`SELECT id FROM ord`
      const [, selectRes] = await Promise.all([p1, p2])
      expect(selectRes.rows).toEqual([{ id: 42 }])
    } finally {
      await db.close()
    }
  })

  it('invalidates prepared statements on leading-comment DDL and supports disableEval', async () => {
    const db = await PGlite.create({ disableEval: true })
    try {
      await db.exec('CREATE TABLE ev (a INT, b TEXT)')
      await db.query('INSERT INTO ev VALUES (1, $1)', ['ok'])
      expect(
        (await db.query<{ a: number; b: string }>('SELECT a, b FROM ev')).rows,
      ).toEqual([{ a: 1, b: 'ok' }])

      await db.query('-- drop\nDROP TABLE ev')
      await expect(db.query('SELECT a, b FROM ev')).rejects.toThrow()
    } finally {
      await db.close()
    }
  })
})
