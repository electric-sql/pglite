import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

  it('invalidates queries calling persisted SQL functions after reopening a dataDir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pglite-cache-fn-'))
    try {
      const db1 = await PGlite.create(dir)
      try {
        await db1.exec(`
          CREATE TABLE counter (id INT PRIMARY KEY, n INT);
          INSERT INTO counter VALUES (1, 10);
          CREATE TABLE other (id INT PRIMARY KEY);
          INSERT INTO other VALUES (1);
          CREATE FUNCTION get_n() RETURNS INT AS $$ SELECT n FROM counter WHERE id = 1; $$ LANGUAGE SQL;
        `)
      } finally {
        await db1.close()
      }

      const db2 = await PGlite.create(dir, { cache: true })
      try {
        const q = 'SELECT id, get_n() AS n FROM other'
        expect((await db2.query<{ id: number; n: number }>(q)).rows).toEqual([
          { id: 1, n: 10 },
        ])
        await db2.query('UPDATE counter SET n = 20 WHERE id = 1')
        expect((await db2.query<{ id: number; n: number }>(q)).rows).toEqual([
          { id: 1, n: 20 },
        ])
      } finally {
        await db2.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('invalidates queries on persisted views and functions after loadDataDir', async () => {
    const db1 = await PGlite.create()
    let dump: File | Blob
    try {
      await db1.exec(`
        CREATE TABLE counter (id INT PRIMARY KEY, n INT);
        INSERT INTO counter VALUES (1, 10);
        CREATE TABLE other (id INT PRIMARY KEY);
        INSERT INTO other VALUES (1);
        CREATE VIEW v_counter AS SELECT n FROM counter WHERE id = 1;
        CREATE FUNCTION get_n() RETURNS INT AS $$ SELECT n FROM counter WHERE id = 1; $$ LANGUAGE SQL;
      `)
      dump = await db1.dumpDataDir('none')
    } finally {
      await db1.close()
    }

    const db2 = await PGlite.create({ loadDataDir: dump, cache: true })
    try {
      expect(
        (
          await db2.query<{ id: number; n: number }>(
            'SELECT id, get_n() AS n FROM other',
          )
        ).rows,
      ).toEqual([{ id: 1, n: 10 }])
      expect(
        (await db2.query<{ n: number }>('SELECT n FROM v_counter')).rows,
      ).toEqual([{ n: 10 }])

      await db2.query('UPDATE counter SET n = 20 WHERE id = 1')

      expect(
        (
          await db2.query<{ id: number; n: number }>(
            'SELECT id, get_n() AS n FROM other',
          )
        ).rows,
      ).toEqual([{ id: 1, n: 20 }])
      expect(
        (await db2.query<{ n: number }>('SELECT n FROM v_counter')).rows,
      ).toEqual([{ n: 20 }])
    } finally {
      await db2.close()
    }
  })

  it('does not serve cached rows inside an aborted transaction', async () => {
    const db = await PGlite.create({ cache: true })
    try {
      await db.exec(
        'CREATE TABLE items (id INT PRIMARY KEY); INSERT INTO items VALUES (1);',
      )
      await db.transaction(async (tx) => {
        expect(
          (await tx.query<{ id: number }>('SELECT id FROM items')).rows,
        ).toEqual([{ id: 1 }])
        await expect(tx.query('SELECT 1 / 0')).rejects.toThrow()
        await expect(tx.query('SELECT id FROM items')).rejects.toThrow(
          /current transaction is aborted/i,
        )
      })
    } catch {
      // transaction() throws TransactionAbortedError on COMMIT after abort
    } finally {
      await db.close()
    }
  })

  it('invalidates cache on set_config, DELETE FROM ONLY, DO blocks, commented subqueries, and failed multi-statement exec', async () => {
    const db = await PGlite.create({ cache: true })
    try {
      await db.exec(`
        CREATE TABLE counter (id INT PRIMARY KEY, n INT);
        INSERT INTO counter VALUES (1, 10);
        CREATE TABLE other (id INT PRIMARY KEY);
        INSERT INTO other VALUES (1);
      `)

      // set_config invalidates SHOW (table-free)
      const wm1 = (await db.query<{ work_mem: string }>('SHOW work_mem'))
        .rows[0].work_mem
      await db.query("SELECT set_config('work_mem', '16MB', false)")
      const wm2 = (await db.query<{ work_mem: string }>('SHOW work_mem'))
        .rows[0].work_mem
      expect(wm2).toBe('16MB')
      expect(wm2).not.toBe(wm1)

      // DELETE FROM ONLY invalidates target table
      expect(
        (await db.query<{ id: number; n: number }>('SELECT id, n FROM counter'))
          .rows,
      ).toEqual([{ id: 1, n: 10 }])
      await db.query('DELETE FROM ONLY counter WHERE id = 1')
      expect(
        (await db.query<{ id: number; n: number }>('SELECT id, n FROM counter'))
          .rows,
      ).toEqual([])

      // Commented subquery invalidates when inner table changes
      await db.query('INSERT INTO counter VALUES (1, 10)')
      const subQ =
        'SELECT id FROM other WHERE id IN (/* inner */ SELECT id FROM counter WHERE n = 10)'
      expect((await db.query<{ id: number }>(subQ)).rows).toEqual([{ id: 1 }])
      await db.query('UPDATE counter SET n = 99 WHERE id = 1')
      expect((await db.query<{ id: number }>(subQ)).rows).toEqual([])

      // Failed multi-statement exec still invalidates earlier committed statements
      expect(
        (await db.query<{ n: number }>('SELECT n FROM counter WHERE id = 1'))
          .rows,
      ).toEqual([{ n: 99 }])
      await expect(
        db.exec(
          'BEGIN; UPDATE counter SET n = 42 WHERE id = 1; COMMIT; SELECT 1 / 0;',
        ),
      ).rejects.toThrow()
      expect(
        (await db.query<{ n: number }>('SELECT n FROM counter WHERE id = 1'))
          .rows,
      ).toEqual([{ n: 42 }])

      // DO block creating a function disables per-table epochs
      await db.query(`
        DO $$
        BEGIN
          EXECUTE 'CREATE FUNCTION get_n() RETURNS INT AS $f$ SELECT n FROM counter WHERE id = 1; $f$ LANGUAGE SQL';
        END
        $$
      `)
      const fnQ = 'SELECT id, get_n() AS n FROM other'
      expect((await db.query<{ id: number; n: number }>(fnQ)).rows).toEqual([
        { id: 1, n: 42 },
      ])
      await db.query('UPDATE counter SET n = 77 WHERE id = 1')
      expect((await db.query<{ id: number; n: number }>(fnQ)).rows).toEqual([
        { id: 1, n: 77 },
      ])
    } finally {
      await db.close()
    }
  })

  it('deep-clones mutable jsonb, array, and Date column values on cache hits', async () => {
    const db = await PGlite.create({ cache: true })
    try {
      await db.exec(`
        CREATE TABLE docs (id INT PRIMARY KEY, meta JSONB, tags TEXT[], created_at TIMESTAMPTZ);
        INSERT INTO docs VALUES (1, '{"nested":{"a":1}}'::jsonb, ARRAY['x'], '2026-01-02T00:00:00Z');
      `)
      const q = 'SELECT id, meta, tags, created_at FROM docs WHERE id = 1'
      const r1 = await db.query<{
        id: number
        meta: { nested: { a: number } }
        tags: string[]
        created_at: Date
      }>(q)
      r1.rows[0].meta.nested.a = 999
      r1.rows[0].tags.push('mutated')
      r1.rows[0].created_at.setUTCFullYear(2000)

      const r2 = await db.query<{
        id: number
        meta: { nested: { a: number } }
        tags: string[]
        created_at: Date
      }>(q)
      expect(r2.rows[0].meta).toEqual({ nested: { a: 1 } })
      expect(r2.rows[0].tags).toEqual(['x'])
      expect(r2.rows[0].created_at.getUTCFullYear()).toBe(2026)
    } finally {
      await db.close()
    }
  })
})
