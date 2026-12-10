import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { PGlite } from '../dist/index.js'
import { QueryResultCache } from '../src/queryCache.js'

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

  it('serves repeated read-only SELECTs from cache without hitting WASM, skips volatile/stable/tx queries, and preserves cache across dumpDataDir', async () => {
    const db = await PGlite.create({ cache: true })
    try {
      await db.exec(
        "CREATE TABLE items (id INT PRIMARY KEY, v TEXT); INSERT INTO items VALUES (1, 'a');",
      )
      const q = 'SELECT id, v FROM items WHERE id = $1'
      expect((await db.query(q, [1])).rows).toEqual([{ id: 1, v: 'a' }])

      const spy = vi.spyOn(db, 'execProtocolRawSync')
      // Second identical SELECT should hit cache (0 WASM protocol calls)
      expect((await db.query(q, [1])).rows).toEqual([{ id: 1, v: 'a' }])
      expect(spy).not.toHaveBeenCalled()

      // Volatile and stable queries must hit WASM every time
      await db.query('SELECT random()')
      const callsAfterRandom1 = spy.mock.calls.length
      expect(callsAfterRandom1).toBeGreaterThan(0)
      await db.query('SELECT random()')
      expect(spy.mock.calls.length).toBeGreaterThan(callsAfterRandom1)

      await db.query('SELECT now()')
      const callsAfterNow1 = spy.mock.calls.length
      await db.query('SELECT now()')
      expect(spy.mock.calls.length).toBeGreaterThan(callsAfterNow1)

      // Re-populate cache after volatile random() bumped epoch
      await db.query(q, [1])
      // dumpDataDir (with CHECKPOINT) must not invalidate cached SELECTs
      await db.dumpDataDir('none')
      spy.mockClear()
      expect((await db.query(q, [1])).rows).toEqual([{ id: 1, v: 'a' }])
      expect(spy).not.toHaveBeenCalled()

      // Inside a transaction, queries must bypass cache
      await db.transaction(async (tx) => {
        spy.mockClear()
        expect((await tx.query(q, [1])).rows).toEqual([{ id: 1, v: 'a' }])
        expect(spy.mock.calls.length).toBeGreaterThan(0)
      })
    } finally {
      await db.close()
    }
  })
})

