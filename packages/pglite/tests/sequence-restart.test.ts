import { describe, it, expect, afterAll } from 'vitest'
import * as fs from 'fs/promises'
import { PGlite } from '../dist/index.js'

// Postgres logs the next 32 values of a sequence in the WAL ahead of use. When
// a data directory is opened without a clean shutdown, recovery replays that
// record and the sequence resumes at the logged value, so a SERIAL column skips
// ahead (1, 34, 67). A checkpoint writes the real position of the sequence to
// its file. `dumpDataDir()` and `clone()` copy the live files, so they have to
// checkpoint first for the copy to continue at last + 1.

const createTable = `CREATE TABLE todo (id SERIAL PRIMARY KEY, task TEXT)`

async function insertId(pg: PGlite): Promise<number> {
  const res = await pg.query<{ id: number }>(
    `INSERT INTO todo (task) VALUES ('t') RETURNING id`,
  )
  return res.rows[0].id
}

describe('serial values across dump, clone and restart', () => {
  const folder = './pgdata-test-sequence-restart'

  afterAll(async () => {
    await fs.rm(folder, { force: true, recursive: true })
  })

  it('continues at last + 1 after dumpDataDir and loadDataDir', async () => {
    const pg1 = await PGlite.create()
    await pg1.exec(createTable)
    expect(await insertId(pg1)).toBe(1)
    expect(await insertId(pg1)).toBe(2)

    const pg2 = await PGlite.create({ loadDataDir: await pg1.dumpDataDir() })
    expect(await insertId(pg2)).toBe(3)

    // the source keeps working and keeps its own sequence
    expect(await insertId(pg1)).toBe(3)

    await pg2.close()
    await pg1.close()
  })

  it('continues at last + 1 after clone()', async () => {
    const pg1 = await PGlite.create()
    await pg1.exec(createTable)
    expect(await insertId(pg1)).toBe(1)
    expect(await insertId(pg1)).toBe(2)

    const pg2 = await pg1.clone()
    expect(await insertId(pg2)).toBe(3)

    await pg2.close()
    await pg1.close()
  })

  it('clone(false) skips the checkpoint, so the sequence may jump ahead', async () => {
    const pg1 = await PGlite.create()
    await pg1.exec(createTable)
    expect(await insertId(pg1)).toBe(1)
    expect(await insertId(pg1)).toBe(2)

    const pg2 = await pg1.clone(false)
    // crash recovery replays the values logged ahead of use
    expect(await insertId(pg2)).toBeGreaterThan(3)

    // the source is unaffected
    expect(await insertId(pg1)).toBe(3)

    await pg2.close()
    await pg1.close()
  })

  it('dumpDataDir(undefined, false) skips the checkpoint, so the sequence may jump ahead', async () => {
    const pg1 = await PGlite.create()
    await pg1.exec(createTable)
    expect(await insertId(pg1)).toBe(1)
    expect(await insertId(pg1)).toBe(2)

    const pg2 = await PGlite.create({
      loadDataDir: await pg1.dumpDataDir(undefined, false),
    })
    // crash recovery replays the values logged ahead of use
    expect(await insertId(pg2)).toBeGreaterThan(3)

    // the source is unaffected
    expect(await insertId(pg1)).toBe(3)

    await pg2.close()
    await pg1.close()
  })

  it('dumpDataDir() while a transaction is open does not abort it', async () => {
    const pg1 = await PGlite.create()
    await pg1.exec(createTable)

    await pg1.transaction(async (tx) => {
      await tx.query(`INSERT INTO todo (task) VALUES ('a')`)
      await pg1.dumpDataDir()
      await tx.query(`INSERT INTO todo (task) VALUES ('b')`)
    })

    const res = await pg1.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM todo`,
    )
    expect(res.rows[0].n).toBe(2)

    await pg1.close()
  })

  it('continues at last + 1 after close() on a persistent database', async () => {
    await fs.rm(folder, { force: true, recursive: true })
    const pg1 = await PGlite.create(folder)
    await pg1.exec(createTable)
    expect(await insertId(pg1)).toBe(1)
    await pg1.close()

    const pg2 = await PGlite.create(folder)
    expect(await insertId(pg2)).toBe(2)
    await pg2.close()
  })
})
