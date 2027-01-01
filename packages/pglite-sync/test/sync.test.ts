import { ChangeMessage, Offset, ShapeStreamOptions } from '@electric-sql/client'
import { MultiShapeMessages } from '@electric-sql/experimental'
import { PGlite, PGliteInterfaceExtensions } from '@electric-sql/pglite'
import { Mock, beforeEach, describe, expect, it, vi } from 'vitest'
import { electricSync, type InitialInsertMethod } from '../src/index.js'
import { MultiShapeStream } from '@electric-sql/experimental'

type MultiShapeMessage = MultiShapeMessages<any>

vi.mock('@electric-sql/experimental', async (importOriginal) => {
  const mod =
    await importOriginal<typeof import('@electric-sql/experimental')>()
  const MultiShapeStream = vi.fn(() => ({
    subscribe: vi.fn(),
    unsubscribeAll: vi.fn(),
    isUpToDate: true,
    shapes: {},
  }))
  return { ...mod, MultiShapeStream }
})

describe('pglite-sync', () => {
  let pg: PGlite &
    PGliteInterfaceExtensions<{ electric: ReturnType<typeof electricSync> }>

  const MockMultiShapeStream = MultiShapeStream as unknown as Mock

  beforeEach(async () => {
    pg = await PGlite.create({
      extensions: {
        electric: electricSync({ debug: false }),
      },
    })
    await pg.exec(`
      CREATE TABLE IF NOT EXISTS todo (
        id SERIAL PRIMARY KEY,
        task TEXT,
        done BOOLEAN
      );
    `)
    await pg.exec(`TRUNCATE todo;`)
  })

  it('passes onError through to MultiShapeStream.subscribe', async () => {
    const subscribe = vi.fn().mockReturnValue(() => {})
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe,
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        todos: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const onError = vi.fn()

    await pg.electric.syncShapesToTables({
      shapes: {
        todos: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'todo' },
          },
          table: 'todo',
          primaryKey: ['id'],
        },
      },
      key: null,
      onError,
    })

    expect(subscribe).toHaveBeenCalled()
    const [, passedOnError] = subscribe.mock.calls[0]
    expect(passedOnError).toBe(onError)
  })

  it('handles inserts/updates/deletes', async () => {
    let feedMessage: (
      lsn: number,
      message: MultiShapeMessage,
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessage = (lsn, message) =>
            cb([
              message,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: null,
    })

    // insert
    await feedMessage(0, {
      headers: { operation: 'insert', lsn: '0' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task1',
        done: false,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM todo;`).rows).toEqual([
      {
        id: 1,
        task: 'task1',
        done: false,
      },
    ])

    // update
    await feedMessage(1, {
      headers: { operation: 'update', lsn: '1' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task2',
        done: true,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM todo;`).rows).toEqual([
      {
        id: 1,
        task: 'task2',
        done: true,
      },
    ])

    // delete
    await feedMessage(2, {
      headers: { operation: 'delete', lsn: '2' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task2',
        done: true,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM todo;`).rows).toEqual([])

    shape.unsubscribe()
  })

  it('syncs move-in messages that have no lsn', async () => {
    let feedMessage: (
      lsn: number,
      message: MultiShapeMessage,
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessage = (lsn, message) =>
            cb([
              message,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: null,
    })

    // initial sync, commits past lsn 0
    await feedMessage(5, {
      headers: { operation: 'insert', lsn: '5' },
      key: 'id1',
      value: { id: 1, task: 'task1', done: false },
      shape: 'shape',
    })

    // move-in has no lsn (defaults to 0), must not be skipped as already seen
    await feedMessage(6, {
      headers: { operation: 'insert', is_move_in: true },
      key: 'id2',
      value: { id: 2, task: 'task2', done: false },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT * FROM todo ORDER BY id;`).rows).toEqual([
      { id: 1, task: 'task1', done: false },
      { id: 2, task: 'task2', done: false },
    ])

    shape.unsubscribe()
  })

  it('upserts move-in messages that overlap with existing rows', async () => {
    let feedMessage: (
      lsn: number,
      message: MultiShapeMessage,
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessage = (lsn, message) =>
            cb([
              message,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: null,
    })

    // initial sync
    await feedMessage(5, {
      headers: { operation: 'insert', lsn: '5' },
      key: 'id1',
      value: { id: 1, task: 'task1', done: false },
      shape: 'shape',
    })

    // move-in with an existing key must upsert, not error on duplicate key
    await feedMessage(6, {
      headers: { operation: 'insert', is_move_in: true },
      key: 'id1',
      value: { id: 1, task: 'task1-updated', done: true },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT * FROM todo;`).rows).toEqual([
      { id: 1, task: 'task1-updated', done: true },
    ])

    shape.unsubscribe()
  })

  it('performs operations within a transaction', async () => {
    let feedMessages: (
      lsn: number,
      messages: MultiShapeMessage[],
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (lsn, messages) =>
            cb([
              ...messages,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: null,
    })

    const numInserts = 10000
    const numBatches = 5
    for (let i = 0; i < numBatches; i++) {
      const numBatchInserts = numInserts / numBatches
      feedMessages(
        i,
        Array.from({ length: numBatchInserts }, (_, idx) => {
          const itemIdx = i * numBatchInserts + idx
          return {
            headers: { operation: 'insert', lsn: i.toString() },
            key: `id${itemIdx}`,
            value: {
              id: itemIdx,
              task: `task${itemIdx}`,
              done: false,
            },
            shape: 'shape',
          }
        }),
      )
    }

    // let timeToProcessMicrotask = Infinity
    // const startTime = performance.now()
    // Promise.resolve().then(() => {
    //   timeToProcessMicrotask = performance.now() - startTime
    // })

    let numItemsInserted = 0
    await vi.waitUntil(async () => {
      numItemsInserted =
        (
          await pg.sql<{
            count: number
          }>`SELECT COUNT(*) as count FROM todo;`
        ).rows[0]?.['count'] ?? 0

      return numItemsInserted > 0
    })

    // should have exact number of inserts added transactionally
    expect(numItemsInserted).toBe(numInserts)

    // should have processed microtask within few ms, not blocking main loop
    // expect(timeToProcessMicrotask).toBeLessThan(15) // TODO: flaky on CI

    await shape.unsubscribe()
  })

  it('persists shape stream state and automatically resumes', async () => {
    let feedMessages: (
      lsn: number,
      messages: MultiShapeMessage[],
    ) => Promise<void> = async (_) => {}
    const shapeStreamInits = vi.fn()
    let mockShapeId: string | void = undefined
    MockMultiShapeStream.mockImplementation((initOpts: ShapeStreamOptions) => {
      shapeStreamInits(initOpts)
      return {
        subscribe: vi.fn(
          (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
            feedMessages = (lsn, messages) => {
              mockShapeId ??= Math.random() + ''
              return cb([
                ...messages,
                {
                  shape: 'shape',
                  headers: {
                    control: 'up-to-date',
                    global_last_seen_lsn: lsn.toString(),
                  },
                },
              ])
            }
          },
        ),
        unsubscribeAll: vi.fn(),
        isUpToDate: true,
        shapes: {
          shape: {
            subscribe: vi.fn(),
            unsubscribeAll: vi.fn(),
          },
        },
      }
    })

    let totalRowCount = 0
    const numInserts = 3 //100
    const shapeIds: string[] = []

    const numResumes = 3
    for (let i = 0; i < numResumes; i++) {
      const shape = await pg.electric.syncShapeToTable({
        shape: {
          url: 'http://localhost:3000/v1/shape',
          params: { table: 'todo' },
        },
        table: 'todo',
        primaryKey: ['id'],
        shapeKey: 'foo',
      })

      await feedMessages(
        i,
        Array.from({ length: numInserts }, (_, idx) => ({
          headers: {
            operation: 'insert',
            lsn: i.toString(),
          },
          key: `id${i * numInserts + idx}`,
          value: {
            id: i * numInserts + idx,
            task: `task${idx}`,
            done: false,
          },
          shape: 'shape',
        })),
      )

      await vi.waitUntil(async () => {
        const result = await pg.sql<{
          count: number
        }>`SELECT COUNT(*) as count FROM todo;`

        if (result.rows[0]?.count > totalRowCount) {
          totalRowCount = result.rows[0].count
          return true
        }
        return false
      })
      shapeIds.push(mockShapeId!)

      expect(shapeStreamInits).toHaveBeenCalledTimes(i + 1)
      if (i === 0) {
        expect(shapeStreamInits.mock.calls[i][0]).not.toHaveProperty('shapeId')
        expect(shapeStreamInits.mock.calls[i][0]).not.toHaveProperty('offset')
      }

      shape.unsubscribe()
    }
  })

  it('clears and restarts persisted shape stream state on refetch', async () => {
    let feedMessages: (messages: MultiShapeMessage[]) => Promise<void> = async (
      _,
    ) => {}
    const shapeStreamInits = vi.fn()
    let mockShapeId: string | void = undefined
    MockMultiShapeStream.mockImplementation((initOpts: ShapeStreamOptions) => {
      shapeStreamInits(initOpts)
      return {
        subscribe: vi.fn(
          (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
            feedMessages = (messages) => {
              mockShapeId ??= Math.random() + ''
              if (messages.find((m) => m.headers.control === 'must-refetch')) {
                mockShapeId = undefined
              }

              return cb([
                ...messages,
                {
                  shape: 'shape',
                  headers: {
                    control: 'up-to-date',
                    global_last_seen_lsn: '0',
                  },
                },
              ])
            }
          },
        ),
        unsubscribeAll: vi.fn(),
        isUpToDate: true,
        shapes: {
          shape: {
            subscribe: vi.fn(),
            unsubscribeAll: vi.fn(),
          },
        },
      }
    })

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: 'foo',
    })

    const numInserts = 100
    await feedMessages([
      {
        headers: { operation: 'insert' },
        key: `id${numInserts}`,
        value: {
          id: numInserts,
          task: `task`,
          done: false,
        },
        shape: 'shape',
      },
      { headers: { control: 'must-refetch' }, shape: 'shape' },
      {
        headers: { operation: 'insert' },
        key: `id21`,
        value: {
          id: 21,
          task: `task`,
          done: false,
        },
        shape: 'shape',
      },
    ])

    const result = await pg.query(`SELECT * FROM todo;`)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toEqual({
      id: 21,
      done: false,
      task: 'task',
    })

    shape.unsubscribe()

    // resuming should
    const resumedShape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: 'foo',
    })
    resumedShape.unsubscribe()

    expect(shapeStreamInits).toHaveBeenCalledTimes(2)

    expect(shapeStreamInits.mock.calls[1][0]).not.toHaveProperty('shapeId')
    expect(shapeStreamInits.mock.calls[1][0]).not.toHaveProperty('offset')
  })

  it('uses the specified metadata schema for subscription metadata', async () => {
    const metadataSchema = 'foobar'
    const db = await PGlite.create({
      extensions: {
        electric: electricSync({
          metadataSchema,
        }),
      },
    })
    await db.electric.initMetadataTables()

    const result = await db.query(
      `SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1`,
      [metadataSchema],
    )
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toEqual({ schema_name: metadataSchema })
  })

  it('forbids multiple subscriptions to the same table', async () => {
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const table = 'foo'
    const altTable = 'bar'

    const shape1 = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: table,
      primaryKey: ['id'],
      shapeKey: null,
    })

    // should throw if syncing more shapes into same table
    await expect(
      async () =>
        await pg.electric.syncShapeToTable({
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'todo_alt' },
          },
          table: table,
          primaryKey: ['id'],
          shapeKey: null,
        }),
    ).rejects.toThrowError(`Already syncing shape for table ${table}`)

    // should be able to sync shape into other table
    const altShape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'bar' },
      },
      table: altTable,
      primaryKey: ['id'],
      shapeKey: null,
    })
    altShape.unsubscribe()

    // should be able to sync different shape if previous is unsubscribed
    // (and we assume data has been cleaned up?)
    shape1.unsubscribe()

    const shape2 = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo_alt' },
      },
      table: table,
      primaryKey: ['id'],
      shapeKey: null,
    })
    shape2.unsubscribe()
  })

  it('handles an update message with no columns to update', async () => {
    let feedMessage: (message: MultiShapeMessage) => Promise<void> = async (
      _,
    ) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessage = (message) =>
            cb([
              message,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      shapeKey: null,
    })

    // insert
    await feedMessage({
      headers: { operation: 'insert' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task1',
        done: false,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM todo;`).rows).toEqual([
      {
        id: 1,
        task: 'task1',
        done: false,
      },
    ])

    // update with no columns to update
    await feedMessage({
      headers: { operation: 'update' },
      key: 'id1',
      value: {
        id: 1,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM todo;`).rows).toEqual([
      {
        id: 1,
        task: 'task1',
        done: false,
      },
    ])

    shape.unsubscribe()
  })

  it('sets the syncing flag to true when syncing begins', async () => {
    let feedMessage: (message: MultiShapeMessage) => Promise<void> = async (
      _,
    ) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessage = (message) =>
            cb([
              message,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    await pg.exec(`
      CREATE TABLE test_syncing (
        id TEXT PRIMARY KEY,
        value TEXT,
        is_syncing BOOLEAN
      );

      CREATE OR REPLACE FUNCTION check_syncing()
      RETURNS TRIGGER AS $$
      DECLARE
        is_syncing BOOLEAN;
      BEGIN
        is_syncing := COALESCE(current_setting('electric.syncing', true)::boolean, false);
        IF is_syncing THEN
          NEW.is_syncing := TRUE;
        ELSE
          NEW.is_syncing := FALSE;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER test_syncing_trigger
      BEFORE INSERT ON test_syncing
      FOR EACH ROW EXECUTE FUNCTION check_syncing();
    `)

    // Check the flag is not set outside of a sync
    const result0 =
      await pg.sql`SELECT current_setting('electric.syncing', true)`
    expect(result0.rows[0]).toEqual({ current_setting: null }) // not set yet as syncShapeToTable hasn't been called

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'test_syncing' },
      },
      table: 'test_syncing',
      primaryKey: ['id'],
      shapeKey: null,
    })

    await feedMessage({
      headers: { operation: 'insert' },
      key: 'id1',
      value: {
        id: 'id1',
        value: 'test value',
      },
      shape: 'shape',
    })

    // Check the flag is set during a sync
    const result = await pg.sql`SELECT * FROM test_syncing WHERE id = 'id1'`
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toEqual({
      id: 'id1',
      value: 'test value',
      is_syncing: true,
    })

    // Check the flag is not set outside of a sync
    const result2 =
      await pg.sql`SELECT current_setting('electric.syncing', true)`
    expect(result2.rows[0]).toEqual({ current_setting: 'false' })

    shape.unsubscribe()
  })

  it('uses COPY FROM for initial batch of inserts', async () => {
    let feedMessages: (messages: MultiShapeMessage[]) => Promise<void> = async (
      _,
    ) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (messages) =>
            cb([
              ...messages,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      initialInsertMethod: 'csv',
      shapeKey: null,
    })

    // Create a batch of insert messages followed by an update
    const numInserts = 1000
    const messages: MultiShapeMessage[] = [
      ...Array.from(
        { length: numInserts },
        (_, idx) =>
          ({
            headers: { operation: 'insert' as const },
            key: `id${idx}`,
            value: {
              id: idx,
              task: `task${idx}`,
              done: idx % 2 === 0,
            },
            shape: 'shape',
          }) as MultiShapeMessage,
      ),
      {
        headers: { operation: 'update' as const },
        key: `id0`,
        value: {
          id: 0,
          task: 'updated task',
          done: true,
        },
        shape: 'shape',
      },
    ]

    await feedMessages(messages)

    // Wait for all inserts to complete
    await vi.waitUntil(async () => {
      const result = await pg.sql<{ count: number }>`
        SELECT COUNT(*) as count FROM todo;
      `
      return result.rows[0].count === numInserts
    })

    // Verify the data was inserted correctly
    const result = await pg.sql`
      SELECT * FROM todo ORDER BY id LIMIT 5;
    `
    expect(result.rows).toEqual([
      { id: 0, task: 'updated task', done: true },
      { id: 1, task: 'task1', done: false },
      { id: 2, task: 'task2', done: true },
      { id: 3, task: 'task3', done: false },
      { id: 4, task: 'task4', done: true },
    ])

    // Verify total count
    const countResult = await pg.sql<{ count: number }>`
      SELECT COUNT(*) as count FROM todo;
    `
    expect(countResult.rows[0].count).toBe(numInserts)

    shape.unsubscribe()
  })

  it('handles special characters in COPY FROM data', async () => {
    let feedMessages: (messages: MultiShapeMessage[]) => Promise<void> = async (
      _,
    ) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (messages) =>
            cb([
              ...messages,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      initialInsertMethod: 'csv',
      shapeKey: null,
    })

    const specialCharMessages: MultiShapeMessage[] = [
      {
        headers: { operation: 'insert' },
        key: 'id1',
        value: {
          id: 1,
          task: 'task with, comma',
          done: false,
        },
        shape: 'shape',
      },
      {
        headers: { operation: 'insert' },
        key: 'id2',
        value: {
          id: 2,
          task: 'task with "quotes"',
          done: true,
        },
        shape: 'shape',
      },
      {
        headers: { operation: 'insert' },
        key: 'id3',
        value: {
          id: 3,
          task: 'task with\nnewline',
          done: false,
        },
        shape: 'shape',
      },
    ]

    await feedMessages(specialCharMessages)

    // Wait for inserts to complete
    await vi.waitUntil(async () => {
      const result = await pg.sql<{ count: number }>`
        SELECT COUNT(*) as count FROM todo;
      `
      return result.rows[0].count === specialCharMessages.length
    })

    // Verify the data was inserted correctly with special characters preserved
    const result = await pg.sql`
      SELECT * FROM todo ORDER BY id;
    `
    expect(result.rows).toEqual([
      { id: 1, task: 'task with, comma', done: false },
      { id: 2, task: 'task with "quotes"', done: true },
      { id: 3, task: 'task with\nnewline', done: false },
    ])

    shape.unsubscribe()
  })

  it('calls onInitialSync callback after initial sync', async () => {
    let feedMessages: (
      lsn: number,
      messages: MultiShapeMessage[],
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (lsn, messages) =>
            cb([
              ...messages,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const onInitialSync = vi.fn(() => {
      console.log('onInitialSync')
    })
    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'todo' },
      },
      table: 'todo',
      primaryKey: ['id'],
      onInitialSync,
      shapeKey: null,
    })

    // Send some initial data
    await feedMessages(0, [
      {
        headers: { operation: 'insert', lsn: '0' },
        key: 'id1',
        value: {
          id: 1,
          task: 'task1',
          done: false,
        },
        shape: 'shape',
      },
      {
        headers: { operation: 'insert', lsn: '0' },
        key: 'id2',
        value: {
          id: 2,
          task: 'task2',
          done: true,
        },
        shape: 'shape',
      },
    ])

    // Verify callback was called once
    expect(onInitialSync).toHaveBeenCalledTimes(1)

    // Send more data - callback should not be called again
    await feedMessages(1, [
      {
        headers: { operation: 'insert', lsn: '1' },
        key: 'id3',
        value: {
          id: 3,
          task: 'task3',
          done: false,
        },
        shape: 'shape',
      },
    ])

    // Verify callback was still only called once
    expect(onInitialSync).toHaveBeenCalledTimes(1)

    // Verify all data was inserted
    expect(
      (await pg.sql<{ count: number }>`SELECT COUNT(*) as count FROM todo;`)
        .rows[0].count,
    ).toBe(3)

    shape.unsubscribe()
  })

  it('syncs multiple shapes to multiple tables simultaneously', async () => {
    // Create a second table for testing multi-shape sync
    await pg.exec(`
      CREATE TABLE IF NOT EXISTS project (
        id SERIAL PRIMARY KEY,
        name TEXT,
        active BOOLEAN
      );
    `)
    await pg.exec(`TRUNCATE project;`)

    // Setup mock for MultiShapeStream with two shapes
    let feedMessages: (
      lsn: number,
      messages: MultiShapeMessage[],
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (lsn, messages) =>
            cb([
              ...messages,
              {
                shape: 'todo_shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
              {
                shape: 'project_shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        todo_shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
        project_shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    // Set up sync for both tables
    const onInitialSync = vi.fn()
    const syncResult = await pg.electric.syncShapesToTables({
      key: 'multi_sync_test',
      shapes: {
        todo_shape: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'todo' },
          },
          table: 'todo',
          primaryKey: ['id'],
        },
        project_shape: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'project' },
          },
          table: 'project',
          primaryKey: ['id'],
        },
      },
      onInitialSync,
    })

    // Send data for both shapes in a single batch
    await feedMessages(0, [
      // Todo table inserts
      {
        headers: { operation: 'insert', lsn: '0' },
        key: 'id1',
        value: {
          id: 1,
          task: 'task1',
          done: false,
        },
        shape: 'todo_shape',
      },
      {
        headers: { operation: 'insert', lsn: '0' },
        key: 'id2',
        value: {
          id: 2,
          task: 'task2',
          done: true,
        },
        shape: 'todo_shape',
      },
      // Project table inserts
      {
        headers: { operation: 'insert', lsn: '0' },
        key: 'id1',
        value: {
          id: 1,
          name: 'Project 1',
          active: true,
        },
        shape: 'project_shape',
      },
      {
        headers: { operation: 'insert', lsn: '0' },
        key: 'id2',
        value: {
          id: 2,
          name: 'Project 2',
          active: false,
        },
        shape: 'project_shape',
      },
    ])

    // Verify data was inserted into both tables
    const todoResult = await pg.sql`SELECT * FROM todo ORDER BY id;`
    expect(todoResult.rows).toEqual([
      { id: 1, task: 'task1', done: false },
      { id: 2, task: 'task2', done: true },
    ])

    const projectResult = await pg.sql`SELECT * FROM project ORDER BY id;`
    expect(projectResult.rows).toEqual([
      { id: 1, name: 'Project 1', active: true },
      { id: 2, name: 'Project 2', active: false },
    ])

    // Verify onInitialSync was called
    expect(onInitialSync).toHaveBeenCalledTimes(1)

    // Test updates across both tables
    await feedMessages(1, [
      // Update todo
      {
        headers: { operation: 'update', lsn: '1' },
        key: 'id1',
        value: {
          id: 1,
          task: 'Updated task 1',
          done: true,
        },
        shape: 'todo_shape',
      },
      // Update project
      {
        headers: { operation: 'update', lsn: '1' },
        key: 'id2',
        value: {
          id: 2,
          name: 'Updated Project 2',
          active: true,
        },
        shape: 'project_shape',
      },
    ])

    // Verify updates were applied to both tables
    const updatedTodoResult = await pg.sql`SELECT * FROM todo WHERE id = 1;`
    expect(updatedTodoResult.rows[0]).toEqual({
      id: 1,
      task: 'Updated task 1',
      done: true,
    })

    const updatedProjectResult =
      await pg.sql`SELECT * FROM project WHERE id = 2;`
    expect(updatedProjectResult.rows[0]).toEqual({
      id: 2,
      name: 'Updated Project 2',
      active: true,
    })

    // Test deletes across both tables
    await feedMessages(2, [
      {
        headers: { operation: 'delete', lsn: '2' },
        key: 'id2',
        shape: 'todo_shape',
        value: { id: 2 },
      },
      {
        headers: { operation: 'delete', lsn: '2' },
        key: 'id1',
        shape: 'project_shape',
        value: { id: 1 },
      },
    ])

    // Verify deletes were applied to both tables
    const todoCountAfterDelete = await pg.sql<{ count: number }>`
      SELECT COUNT(*) as count FROM todo;
    `
    expect(todoCountAfterDelete.rows[0].count).toBe(1)

    const projectCountAfterDelete = await pg.sql<{ count: number }>`
      SELECT COUNT(*) as count FROM project;
    `
    expect(projectCountAfterDelete.rows[0].count).toBe(1)

    // Cleanup
    syncResult.unsubscribe()
  })

  it('handles transactions across multiple tables with syncShapesToTables', async () => {
    // Create a second table for testing multi-shape sync
    await pg.exec(`
      CREATE TABLE IF NOT EXISTS project (
        id SERIAL PRIMARY KEY,
        name TEXT,
        active BOOLEAN
      );
    `)
    await pg.exec(`TRUNCATE project;`)

    // Setup mock for MultiShapeStream with two shapes and LSN tracking
    let feedMessages: (
      lsn: number,
      messages: MultiShapeMessage[],
    ) => Promise<void> = async (_lsn, _messages) => {}

    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (lsn, messages) =>
            cb([
              ...messages.map((msg) => {
                if ('headers' in msg && 'operation' in msg.headers) {
                  return {
                    ...msg,
                    headers: {
                      ...msg.headers,
                      lsn: lsn.toString(),
                    },
                  } as MultiShapeMessage
                }
                return msg
              }),
              {
                shape: 'todo_shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              } as MultiShapeMessage,
              {
                shape: 'project_shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              } as MultiShapeMessage,
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        todo_shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
        project_shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    // Set up sync for both tables
    const syncResult = await pg.electric.syncShapesToTables({
      key: 'transaction_test',
      shapes: {
        todo_shape: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'todo' },
          },
          table: 'todo',
          primaryKey: ['id'],
        },
        project_shape: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'project' },
          },
          table: 'project',
          primaryKey: ['id'],
        },
      },
    })

    // Send initial data with LSN 1
    await feedMessages(1, [
      {
        headers: { operation: 'insert' },
        key: 'id1',
        value: {
          id: 1,
          task: 'Initial task',
          done: false,
        },
        shape: 'todo_shape',
      },
      {
        headers: { operation: 'insert' },
        key: 'id1',
        value: {
          id: 1,
          name: 'Initial project',
          active: true,
        },
        shape: 'project_shape',
      },
    ])

    // Verify initial data was inserted
    const initialTodoCount = await pg.sql<{
      count: number
    }>`SELECT COUNT(*) as count FROM todo;`
    expect(initialTodoCount.rows[0].count).toBe(1)

    const initialProjectCount = await pg.sql<{
      count: number
    }>`SELECT COUNT(*) as count FROM project;`
    expect(initialProjectCount.rows[0].count).toBe(1)

    // Simulate a transaction with LSN 2 that updates both tables
    await feedMessages(2, [
      {
        headers: { operation: 'update' },
        key: 'id1',
        value: {
          id: 1,
          task: 'Updated in transaction',
          done: true,
        },
        shape: 'todo_shape',
      },
      {
        headers: { operation: 'update' },
        key: 'id1',
        value: {
          id: 1,
          name: 'Updated in transaction',
          active: false,
        },
        shape: 'project_shape',
      },
    ])

    // Verify both updates were applied
    const todoResult = await pg.sql`SELECT * FROM todo WHERE id = 1;`
    expect(todoResult.rows[0]).toEqual({
      id: 1,
      task: 'Updated in transaction',
      done: true,
    })

    const projectResult = await pg.sql`SELECT * FROM project WHERE id = 1;`
    expect(projectResult.rows[0]).toEqual({
      id: 1,
      name: 'Updated in transaction',
      active: false,
    })

    // Cleanup
    syncResult.unsubscribe()
  })

  it('handles must-refetch control message across multiple tables', async () => {
    // Create a second table for testing multi-shape sync
    await pg.exec(`
      CREATE TABLE IF NOT EXISTS project (
        id SERIAL PRIMARY KEY,
        name TEXT,
        active BOOLEAN
      );
    `)
    await pg.exec(`TRUNCATE project;`)

    // Setup mock for MultiShapeStream with refetch handling
    let feedMessages: (messages: MultiShapeMessage[]) => Promise<void> = async (
      _,
    ) => {}
    let mockShapeId: string | void = undefined

    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (messages) => {
            mockShapeId ??= Math.random() + ''
            if (messages.find((m) => m.headers.control === 'must-refetch')) {
              mockShapeId = undefined
            }

            return cb([
              ...messages,
              {
                shape: 'todo_shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              } as MultiShapeMessage,
              {
                shape: 'project_shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              } as MultiShapeMessage,
            ])
          }
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        todo_shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
        project_shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    // Set up sync for both tables
    const syncResult = await pg.electric.syncShapesToTables({
      key: 'refetch_test',
      shapes: {
        todo_shape: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'todo' },
          },
          table: 'todo',
          primaryKey: ['id'],
        },
        project_shape: {
          shape: {
            url: 'http://localhost:3000/v1/shape',
            params: { table: 'project' },
          },
          table: 'project',
          primaryKey: ['id'],
        },
      },
    })

    // Insert initial data
    await feedMessages([
      {
        headers: { operation: 'insert' },
        key: 'id1',
        value: {
          id: 1,
          task: 'Initial task',
          done: false,
        },
        shape: 'todo_shape',
      },
      {
        headers: { operation: 'insert' },
        key: 'id1',
        value: {
          id: 1,
          name: 'Initial project',
          active: true,
        },
        shape: 'project_shape',
      },
    ])

    // Verify initial data was inserted
    const refetchTodoCount = await pg.sql<{
      count: number
    }>`SELECT COUNT(*) as count FROM todo;`
    expect(refetchTodoCount.rows[0].count).toBe(1)

    const refetchProjectCount = await pg.sql<{
      count: number
    }>`SELECT COUNT(*) as count FROM project;`
    expect(refetchProjectCount.rows[0].count).toBe(1)

    // Send must-refetch control message and new data
    await feedMessages([
      { headers: { control: 'must-refetch' }, shape: 'todo_shape' },
      { headers: { control: 'must-refetch' }, shape: 'project_shape' },
      {
        headers: { operation: 'insert' },
        key: 'id2',
        value: {
          id: 2,
          task: 'New task after refetch',
          done: true,
        },
        shape: 'todo_shape',
      },
      {
        headers: { operation: 'insert' },
        key: 'id2',
        value: {
          id: 2,
          name: 'New project after refetch',
          active: false,
        },
        shape: 'project_shape',
      },
    ])

    // Verify tables were cleared and new data was inserted
    const todoResult = await pg.sql`SELECT * FROM todo ORDER BY id;`
    expect(todoResult.rows).toEqual([
      {
        id: 2,
        task: 'New task after refetch',
        done: true,
      },
    ])

    const projectResult = await pg.sql`SELECT * FROM project ORDER BY id;`
    expect(projectResult.rows).toEqual([
      {
        id: 2,
        name: 'New project after refetch',
        active: false,
      },
    ])

    // Cleanup
    syncResult.unsubscribe()
  })

  it('case sensitivity: handles inserts/updates/deletes on case sensitive table names', async () => {
    let feedMessage: (
      lsn: number,
      message: MultiShapeMessage,
    ) => Promise<void> = async (_) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessage = (lsn, message) =>
            cb([
              message,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: lsn.toString(),
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    await pg.exec(`
      CREATE TABLE IF NOT EXISTS "cAseSENSiTiVe" (
        id SERIAL PRIMARY KEY,
        task TEXT,
        done BOOLEAN
      );
    `)
    await pg.exec(`TRUNCATE "cAseSENSiTiVe";`)

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'cAseSENSiTiVe' },
      },
      table: 'cAseSENSiTiVe',
      primaryKey: ['id'],
      shapeKey: null,
    })

    // insert
    await feedMessage(0, {
      headers: { operation: 'insert', lsn: '0' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task1',
        done: false,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM "cAseSENSiTiVe";`).rows).toEqual([
      {
        id: 1,
        task: 'task1',
        done: false,
      },
    ])

    // update
    await feedMessage(1, {
      headers: { operation: 'update', lsn: '1' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task2',
        done: true,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM "cAseSENSiTiVe";`).rows).toEqual([
      {
        id: 1,
        task: 'task2',
        done: true,
      },
    ])

    // delete
    await feedMessage(2, {
      headers: { operation: 'delete', lsn: '2' },
      key: 'id1',
      value: {
        id: 1,
        task: 'task2',
        done: true,
      },
      shape: 'shape',
    })
    expect((await pg.sql`SELECT* FROM "cAseSENSiTiVe";`).rows).toEqual([])

    shape.unsubscribe()
  })

  it('handles camelCase column names with json_to_recordset', async () => {
    await pg.exec(`
      CREATE TABLE IF NOT EXISTS camel_test (
        id SERIAL PRIMARY KEY,
        "firstName" TEXT,
        "lastName" TEXT
      );
    `)
    await pg.exec(`TRUNCATE camel_test;`)

    let feedMessages: (messages: MultiShapeMessage[]) => Promise<void> = async (
      _,
    ) => {}
    MockMultiShapeStream.mockImplementation(() => ({
      subscribe: vi.fn(
        (cb: (messages: MultiShapeMessage[]) => Promise<void>) => {
          feedMessages = (messages) =>
            cb([
              ...messages,
              {
                shape: 'shape',
                headers: {
                  control: 'up-to-date',
                  global_last_seen_lsn: '0',
                },
              },
            ])
        },
      ),
      unsubscribeAll: vi.fn(),
      isUpToDate: true,
      shapes: {
        shape: {
          subscribe: vi.fn(),
          unsubscribeAll: vi.fn(),
        },
      },
    }))

    const shape = await pg.electric.syncShapeToTable({
      shape: {
        url: 'http://localhost:3000/v1/shape',
        params: { table: 'camel_test' },
      },
      table: 'camel_test',
      primaryKey: ['id'],
      initialInsertMethod: 'json',
      shapeKey: null,
    })

    const messages: MultiShapeMessage[] = [
      {
        headers: { operation: 'insert' as const },
        key: 'id1',
        value: {
          id: 1,
          firstName: 'Alice',
          lastName: 'Smith',
        },
        shape: 'shape',
      },
      {
        headers: { operation: 'insert' as const },
        key: 'id2',
        value: {
          id: 2,
          firstName: 'Bob',
          lastName: 'Jones',
        },
        shape: 'shape',
      },
    ]

    await feedMessages(messages)

    await vi.waitUntil(async () => {
      const result = await pg.sql<{ count: number }>`
        SELECT COUNT(*) as count FROM camel_test;
      `
      return result.rows[0].count === 2
    })

    const result = await pg.sql`
      SELECT * FROM camel_test ORDER BY id;
    `
    expect(result.rows).toEqual([
      { id: 1, firstName: 'Alice', lastName: 'Smith' },
      { id: 2, firstName: 'Bob', lastName: 'Jones' },
    ])

    shape.unsubscribe()
  })

  describe('resuming from persisted state', () => {
    it('receives changes again that were not committed before the restart', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 10 })
      await deliver('todo', { upToDate: 10 })

      // The change waits in memory until the project shape also reaches LSN 20
      await deliver('todo', {
        changes: [insertTask({ offset: '20_0', id: 1, task: 'Write' })],
        upToDate: 20,
      })
      expect(await getTasks()).toEqual([])
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 20 })

      expect(await getTasks()).toEqual(['Write'])
    })

    it('does not apply changes again that were committed before the restart', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      // The first two changes are one transaction. Only that one can be committed.
      await deliver('todo', {
        changes: [
          insertTask({ offset: '20_0', id: 1, task: 'Write', last: false }),
          insertTask({ offset: '20_1', id: 2, task: 'Review' }),
          insertTask({ offset: '30_0', id: 3, task: 'Send' }),
        ],
        upToDate: 30,
      })
      expect(await getTasks()).toEqual(['Write', 'Review'])
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Write', 'Review', 'Send'])
    })

    it('does not apply initial rows again that were committed before the restart', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('todo', {
        changes: [initialTask({ offset: '0_0', id: 1, task: 'Write' })],
      })
      await deliver('todo', {
        changes: [insertTask({ offset: '20_0', id: 2, task: 'Send' })],
        upToDate: 20,
      })
      await deliver('project', { upToDate: 10 })
      expect(await getTasks()).toEqual(['Write'])
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 20 })

      expect(await getTasks()).toEqual(['Write', 'Send'])
    })

    it('receives initial rows again that were not committed after a refetch', async () => {
      const { startSync, deliver, refetch, getTasks } =
        await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      await deliver('todo', { upToDate: 20 })
      const releaseDatabase = await holdDatabase()

      // The refetch commits an empty table while the initial rows arrive
      await refetch('todo')
      await deliver('todo', {
        changes: [initialTask({ offset: '0_0', id: 1, task: 'Write' })],
      })
      await releaseDatabase()
      expect(await getTasks()).toEqual([])
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 30 })
      await deliver('todo', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Write'])
    })

    it('does not replace an updated row with the older row from a move-in', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      await deliver('todo', {
        changes: [
          moveInTask({ offset: '15_0', id: 1, task: 'Write' }),
          updateTask({ offset: '20_0', id: 1, task: 'Rewrite' }),
          insertTask({ offset: '30_0', id: 2, task: 'Send' }),
        ],
        upToDate: 30,
      })
      expect(await getTasks()).toEqual(['Rewrite'])
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Rewrite', 'Send'])
    })

    it('does not apply compacted changes again that were committed before the restart', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      // Electric removes the lsn of a change when it compacts the log
      await deliver('todo', {
        changes: [compactedTask({ offset: '15_0', id: 1, task: 'Write' })],
      })
      await deliver('todo', {
        changes: [insertTask({ offset: '30_0', id: 2, task: 'Send' })],
        upToDate: 30,
      })
      expect(await getTasks()).toEqual(['Write'])
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Write', 'Send'])
    })

    it('does not apply a move-in again that was committed before the restart', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      await deliver('todo', {
        changes: [moveInTask({ offset: '15_1', id: 1, task: 'Write' })],
        upToDate: 20,
      })
      sync.unsubscribe()
      await pg.exec(`UPDATE todo SET task = 'Local edit';`)

      await startSync()
      await deliver('project', { upToDate: 30 })
      await deliver('todo', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Local edit'])
    })

    it('does not apply a move-in again that was committed with an older change', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('todo', {
        changes: [
          insertTask({ offset: '10_0', id: 1, task: 'Write' }),
          moveInTask({ offset: '10_1', id: 2, task: 'Send' }),
        ],
        upToDate: 20,
      })
      await deliver('project', { upToDate: 20 })
      sync.unsubscribe()
      await pg.exec(`UPDATE todo SET task = 'Local edit' WHERE id = 2;`)

      await startSync()
      await deliver('project', { upToDate: 30 })
      await deliver('todo', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Write', 'Local edit'])
    })

    it.each(['after', 'before'])(
      'does not commit a move-in %s a change that cannot be committed yet',
      async (order) => {
        const { startSync, deliver, compact, getTasks } =
          await createTestContext()
        const sync = await startSync()
        const changes =
          order === 'after'
            ? [
                insertTask({ offset: '20_0', id: 1, task: 'Write' }),
                moveInTask({ offset: '20_1', id: 2, task: 'Send' }),
              ]
            : [
                moveInTask({ offset: '10_1', id: 1, task: 'Write' }),
                insertTask({ offset: '20_0', id: 2, task: 'Send' }),
              ]
        await deliver('todo', { changes, upToDate: 20 })
        await deliver('project', { upToDate: 10 })
        expect(await getTasks()).toEqual([])
        sync.unsubscribe()
        compact('todo')

        await startSync()
        await deliver('todo', { upToDate: 20 })
        await deliver('project', { upToDate: 20 })

        expect(await getTasks()).toEqual(['Write', 'Send'])
      },
    )

    it.each(['insert', 'json', 'csv'] as const)(
      'applies two move-ins of the same row that waited for an older change with %s',
      async (initialInsertMethod) => {
        const { startSync, deliver, getTasks } = await createTestContext()
        const sync = await startSync({ initialInsertMethod })
        await deliver('todo', {
          changes: [
            insertTask({ offset: '20_0', id: 1, task: 'Write' }),
            moveInTask({ offset: '20_1', id: 2, task: 'Draft' }),
          ],
          upToDate: 20,
        })
        await deliver('todo', {
          changes: [
            moveInTask({ offset: '20_2', id: 2, task: 'Send' }),
            insertTask({ offset: '30_0', id: 3, task: 'Review' }),
          ],
          upToDate: 30,
        })

        await deliver('project', { upToDate: 30 })

        expect(await getTasks()).toEqual(['Write', 'Send', 'Review'])
        sync.unsubscribe()
      },
    )

    it('does not skip changes that arrive while a commit is queued', async () => {
      const { startSync, deliver, moveStreamOffset, getTasks } =
        await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      const releaseDatabase = await holdDatabase()
      await deliver('todo', {
        changes: [insertTask({ offset: '10_0', id: 1, task: 'Write' })],
        upToDate: 10,
      })

      // The stream moves its offset before it delivers the messages
      moveStreamOffset('todo', {
        changes: [insertTask({ offset: '20_0', id: 2, task: 'Send' })],
        upToDate: 20,
      })
      await releaseDatabase()
      expect(await getTasks()).toEqual(['Write'])
      sync.unsubscribe()

      await startSync()

      expect(await getTasks()).toEqual(['Write', 'Send'])
    })

    it.each(['an lsn', 'no lsn'])(
      'does not skip changes that arrive in SSE mode behind a change with %s',
      async (lsn) => {
        const { startSync, deliver, moveStreamOffset, getTasks } =
          await createTestContext()
        const sync = await startSync()
        await deliver('project', { upToDate: 30 })

        const createTask = lsn === 'an lsn' ? insertTask : moveInTask

        // In SSE mode the stream can read two batches before it delivers the first
        const firstBatch = {
          changes: [createTask({ offset: '20_0', id: 1, task: 'Write' })],
          upToDate: 20,
        }
        await deliver('todo', firstBatch, () =>
          moveStreamOffset('todo', {
            changes: [insertTask({ offset: '30_0', id: 2, task: 'Send' })],
            upToDate: 30,
          }),
        )
        expect(await getTasks()).toEqual(['Write'])
        sync.unsubscribe()

        await startSync()

        expect(await getTasks()).toEqual(['Write', 'Send'])
      },
    )

    it('does not apply a move-in again that was committed in SSE mode', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      await deliver('todo', {
        changes: [moveInTask({ offset: '15_1', id: 1, task: 'Write' })],
        offset: '20_0',
        upToDate: 20,
      })
      sync.unsubscribe()
      await pg.exec(`UPDATE todo SET task = 'Local edit';`)

      await startSync()
      await deliver('project', { upToDate: 30 })
      await deliver('todo', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Local edit'])
    })

    it('does not apply a change again that was committed with a move-in in SSE mode', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      await deliver('todo', {
        changes: [
          insertTask({ offset: '20_1', id: 1, task: 'Draft', last: false }),
          updateTask({ offset: '20_2', id: 1, task: 'Write' }),
          moveInTask({ offset: '20_3', id: 2, task: 'Send' }),
        ],
        offset: '20_0',
        upToDate: 20,
      })
      sync.unsubscribe()

      await startSync()
      await deliver('project', { upToDate: 30 })
      await deliver('todo', {
        changes: [insertTask({ offset: '30_0', id: 3, task: 'Review' })],
        upToDate: 30,
      })

      expect(await getTasks()).toEqual(['Write', 'Send', 'Review'])
    })

    it('does not move the saved offset back when a move-in arrives in SSE mode', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync()
      await deliver('project', { upToDate: 20 })
      await deliver('todo', {
        changes: [
          insertTask({ offset: '10_0', id: 1, task: 'Draft' }),
          updateTask({ offset: '20_1', id: 1, task: 'Write' }),
        ],
        offset: '20_0',
        upToDate: 20,
      })
      await deliver('todo', {
        changes: [moveInTask({ offset: '20_2', id: 2, task: 'Send' })],
        offset: '20_0',
        upToDate: 20,
      })
      sync.unsubscribe()
      await pg.exec(`UPDATE todo SET task = 'Local edit' WHERE id = 1;`)

      await startSync()
      await deliver('project', { upToDate: 30 })
      await deliver('todo', { upToDate: 30 })

      expect(await getTasks()).toEqual(['Local edit', 'Send'])
    })

    it('resumes a shape that started from now', async () => {
      const { startSync, deliver, getTasks } = await createTestContext()
      const sync = await startSync({ todoOffset: 'now' })
      await deliver('project', { upToDate: 10 })
      await deliver('todo', { offset: '5_0', upToDate: 10 })
      await deliver('todo', {
        changes: [insertTask({ offset: '20_0', id: 1, task: 'Write' })],
        upToDate: 20,
      })
      sync.unsubscribe()

      await startSync({ todoOffset: 'now' })
      await deliver('project', { upToDate: 20 })

      expect(await getTasks()).toEqual(['Write'])
    })

    type ShapeName = 'project' | 'todo'
    type LogItem = { offset: string; message: MultiShapeMessage }
    type ShapeResponse = {
      offset?: string
      changes?: LogItem[]
      upToDate?: number
    }
    type Task = { offset: string; id: number; task: string; last?: boolean }

    const insertTask = ({ last = true, ...task }: Task) =>
      changeTask(task, { operation: 'insert', ...getPosition(task, last) })

    const updateTask = ({ last = true, ...task }: Task) =>
      changeTask(task, { operation: 'update', ...getPosition(task, last) })

    const initialTask = (task: Task) =>
      changeTask(task, { operation: 'insert' })

    const compactedTask = (task: Task) =>
      changeTask(task, { operation: 'insert' })

    const moveInTask = (task: Task) =>
      changeTask(task, { operation: 'insert', is_move_in: true })

    const changeTask = (
      { offset, id, task }: Task,
      headers: ChangeMessage<any>['headers'],
    ): LogItem => ({
      offset,
      message: {
        shape: 'todo',
        key: `todo/${id}`,
        value: { id, task, done: false },
        headers,
      },
    })

    const getPosition = ({ offset }: Task, last: boolean) => {
      const [lsn, position] = offset.split('_')
      return { lsn, op_position: Number(position), last }
    }

    // Keeps every commit in the queue until the returned function is called
    const holdDatabase = () =>
      new Promise<() => Promise<void>>((resolveHold) => {
        const transaction = pg.transaction(
          () =>
            new Promise<void>((release) =>
              resolveHold(() => {
                release()
                return transaction
              }),
            ),
        )
      })

    const isAfter = (offset: string, requestedOffset: string) => {
      const [lsn, position = 0] = offset.split('_').map(Number)
      const [requestedLsn, requestedPosition = 0] = requestedOffset
        .split('_')
        .map(Number)
      return (
        lsn > requestedLsn ||
        (lsn === requestedLsn && position > requestedPosition)
      )
    }

    // Keeps the log of each shape, and like Electric sends everything after the
    // requested offset when a new stream starts
    async function createTestContext() {
      await pg.exec(`CREATE TABLE project (id INTEGER PRIMARY KEY);`)
      const logs: Record<ShapeName, { items: LogItem[]; upToDate?: number }> = {
        project: { items: [] },
        todo: { items: [] },
      }
      let streams: Record<string, { lastOffset: string }>
      let publish: (messages: MultiShapeMessage[]) => Promise<void>

      MockMultiShapeStream.mockImplementation(
        ({
          shapes,
        }: {
          shapes: Record<string, { offset?: string; handle?: string }>
        }) => {
          streams = Object.fromEntries(
            Object.entries(shapes).map(([name, { offset, handle }]) => [
              name,
              { lastOffset: offset ?? '-1', shapeHandle: handle ?? 'handle' },
            ]),
          )
          return {
            subscribe: vi.fn((callback) => (publish = callback)),
            unsubscribeAll: vi.fn(),
            isUpToDate: true,
            shapes: streams,
          }
        },
      )

      const startSync = async ({
        todoOffset,
        initialInsertMethod,
      }: {
        todoOffset?: string
        initialInsertMethod?: InitialInsertMethod
      } = {}) => {
        const url = 'http://localhost:3000/v1/shape'
        const sync = await pg.electric.syncShapesToTables({
          key: 'app',
          initialInsertMethod,
          shapes: {
            project: { shape: { url }, table: 'project', primaryKey: ['id'] },
            todo: {
              shape: { url, offset: todoOffset as Offset | undefined },
              table: 'todo',
              primaryKey: ['id'],
            },
          },
        })
        for (const name of ['project', 'todo'] as const) {
          const { items, upToDate } = logs[name]
          const stream = streams[name]
          const changes = items.filter(({ offset }) =>
            isAfter(offset, stream.lastOffset),
          )
          stream.lastOffset = changes.at(-1)?.offset ?? stream.lastOffset
          await publish(toMessages(name, { changes, upToDate }))
        }
        return sync
      }

      const deliver = async (
        name: ShapeName,
        response: ShapeResponse,
        beforePublish = () => {},
      ) => {
        moveStreamOffset(name, response)
        beforePublish()
        await publish(toMessages(name, response))
      }

      const refetch = async (name: ShapeName) => {
        logs[name] = { items: [] }
        streams[name].lastOffset = '-1'
        await publish([{ shape: name, headers: { control: 'must-refetch' } }])
      }

      // Electric removes the other headers when it compacts the log
      const compact = (name: ShapeName) => {
        for (const { message } of logs[name].items) {
          const { operation } = (message as ChangeMessage<any>).headers
          message.headers = { operation }
        }
      }

      const moveStreamOffset = (
        name: ShapeName,
        {
          changes = [],
          offset = changes.at(-1)?.offset,
          upToDate,
        }: ShapeResponse,
      ) => {
        logs[name].items.push(...changes)
        logs[name].upToDate = upToDate
        if (offset) streams[name].lastOffset = offset
      }

      const toMessages = (
        name: ShapeName,
        { changes = [], upToDate }: ShapeResponse,
      ): MultiShapeMessage[] => [
        ...changes.map(({ message }) => message),
        ...(upToDate === undefined
          ? []
          : [
              {
                shape: name,
                headers: {
                  control: 'up-to-date' as const,
                  global_last_seen_lsn: upToDate.toString(),
                },
              },
            ]),
      ]

      const getTasks = async () =>
        (
          await pg.query<{ task: string }>(`SELECT task FROM todo ORDER BY id;`)
        ).rows.map(({ task }) => task)

      return {
        startSync,
        deliver,
        refetch,
        compact,
        moveStreamOffset,
        getTasks,
      }
    }
  })
})
