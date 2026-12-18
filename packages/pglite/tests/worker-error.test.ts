import { describe, it, expect, vi, afterAll } from 'vitest'
import { PGlite, messages } from '../dist/index.js'
import { PGliteWorker, worker } from '../dist/worker/index.js'

// Wires PGliteWorker to worker() in-process, using the Web Locks and
// BroadcastChannel implementations that ship with Node.
function startWorker() {
  const toTab = new EventTarget()
  const toWorker = new EventTarget()
  const send = (target: EventTarget) => (data: unknown) => {
    target.dispatchEvent(new MessageEvent('message', { data }))
  }

  vi.stubGlobal('postMessage', send(toTab))
  vi.stubGlobal('addEventListener', toWorker.addEventListener.bind(toWorker))

  const client = PGliteWorker.create(
    Object.assign(toTab, {
      postMessage: send(toWorker),
      terminate: () => {},
    }) as unknown as Worker,
    { id: 'worker-error-test' },
  )
  worker({ init: async () => new PGlite() })
  return client
}

describe.skipIf(!globalThis.navigator?.locks)('worker errors', () => {
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the Postgres error fields across the worker boundary', async () => {
    const db = await startWorker()
    await db.exec('CREATE TABLE t (id int PRIMARY KEY)')
    await db.query('INSERT INTO t VALUES ($1)', [1])

    const query = 'INSERT INTO t VALUES ($1)'
    const error = await db.query(query, [1]).catch((e) => e)

    expect(error).toBeInstanceOf(messages.DatabaseError)
    expect(error).toMatchObject({
      message: 'duplicate key value violates unique constraint "t_pkey"',
      severity: 'ERROR',
      code: '23505',
      detail: 'Key (id)=(1) already exists.',
      table: 't',
      constraint: 't_pkey',
      query,
      params: [1],
    })

    await expect(db.exec('SELEC 1')).rejects.toMatchObject({ code: '42601' })
  })
})
