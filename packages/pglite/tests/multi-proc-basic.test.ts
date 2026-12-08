import { describe, expect, it } from 'vitest'
import { testEsmCjsAndDTC } from './test-utils.ts'

it('exec', async () => {
  const { PGlite } = await import('../dist/index.js')
  const postmaster = await PGlite.createPostmaster({
    debug: 5,
  })
  const db = await postmaster.createSession()
  const result = await db.exec(`
  CREATE TABLE IF NOT EXISTS test (
    id SERIAL PRIMARY KEY,
    name TEXT
  );
  INSERT INTO test (name) VALUES ('test');
  SELECT * FROM test;  
`)
  console.log(result)
  await postmaster.close()
})

it('exec two dbs', async () => {
  const { PGlite } = await import('../dist/index.js')
  const postmaster = await PGlite.createPostmaster({
    debug: 5,
  })
  const db1 = await postmaster.createSession()
  const db2 = await postmaster.createSession()
  const result_db1 = await db1.exec(`
  CREATE TABLE IF NOT EXISTS test (
    id SERIAL PRIMARY KEY,
    name TEXT
  );
  INSERT INTO test (name) VALUES ('test');
  SELECT COUNT(*) FROM test;  
`)

  const result_db2 = await db2.exec(`
  CREATE TABLE IF NOT EXISTS test (
    id SERIAL PRIMARY KEY,
    name TEXT
  );
  INSERT INTO test (name) VALUES ('test');
  SELECT COUNT(*) FROM test;  
`)

  console.log(result_db1[0].rows[0], result_db2[0].rows[0])
  await postmaster.close()
})

it('exec two dbs', async () => {
  const { PGlite } = await import('../dist/index.js')
  const postmaster = await PGlite.createPostmaster({
    debug: 5,
  })
  const db1 = await postmaster.createSession()
  const db2 = await postmaster.createSession()
  const _tran_db1 = await db1.exec(`BEGIN`)
  const result_db1 = await db1.exec(`
  CREATE TABLE IF NOT EXISTS test (
    id SERIAL PRIMARY KEY,
    name TEXT
  );
  INSERT INTO test (name) VALUES ('test');
  SELECT COUNT(*) FROM test;  
`)
  const _commit_db1 = await db1.exec(`COMMIT`)
  const _tran_db2 = await db1.exec(`BEGIN`)
  const result_db2 = await db2.exec(`
  CREATE TABLE IF NOT EXISTS test (
    id SERIAL PRIMARY KEY,
    name TEXT
  );
  INSERT INTO test (name) VALUES ('test');
  SELECT COUNT(*) FROM test;  
`)

  const _commit_db2 = await db2.exec(`COMMIT`)

  const db3 = await postmaster.createSession()
  const count_db3 = await db3.exec('SELECT COUNT(*) FROM test;')

  console.log(result_db1[0].rows[0], result_db2[0].rows[0], count_db3)
  await postmaster.close()
})

// An ERROR does a siglongjmp() to the sigsetjmp() of PostgresMain()
// (postgres.c): the backend aborts the transaction and goes on reading
// queries, the session and the server stay usable.
it('error recovery (main longjmp)', async () => {
  const { PGlite } = await import('../dist/index.js')
  const postmaster = await PGlite.createPostmaster()
  const db1 = await postmaster.createSession()
  const db2 = await postmaster.createSession()

  // errors raised at different depths: executor, parser, catalog lookup
  await expect(db1.query('SELECT 1/0')).rejects.toThrow('division by zero')
  await expect(db1.query('SELEC 1')).rejects.toThrow('syntax error')
  // raised inside an extension (plpgsql.so), caught in the main module
  await expect(
    db1.exec(`DO $$ BEGIN RAISE EXCEPTION 'boom'; END $$`),
  ).rejects.toThrow('boom')
  await expect(db1.query('SELECT * FROM no_such_table')).rejects.toThrow(
    'does not exist',
  )

  // the same backend still answers
  const after = await db1.query<{ v: number }>('SELECT 41 + 1 AS v')
  expect(after.rows[0].v).toBe(42)

  // an error inside a transaction aborts it; the work is rolled back
  await db1.exec('CREATE TABLE longjmp_test (id int PRIMARY KEY)')
  await db1.exec('BEGIN')
  await db1.exec('INSERT INTO longjmp_test VALUES (1)')
  await expect(db1.exec('INSERT INTO longjmp_test VALUES (1)')).rejects.toThrow(
    'duplicate key',
  )
  await expect(db1.query('SELECT 1')).rejects.toThrow(
    'current transaction is aborted',
  )
  await db1.exec('ROLLBACK')
  const count = await db1.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM longjmp_test',
  )
  expect(count.rows[0].n).toBe(0)

  // many errors in a row
  for (let i = 0; i < 20; i++) {
    await expect(db1.query('SELECT 1/0')).rejects.toThrow('division by zero')
  }
  await db1.exec('INSERT INTO longjmp_test VALUES (1)')

  // the other session was not disturbed and sees the committed row
  const other = await db2.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM longjmp_test',
  )
  expect(other.rows[0].n).toBe(1)

  await postmaster.close()
})

// A backend that dies takes nothing else with it for good: the postmaster
// stops the other processes, runs crash recovery and accepts connections
// again. Recovery is where the startup process asks whether the postmaster
// is alive (the postmaster death pipe), once per WAL record replayed.
it('crash of a backend: the server recovers', async () => {
  const { PGlite } = await import('../dist/index.js')
  const postmaster = await PGlite.createPostmaster()
  try {
    const victim = await postmaster.createSession()
    const bystander = await postmaster.createSession()
    await bystander.exec(`
      CREATE TABLE crash_t (v INT);
      INSERT INTO crash_t VALUES (1), (2), (3);
    `)

    // unbounded recursion overflows the JS stack, which kills the backend
    await Promise.race([
      victim
        .exec(
          `CREATE FUNCTION crash_me() RETURNS int LANGUAGE sql AS 'SELECT crash_me()'; SELECT crash_me()`,
        )
        .catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ])

    // the server, after its crash recovery
    const deadline = Date.now() + 30_000
    let n: number | undefined
    let lastError: unknown
    while (n === undefined && Date.now() < deadline) {
      try {
        const db = await postmaster.createSession()
        const res = await db.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM crash_t',
        )
        n = res.rows[0].n
      } catch (e) {
        // not accepting connections yet (recovery)
        lastError = e
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
    expect(n, `the server did not come back: ${lastError}`).toBe(3)
  } finally {
    await postmaster.close().catch(() => {})
  }
}, 120_000)

await testEsmCjsAndDTC(async (importType) => {
  const { PGlite } =
    importType === 'esm'
      ? await import('../dist/index.js')
      : ((await import(
          '../dist/index.cjs'
        )) as unknown as typeof import('../dist/index.js'))

  describe(`basic`, () => {
    it('exec', async () => {
      const db = await PGlite.create({
        debug: 5,
      })
      await db.exec(`
      CREATE TABLE IF NOT EXISTS test (
        id SERIAL PRIMARY KEY,
        name TEXT
      );
    `)
    })
  })
})