describe('QueryResultCache with WASM hooks', () => {
  const makeRes = <T>(rows: T[]) => ({
    rows,
    fields: Object.keys((rows[0] as Record<string, unknown>) ?? { v: 1 }).map(
      (name) => ({ name, dataTypeID: 23 }),
    ),
    affectedRows: rows.length,
  })

  it('caches and invalidates strictly via hook epoch without SQL regex classification', () => {
    let epoch = 1
    let cacheable = true
    let tx = 0

    const cache = new QueryResultCache({
      getEpoch: () => epoch,
      lastQueryCacheable: () => cacheable,
      txState: () => tx,
    })
    expect(cache.getWriteEpoch()).toBe(1)

    // Complex query with SQL function call
    const sql = 'WITH c AS (SELECT get_n() AS n) SELECT n FROM c'
    expect(cache.get(sql, [])).toBeUndefined()

    const r1 = cache.afterQuery(sql, [], makeRes([{ n: 10 }]))
    expect(r1.rows).toEqual([{ n: 10 }])

    // Cache hit at same epoch returns a fresh clone
    const r2 = cache.get<{ n: number }>(sql, [])
    expect(r2?.rows).toEqual([{ n: 10 }])
    r2!.rows[0].n = 999
    expect(cache.get<{ n: number }>(sql, [])?.rows).toEqual([{ n: 10 }])

    // Backend epoch bump immediately invalidates
    epoch++
    expect(cache.getWriteEpoch()).toBe(2)
    expect(cache.get(sql, [])).toBeUndefined()

    // Non-cacheable query (e.g. volatile/stable/write) is not stored
    cacheable = false
    cache.afterQuery(sql, [], makeRes([{ n: 20 }]))
    expect(cache.get(sql, [])).toBeUndefined()

    // Active (tx=1) and aborted (tx=2) transactions bypass both get and afterQuery
    cacheable = true
    cache.afterQuery(sql, [], makeRes([{ n: 20 }]))
    expect(cache.get<{ n: number }>(sql, [])?.rows).toEqual([{ n: 20 }])

    tx = 1
    expect(cache.get(sql, [])).toBeUndefined()
    cache.afterQuery('SELECT 1 AS v', [], makeRes([{ v: 1 }]))
    tx = 2
    expect(cache.get(sql, [])).toBeUndefined()
    tx = 0
    expect(cache.get('SELECT 1 AS v', [])).toBeUndefined()
    expect(cache.get<{ n: number }>(sql, [])?.rows).toEqual([{ n: 20 }])
  })

  it('handles parameterized queries and deep-clones mutable values under WASM hooks', () => {
    let epoch = 1
    const cache = new QueryResultCache({
      getEpoch: () => epoch,
      lastQueryCacheable: () => true,
      txState: () => 0,
    })

    const sql = 'SELECT id, meta FROM items WHERE id = $1'
    cache.afterQuery(
      sql,
      [1],
      makeRes([
        { id: 1, meta: { tags: ['a'], at: new Date('2026-01-01T00:00:00Z') } },
      ]),
    )
    cache.afterQuery(
      sql,
      [2],
      makeRes([
        { id: 2, meta: { tags: ['b'], at: new Date('2026-02-01T00:00:00Z') } },
      ]),
    )

    const h1 = cache.get<{ id: number; meta: { tags: string[]; at: Date } }>(
      sql,
      [1],
    )
    expect(h1?.rows[0].meta.tags).toEqual(['a'])
    h1!.rows[0].meta.tags.push('mutated')
    h1!.rows[0].meta.at.setUTCFullYear(2000)

    const h1Again = cache.get<{
      id: number
      meta: { tags: string[]; at: Date }
    }>(sql, [1])
    expect(h1Again?.rows[0].meta.tags).toEqual(['a'])
    expect(h1Again?.rows[0].meta.at.getUTCFullYear()).toBe(2026)
    expect(cache.get(sql, [2])?.rows[0]).toMatchObject({ id: 2 })

    // Epoch bump clears parameterized cache
    epoch++
    expect(cache.get(sql, [1])).toBeUndefined()
    expect(cache.get(sql, [2])).toBeUndefined()
  })

  it('deep-clones Map/Set/RegExp and skips caching unsupported custom class instances', () => {
    const hooks = {
      getEpoch: () => 1,
      lastQueryCacheable: () => true,
      txState: () => 0,
    }
    const cache = new QueryResultCache(hooks)

    const sql1 = 'SELECT m, s, r FROM rich'
    cache.afterQuery(
      sql1,
      [],
      makeRes([
        {
          m: new Map([['k', { v: 1 }]]),
          s: new Set(['x']),
          r: /abc/gi,
        },
      ]),
    )
    const hit = cache.get<{
      m: Map<string, { v: number }>
      s: Set<string>
      r: RegExp
    }>(sql1, [])
    expect(hit?.rows[0].m).toBeInstanceOf(Map)
    expect(hit?.rows[0].s).toBeInstanceOf(Set)
    expect(hit?.rows[0].r).toBeInstanceOf(RegExp)
    hit!.rows[0].m.get('k')!.v = 999
    hit!.rows[0].s.add('mutated')

    const hit2 = cache.get<{
      m: Map<string, { v: number }>
      s: Set<string>
      r: RegExp
    }>(sql1, [])
    expect(hit2?.rows[0].m.get('k')?.v).toBe(1)
    expect([...hit2!.rows[0].s]).toEqual(['x'])
    expect(hit2?.rows[0].r.source).toBe('abc')
    expect(hit2?.rows[0].r.flags).toBe('gi')

    class CustomType {
      constructor(public x: number) {}
    }
    const sql2 = 'SELECT c FROM custom'
    const original = makeRes([{ c: new CustomType(42) }])
    const out = cache.afterQuery(sql2, [], original)
    expect(out.rows[0].c).toBeInstanceOf(CustomType)
    expect(cache.get(sql2, [])).toBeUndefined()
  })
})
