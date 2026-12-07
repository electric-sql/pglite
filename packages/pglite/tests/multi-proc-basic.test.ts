import { describe, it } from 'vitest'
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
