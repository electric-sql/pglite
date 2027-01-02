import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '../dist/index.js'

// Overflows the JavaScript stack inside Postgres's regex compiler.
const CRASH = `'a' ~ '${'('.repeat(20_000)}a${')'.repeat(20_000)}'`
const CRASHED = /^Postgres crashed: /

describe('a crash inside Postgres', () => {
  let db: PGlite

  beforeEach(async () => {
    db = await PGlite.create()
    await db.exec('CREATE TABLE t (id int, ok bool)')
  })

  afterEach(async () => {
    await db.close()
  })

  it('rejects exec', async () => {
    await expect(db.exec(`INSERT INTO t VALUES (1, ${CRASH})`)).rejects.toThrow(
      CRASHED,
    )
  })

  it('rejects query', async () => {
    await expect(
      db.query(`INSERT INTO t VALUES ($1, ${CRASH})`, [1]),
    ).rejects.toThrow(CRASHED)
  })

  it('rejects a transaction, even if the callback ignores the error', async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.query('INSERT INTO t VALUES (1, true)')
        await tx.exec(`INSERT INTO t VALUES (2, ${CRASH})`).catch(() => {})
      }),
    ).rejects.toThrow(CRASHED)
  })

  it('rejects when the backend exits', async () => {
    await expect(db.exec('COPY t FROM STDIN')).rejects.toThrow(CRASHED)
  })

  it('rejects every later query with the same error', async () => {
    const error = await db.exec(`SELECT ${CRASH}`).catch((e) => e)
    expect(error.cause).toBeInstanceOf(RangeError)
    await expect(db.query('SELECT 1')).rejects.toBe(error)
    await expect(db.exec('SELECT 1')).rejects.toBe(error)
  })

  it('does not affect ordinary errors', async () => {
    await expect(db.query('SELECT 1/0')).rejects.toThrow('division by zero')
    expect((await db.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }])
  })
})

it('keeps committed data when reopened after a crash', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pglite-crash-'))
  try {
    const crashed = await PGlite.create(dir)
    await crashed.exec('CREATE TABLE t (id int); INSERT INTO t VALUES (1)')
    await expect(
      crashed.exec(`INSERT INTO t SELECT 2 WHERE ${CRASH}`),
    ).rejects.toThrow(CRASHED)
    await crashed.close()

    const reopened = await PGlite.create(dir)
    expect((await reopened.query('SELECT id FROM t')).rows).toEqual([{ id: 1 }])
    await reopened.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
