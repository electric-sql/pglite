import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { testEsmCjsAndDTC } from './test-utils.ts'
import { PGliteWithLive } from '../dist/live/index.js'

await testEsmCjsAndDTC(async (importType) => {
  const { PGlite } = (
    importType === 'esm'
      ? await import('../dist/index.js')
      : await import('../dist/index.cjs')
  ) as typeof import('../dist/index.js')

  const { live } =
    importType === 'esm'
      ? await import('../dist/live/index.js')
      : await import('../dist/live/index.cjs')

  describe(`live`, () => {
    let db: PGliteWithLive
    let dataDirArchive: File | Blob
    beforeEach(async () => {
      if (!dataDirArchive) {
        db = await PGlite.create({
          extensions: { live },
        })
        dataDirArchive = await db.dumpDataDir('gzip')
      } else {
        db = await PGlite.create({
          extensions: { live },
          loadDataDir: dataDirArchive,
        })
      }
    })

    afterEach(async () => {
      if (!db.closed) {
        await db.close()
      }
    })

    it('basic live query', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.query(
        'SELECT * FROM testTable ORDER BY number;',
        [],
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])
    })

    it('applies query options to initial and updated live query results', async () => {
      await db.exec(`
        CREATE TABLE live_query_options_test (
          id SERIAL PRIMARY KEY,
          number INT
        );
        INSERT INTO live_query_options_test (number) VALUES (10), (20);
      `)

      let updatedResults
      const eventTarget = new EventTarget()
      const { initialResults, unsubscribe } = await db.live.query<
        [number, number]
      >({
        query: 'SELECT * FROM live_query_options_test ORDER BY number',
        offset: 0,
        limit: 2,
        rowMode: 'array',
        paramTypes: [23],
        callback: (results) => {
          updatedResults = results
          eventTarget.dispatchEvent(new Event('change'))
        },
      })

      expect(initialResults.rows).toEqual([
        [1, 10],
        [2, 20],
      ])
      expect(initialResults.totalCount).toBe(2)

      const updated = new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )
      await db.exec('INSERT INTO live_query_options_test (number) VALUES (15)')
      await updated

      expect(updatedResults.rows).toEqual([
        [1, 10],
        [3, 15],
      ])

      await unsubscribe()
    })

    it('uses query option serializers for live query params', async () => {
      const value = { text: 'serialized' }
      const { initialResults, unsubscribe } = await db.live.query<{
        value: string
      }>({
        query: 'SELECT $1::text AS value',
        params: [value],
        serializers: {
          25: (param: typeof value) => param.text,
        },
      })

      expect(initialResults.rows).toEqual([{ value: 'serialized' }])

      await unsubscribe()
    })

    it('lets query option serializers override default serializers', async () => {
      const serializerDb = await PGlite.create({
        extensions: { live },
        serializers: {
          1700: (param) => String(Number(param) + 1),
        },
      })

      try {
        const { initialResults, unsubscribe } = await serializerDb.live.query<{
          value: string
        }>({
          query: 'SELECT ($1::numeric)::text AS value',
          params: [3],
          serializers: {
            1700: (param) => String(Number(param) * 2),
          },
        })

        expect(initialResults.rows).toEqual([{ value: '6' }])

        await unsubscribe()
      } finally {
        await serializerDb.close()
      }
    })

    it('uses explicit param types when formatting live query params', async () => {
      const { initialResults, unsubscribe } = await db.live.query<{
        type: string
        value: number
      }>({
        query: 'SELECT pg_typeof($1)::text AS type, $1 AS value',
        params: [42],
        paramTypes: [23],
      })

      expect(initialResults.rows).toEqual([{ type: 'integer', value: 42 }])

      await unsubscribe()
    })

    it('attaches a query option blob to live query execution', async () => {
      const { initialResults, unsubscribe } = await db.live.query<{
        value: string
      }>({
        query: "SELECT pg_read_file('/dev/blob') AS value",
        blob: new Blob(['blob value']),
      })

      expect(initialResults.rows).toEqual([{ value: 'blob value' }])

      await unsubscribe()
    })

    it('live query on view', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        CREATE OR REPLACE VIEW testView2 AS
        SELECT * FROM testTable;
      `)

      await db.exec(`
        CREATE OR REPLACE VIEW testView1 AS
        SELECT * FROM testView2;
      `)

      await db.exec(`
        CREATE OR REPLACE VIEW testView AS
        SELECT * FROM testView1;
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.query(
        'SELECT * FROM testView ORDER BY number;',
        [],
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])
    })

    it('live query with params', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.query(
        'SELECT * FROM testTable WHERE number < $1 ORDER BY number;',
        [40],
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
      ])
    })

    it('incremental query unordered', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        VALUES (1), (2);
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM testTable;',
        [],
        'id',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 1 },
        { id: 2, number: 2 },
      ])

      await db.exec('UPDATE testTable SET number = 10 WHERE id = 1;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 2, number: 2 },
        { id: 1, number: 10 },
      ])

      await unsubscribe()
    })

    it('incremental query with non-integer key', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id TEXT PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (id, number)
        VALUES ('potato', 1), ('banana', 2);
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM testTable;',
        [],
        'id',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 'potato', number: 1 },
        { id: 'banana', number: 2 },
      ])

      await db.exec(`UPDATE testTable SET number = 10 WHERE id = 'potato';`)

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 'banana', number: 2 },
        { id: 'potato', number: 10 },
      ])

      await unsubscribe()
    })

    it('basic live incremental query', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM testTable ORDER BY number;',
        [],
        'id',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])
    })

    it('basic live incremental query with limit 1', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number) VALUES (10);
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM testTable ORDER BY number ASC LIMIT 1;',
        [],
        'id',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([{ id: 1, number: 10 }])

      await db.exec('INSERT INTO testTable (number) VALUES (5);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([{ id: 2, number: 5 }])

      await unsubscribe()
    })

    it('live incremental query on view', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        CREATE OR REPLACE VIEW testView2 AS
        SELECT * FROM testTable;
      `)

      await db.exec(`
        CREATE OR REPLACE VIEW testView1 AS
        SELECT * FROM testView2;
      `)

      await db.exec(`
        CREATE OR REPLACE VIEW testView AS
        SELECT * FROM testView1;
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM testTable ORDER BY number;',
        [],
        'id',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])
    })

    it('live incremental query with params', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM testTable WHERE number < $1 ORDER BY number;',
        [40],
        'id',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 3, number: 15 },
        { id: 2, number: 20 },
      ])
    })

    it('incremental query with a mixed-case key', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS "camelTable" (
          "userId" INT PRIMARY KEY,
          "displayName" TEXT
        );
      `)

      await db.exec(`
        INSERT INTO "camelTable" ("userId", "displayName")
        VALUES (1, 'one'), (2, 'two');
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe } = await db.live.incrementalQuery(
        'SELECT * FROM "camelTable" ORDER BY "userId";',
        [],
        'userId',
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { userId: 1, displayName: 'one' },
        { userId: 2, displayName: 'two' },
      ])

      await db.exec(
        `UPDATE "camelTable" SET "displayName" = 'uno' WHERE "userId" = 1;`,
      )

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { userId: 1, displayName: 'uno' },
        { userId: 2, displayName: 'two' },
      ])

      await db.exec(`DELETE FROM "camelTable" WHERE "userId" = 2;`)

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([{ userId: 1, displayName: 'uno' }])

      await unsubscribe()
    })

    it('live changes with a mixed-case enum type', async () => {
      await db.exec(`
        CREATE TYPE "Status" AS ENUM ('active', 'inactive');
        CREATE TABLE IF NOT EXISTS "enumTable" (
          id INT PRIMARY KEY,
          "Status" "Status"
        );
        INSERT INTO "enumTable" (id, "Status")
        VALUES (1, 'active'), (2, 'active');
      `)

      let updatedChanges
      const eventTarget = new EventTarget()

      const { initialChanges, unsubscribe } = await db.live.changes(
        'SELECT * FROM "enumTable" ORDER BY id;',
        [],
        'id',
        (changes) => {
          updatedChanges = changes
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialChanges.map((c) => [c.__op__, c.id, c.Status])).toEqual([
        ['INSERT', 1, 'active'],
        ['INSERT', 2, 'active'],
      ])

      await db.exec(`
        UPDATE "enumTable" SET "Status" = 'inactive' WHERE id = 1;
        DELETE FROM "enumTable" WHERE id = 2;
      `)

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(
        updatedChanges
          .map((c) => [c.__op__, c.id, c.Status])
          .sort((a, b) => a[1] - b[1]),
      ).toEqual([
        ['UPDATE', 1, 'inactive'],
        ['DELETE', 2, null],
      ])

      await unsubscribe()
    })

    it('basic live changes', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedChanges
      const eventTarget = new EventTarget()

      const { initialChanges, unsubscribe } = await db.live.changes(
        'SELECT * FROM testTable ORDER BY number;',
        [],
        'id',
        (changes) => {
          updatedChanges = changes
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialChanges).toEqual([
        {
          __op__: 'INSERT',
          id: 1,
          number: 10,
          __after__: null,
          __changed_columns__: [],
        },
        {
          __op__: 'INSERT',
          id: 2,
          number: 20,
          __after__: 1,
          __changed_columns__: [],
        },
        {
          __op__: 'INSERT',
          id: 3,
          number: 30,
          __after__: 2,
          __changed_columns__: [],
        },
        {
          __op__: 'INSERT',
          id: 4,
          number: 40,
          __after__: 3,
          __changed_columns__: [],
        },
        {
          __op__: 'INSERT',
          id: 5,
          number: 50,
          __after__: 4,
          __changed_columns__: [],
        },
      ])

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedChanges).toEqual([
        {
          __op__: 'INSERT',
          id: 6,
          number: 25,
          __after__: 2,
          __changed_columns__: [],
        },
        {
          __after__: 6,
          __changed_columns__: ['__after__'],
          __op__: 'UPDATE',
          id: 3,
          number: null,
        },
      ])

      await db.exec('DELETE FROM testTable WHERE id = 6;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedChanges).toEqual([
        {
          __op__: 'DELETE',
          id: 6,
          number: null,
          __after__: null,
          __changed_columns__: [],
        },
        {
          __after__: 2,
          __changed_columns__: ['__after__'],
          __op__: 'UPDATE',
          id: 3,
          number: null,
        },
      ])

      await db.exec('UPDATE testTable SET number = 15 WHERE id = 3;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedChanges).toEqual([
        {
          id: 2,
          __after__: 3,
          __changed_columns__: ['__after__'],
          __op__: 'UPDATE',
          number: null,
        },
        {
          id: 3,
          __after__: 1,
          __changed_columns__: ['number', '__after__'],
          __op__: 'UPDATE',
          number: 15,
        },
        {
          id: 4,
          __after__: 2,
          __changed_columns__: ['__after__'],
          __op__: 'UPDATE',
          number: null,
        },
      ])

      await unsubscribe()

      await db.exec('INSERT INTO testTable (number) VALUES (35);')

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(updatedChanges).toEqual([
        {
          id: 2,
          __after__: 3,
          __changed_columns__: ['__after__'],
          __op__: 'UPDATE',
          number: null,
        },
        {
          id: 3,
          __after__: 1,
          __changed_columns__: ['number', '__after__'],
          __op__: 'UPDATE',
          number: 15,
        },
        {
          id: 4,
          __after__: 2,
          __changed_columns__: ['__after__'],
          __op__: 'UPDATE',
          number: null,
        },
      ])
    })

    it('subscribe to live query after creation', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      const eventTarget = new EventTarget()
      let updatedResults

      const { initialResults, subscribe, unsubscribe } = await db.live.query(
        'SELECT * FROM testTable ORDER BY number;',
      )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      // Subscribe after creation
      subscribe((result) => {
        updatedResults = result
        eventTarget.dispatchEvent(new Event('change'))
      })

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await unsubscribe()
    })

    it('live changes limit 1', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number) VALUES (10);
      `)

      let updatedChanges
      const eventTarget = new EventTarget()

      const { initialChanges, subscribe, unsubscribe } = await db.live.changes({
        query: 'SELECT * FROM testTable ORDER BY number ASC LIMIT 1;',
        params: [],
        key: 'id',
      })

      expect(initialChanges).toEqual([
        {
          __op__: 'INSERT',
          id: 1,
          number: 10,
          __after__: null,
          __changed_columns__: [],
        },
      ])

      subscribe((changes) => {
        updatedChanges = changes
        eventTarget.dispatchEvent(new Event('change'))
      })

      await db.exec('INSERT INTO testTable (number) VALUES (5);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedChanges).toEqual([
        {
          __op__: 'INSERT',
          id: 2,
          number: 5,
          __after__: null,
          __changed_columns__: [],
        },
        {
          __op__: 'DELETE',
          id: 1,
          number: null,
          __after__: null,
          __changed_columns__: [],
        },
      ])

      await unsubscribe()
    })

    it('subscribe to live changes after creation', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      const eventTarget = new EventTarget()
      let updatedResults

      const { initialResults, subscribe, unsubscribe } =
        await db.live.incrementalQuery(
          'SELECT * FROM testTable ORDER BY number;',
          [],
          'id',
        )

      expect(initialResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      // Subscribe after creation
      subscribe((result) => {
        updatedResults = result
        eventTarget.dispatchEvent(new Event('change'))
      })

      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 1, number: 10 },
        { id: 2, number: 20 },
        { id: 6, number: 25 },
        { id: 3, number: 30 },
        { id: 4, number: 40 },
        { id: 5, number: 50 },
      ])

      await unsubscribe()
    })

    it('live query with windowing', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      let updatedResults
      const eventTarget = new EventTarget()

      const { initialResults, unsubscribe, refresh } = await db.live.query({
        query: 'SELECT * FROM testTable ORDER BY number',
        offset: 1,
        limit: 2,
        callback: (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      })

      // Check initial results include windowing metadata
      expect(initialResults.rows).toEqual([
        { id: 2, number: 20 },
        { id: 3, number: 30 },
      ])
      expect(initialResults.offset).toBe(1)
      expect(initialResults.limit).toBe(2)
      expect(initialResults.totalCount).toBe(5)

      // Insert a row that affects the window
      await db.exec('INSERT INTO testTable (number) VALUES (25);')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([
        { id: 2, number: 20 },
        { id: 6, number: 25 },
      ])
      expect(updatedResults.totalCount).toBe(5) // initially its still 5

      // We wait again for the total count to update, this is done lazily
      // as it can be slower to calculate, we want the UI to update fast.
      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.totalCount).toBe(6) // now its 6

      // Test changing window position
      await refresh({ offset: 3, limit: 2 })

      expect(updatedResults.rows).toEqual([
        { id: 3, number: 30 },
        { id: 4, number: 40 },
      ])
      expect(updatedResults.offset).toBe(3)
      expect(updatedResults.limit).toBe(2)
      expect(updatedResults.totalCount).toBe(6)

      // Delete rows to affect totalCount
      await db.exec('DELETE FROM testTable WHERE number > 30;')

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.rows).toEqual([{ id: 3, number: 30 }])
      expect(updatedResults.totalCount).toBe(6) // initially its still 6

      // We wait again for the total count to update
      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      expect(updatedResults.totalCount).toBe(4) // now its 4

      await unsubscribe()
    })

    it('deallocates all prepared statements for a windowed query on unsubscribe', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      const { unsubscribe } = await db.live.query({
        query: 'SELECT * FROM testTable ORDER BY number',
        offset: 1,
        limit: 2,
        callback: () => {},
      })

      const subscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      // A windowed query prepares both the windowed select and the total count
      expect(subscribed.rows.length).toBe(2)

      await unsubscribe()

      const unsubscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      // Both must be deallocated
      expect(unsubscribed.rows).toEqual([])
    })

    it('deallocates prepared statements for a non-windowed query on unsubscribe', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      const { unsubscribe } = await db.live.query({
        query: 'SELECT * FROM testTable ORDER BY number',
        callback: () => {},
      })

      const subscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      // A non-windowed query only prepares the select, there is no total count
      expect(subscribed.rows.length).toBe(1)

      // Must not throw trying to deallocate a total count that was never prepared
      await unsubscribe()

      const unsubscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      expect(unsubscribed.rows).toEqual([])
    })

    it('deallocates prepared statements for a windowed query with an offset and limit of 0', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      // 0 is falsy but both are provided, so the query is still windowed
      const { initialResults, unsubscribe } = await db.live.query({
        query: 'SELECT * FROM testTable ORDER BY number',
        offset: 0,
        limit: 0,
        callback: () => {},
      })

      expect(initialResults.rows).toEqual([])
      expect(initialResults.totalCount).toBe(5)

      const subscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      expect(subscribed.rows.length).toBe(2)

      await unsubscribe()

      const unsubscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      expect(unsubscribed.rows).toEqual([])
    })

    it('does not accumulate prepared statements over repeated windowed subscribe/unsubscribe cycles', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      for (let i = 0; i < 3; i++) {
        const { unsubscribe } = await db.live.query({
          query: 'SELECT * FROM testTable ORDER BY number',
          offset: 1,
          limit: 2,
          callback: () => {},
        })
        await unsubscribe()

        const remaining = await db.query<{ name: string }>(
          `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
        )
        expect(remaining.rows).toEqual([])
      }
    })

    it('only deallocates the prepared statements of the unsubscribed windowed query', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      await db.exec(`
        INSERT INTO testTable (number)
        SELECT i*10 FROM generate_series(1, 5) i;
      `)

      const windowed = await db.live.query({
        query: 'SELECT * FROM testTable ORDER BY number',
        offset: 1,
        limit: 2,
        callback: () => {},
      })

      const other = await db.live.query({
        query: 'SELECT * FROM testTable WHERE number > 20 ORDER BY number',
        offset: 0,
        limit: 1,
        callback: () => {},
      })

      const subscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      expect(subscribed.rows.length).toBe(4)

      await windowed.unsubscribe()

      // Two statements remain, and the other query still refreshes
      const remaining = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%' ORDER BY name;`,
      )
      expect(remaining.rows.length).toBe(2)

      await other.refresh()

      await other.unsubscribe()

      const unsubscribed = await db.query<{ name: string }>(
        `SELECT name FROM pg_prepared_statements WHERE name LIKE 'live_query_%';`,
      )
      expect(unsubscribed.rows).toEqual([])
    })

    it('throws error when only one of offset/limit is provided', async () => {
      await expect(
        db.live.query({
          query: 'SELECT * FROM (VALUES (1)) t',
          offset: 0,
        }),
      ).rejects.toThrow('offset and limit must be provided together')

      await expect(
        db.live.query({
          query: 'SELECT * FROM (VALUES (1)) t',
          limit: 10,
        }),
      ).rejects.toThrow('offset and limit must be provided together')
    })

    it('throws error when offset/limit are not numbers', async () => {
      await expect(
        db.live.query({
          query: 'SELECT * FROM (VALUES (1)) t',
          offset: '0' as any,
          limit: 10,
        }),
      ).rejects.toThrow('offset and limit must be numbers')

      await expect(
        db.live.query({
          query: 'SELECT * FROM (VALUES (1)) t',
          offset: 0,
          limit: '10' as any,
        }),
      ).rejects.toThrow('offset and limit must be numbers')
    })

    it("doesn't have a race condition when unsubscribing from a live query", async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          number INT
        );
      `)

      let results
      const eventTarget = new EventTarget()

      // Create a first live query
      const { unsubscribe } = await db.live.query({
        query: 'SELECT * FROM testTable WHERE number > 1',
      })

      // Create a second live query that listens to the same channel, but don't
      // await it's subscription to complete.
      // This creates a race condition with the following unsubscribe, both are
      // potentially interlaced with each other.
      await db.live.query({
        query: 'SELECT * FROM testTable WHERE number > 2',
        callback: (result) => {
          results = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      })

      // Unsubscribe from the first live query
      await unsubscribe()

      const promise = new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      await db.exec('INSERT INTO testTable (number) VALUES (3);')

      // In a failed test, this will never resolve.
      await promise

      expect(results.rows).toEqual([{ id: 1, number: 3 }])
    }, 3000)

    it('works with pattern matching', async () => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS testTable (
          id SERIAL PRIMARY KEY,
          statement VARCHAR(100)
        );
        INSERT INTO testTable (statement) VALUES ('i love pglite!');
      `)

      const eventTarget = new EventTarget()
      let updatedResults

      const { initialResults, unsubscribe } = await db.live.query(
        `SELECT
          id,
          statement 
        FROM testTable
        WHERE 
          statement ILIKE '%pglite%'
        ORDER BY id;`,
        [],
        (result) => {
          updatedResults = result
          eventTarget.dispatchEvent(new Event('change'))
        },
      )

      expect(initialResults.rows).toEqual([
        { id: 1, statement: 'i love pglite!' },
      ])

      await db.exec(
        `INSERT INTO testTable (statement) VALUES ('This should not be in the results!');`,
      )
      await db.exec(
        `INSERT INTO testTable (statement) VALUES ('PGlite is da best!');`,
      )

      await new Promise((resolve) =>
        eventTarget.addEventListener('change', resolve, { once: true }),
      )

      await unsubscribe()

      expect(updatedResults.rows).toEqual([
        { id: 1, statement: 'i love pglite!' },
        { id: 3, statement: 'PGlite is da best!' },
      ])
    })
  })

  it('basic live query - case sensitive table name', async () => {
    const db = await PGlite.create({
      extensions: { live },
    })

    await db.exec(`
      CREATE TABLE IF NOT EXISTS "cAseSENSiTYVE" (
        id SERIAL PRIMARY KEY,
        number INT
      );
    `)

    await db.exec(`
      INSERT INTO "cAseSENSiTYVE" (number)
      SELECT i*10 FROM generate_series(1, 5) i;
    `)

    let updatedResults
    const eventTarget = new EventTarget()

    const { initialResults, unsubscribe } = await db.live.query(
      'SELECT * FROM "cAseSENSiTYVE" ORDER BY number;',
      [],
      (result) => {
        updatedResults = result
        eventTarget.dispatchEvent(new Event('change'))
      },
    )

    expect(initialResults.rows).toEqual([
      { id: 1, number: 10 },
      { id: 2, number: 20 },
      { id: 3, number: 30 },
      { id: 4, number: 40 },
      { id: 5, number: 50 },
    ])

    db.exec('INSERT INTO "cAseSENSiTYVE" (number) VALUES (25);')

    await new Promise((resolve) =>
      eventTarget.addEventListener('change', resolve, { once: true }),
    )

    expect(updatedResults.rows).toEqual([
      { id: 1, number: 10 },
      { id: 2, number: 20 },
      { id: 6, number: 25 },
      { id: 3, number: 30 },
      { id: 4, number: 40 },
      { id: 5, number: 50 },
    ])

    db.exec('DELETE FROM "cAseSENSiTYVE" WHERE id = 6;')

    await new Promise((resolve) =>
      eventTarget.addEventListener('change', resolve, { once: true }),
    )

    expect(updatedResults.rows).toEqual([
      { id: 1, number: 10 },
      { id: 2, number: 20 },
      { id: 3, number: 30 },
      { id: 4, number: 40 },
      { id: 5, number: 50 },
    ])

    db.exec('UPDATE "cAseSENSiTYVE" SET number = 15 WHERE id = 3;')

    await new Promise((resolve) =>
      eventTarget.addEventListener('change', resolve, { once: true }),
    )

    expect(updatedResults.rows).toEqual([
      { id: 1, number: 10 },
      { id: 3, number: 15 },
      { id: 2, number: 20 },
      { id: 4, number: 40 },
      { id: 5, number: 50 },
    ])

    unsubscribe()

    db.exec('INSERT INTO "cAseSENSiTYVE" (number) VALUES (35);')

    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(updatedResults.rows).toEqual([
      { id: 1, number: 10 },
      { id: 3, number: 15 },
      { id: 2, number: 20 },
      { id: 4, number: 40 },
      { id: 5, number: 50 },
    ])
  })

  it('multiple subscribers to same live query', async () => {
    const db = await PGlite.create({ extensions: { live } })
    await db.exec(`CREATE TABLE t (id int primary key, v text);`)

    let _aCalls = 0,
      bCalls = 0
    const cbA = () => {
      _aCalls++
    }
    const cbB = () => {
      bCalls++
    }

    const sub = await db.live.query('SELECT * FROM t ORDER BY id', [], cbA)
    sub.subscribe(cbB)
    await new Promise((r) => setTimeout(r, 100))

    // remove only cbA; cbB is still a subscriber
    await sub.unsubscribe(cbA)
    const bBefore = bCalls

    await db.exec(`INSERT INTO t VALUES (1, 'a');`)
    await new Promise((r) => setTimeout(r, 100))
    expect(bCalls - bBefore).toEqual(1)
    // console.log(`cbB fired ${bCalls - bBefore} time(s) after the INSERT; expected 1`)

    await db.close()
  })
})
