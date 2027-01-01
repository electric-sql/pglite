import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as http from 'node:http'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { AddressInfo } from 'node:net'
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright'
import { demoExtensionBundle } from './support/demo-extension.js'

/**
 * Multi-process PGlite in browsers: `pnpm test:web`. Which browsers
 * can be chosen with BROWSERS=chromium,firefox,webkit.
 */
const BROWSERS = { chromium, firefox, webkit }
const names = (process.env.BROWSERS ?? 'chromium,firefox,webkit').split(
  ',',
) as (keyof typeof BROWSERS)[]

// what is served: /multi/ is this package, /pglite/ is @electric-sql/pglite
const ROOTS: Record<string, string> = {
  multi: path.resolve(import.meta.dirname, '../dist'),
  pglite: path.resolve(import.meta.dirname, '../../pglite/dist'),
}
// A page finds a package by its name with a bundler or an import map. Here
// the server puts the addresses in, which also works in a worker (an import
// map does not).
const PACKAGES: [RegExp, string][] = [
  [/(["'])@electric-sql\/pglite\/basefs\1/g, '/pglite/fs/base.js'],
  [/(["'])@electric-sql\/pglite\1/g, '/pglite/index.js'],
]
const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
}

/** Serves the two packages; everything but /plain is cross-origin isolated */
function serve(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost')
    const headers: Record<string, string> =
      pathname === '/plain'
        ? {}
        : {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          }
    if (pathname === '/plain' || pathname === '/') {
      headers['Content-Type'] = 'text/html'
      response.writeHead(200, headers).end(PAGE)
      return
    }
    if (pathname === '/flipdemo.tar.gz') {
      // an extension, see support/demo-extension.ts
      headers['Content-Type'] = 'application/gzip'
      response.writeHead(200, headers).end(demoExtensionBundle())
      return
    }
    if (pathname === '/in-worker.js') {
      headers['Content-Type'] = 'text/javascript'
      response.writeHead(200, headers).end(IN_WORKER)
      return
    }
    const [, name, ...rest] = path.posix.normalize(pathname).split('/')
    const file = path.join(ROOTS[name] ?? '', ...rest)
    if (!(name in ROOTS) || !rest.length || !fs.existsSync(file)) {
      response.writeHead(404, headers).end()
      return
    }
    headers['Content-Type'] =
      TYPES[path.extname(file)] ?? 'application/octet-stream'
    response.writeHead(200, headers)
    if (name === 'multi' && file.endsWith('.js')) {
      let code = fs.readFileSync(file, 'utf8')
      for (const [from, to] of PACKAGES) code = code.replace(from, `"${to}"`)
      response.end(code)
      return
    }
    fs.createReadStream(file).pipe(response)
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server)),
  )
}

// (vitest would replace an import() in the functions the page evaluates)
const PAGE = `<!doctype html><title>test</title>
<script>globalThis.load = (file) => import('/' + file)</script>`

const IN_WORKER = `
import { WorkerPostmaster } from '/multi/index.js'
try {
  const postmaster = await WorkerPostmaster.create('memory://')
  const a = await postmaster.createSession()
  const b = await postmaster.createSession()
  await a.exec('CREATE TABLE t AS SELECT 42 AS n')
  const { rows } = await b.query('SELECT n FROM t')
  await postmaster.close()
  postMessage(rows)
} catch (e) {
  postMessage(String(e))
}`

describe.each(names)('multi-process in %s', (name) => {
  let server: http.Server
  let browser: Browser
  let page: Page
  let url: string

  beforeAll(async () => {
    server = await serve()
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await BROWSERS[name].launch()
    page = await browser.newPage()
    await page.goto(url)
    await page.evaluate(async () => {
      const g = globalThis as any
      g.WorkerPostmaster = (await g.load('multi/index.js')).WorkerPostmaster
      g.pm = await g.WorkerPostmaster.create('memory://')
    })
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
    server?.close()
  })

  it('gives every session a process, all on the same database', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const a = await pm.createSession()
      const b = await pm.createSession()
      await a.exec(`CREATE TABLE t (n int); INSERT INTO t VALUES (1), (2)`)
      const { rows } = await b.query('SELECT sum(n)::int AS sum FROM t')
      const pids = [a.backendPid, b.backendPid]
      await a.close()
      await b.close()
      return { rows, pids }
    })
    expect(result.rows).toEqual([{ sum: 3 }])
    expect(result.pids[0]).not.toBe(result.pids[1])
  })

  it('runs sessions at the same time, isolated from each other', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const a = await pm.createSession()
      const b = await pm.createSession()
      await a.exec(`CREATE TABLE acc (id int PRIMARY KEY, n int);
        INSERT INTO acc VALUES (1, 10)`)
      await a.exec('BEGIN; UPDATE acc SET n = n + 1')
      const before = (await b.query('SELECT n FROM acc')).rows[0].n
      let done = false
      const update = b.query('UPDATE acc SET n = n * 2 RETURNING n')
      void update.then(() => (done = true))
      await new Promise((resolve) => setTimeout(resolve, 300))
      const waited = !done
      await a.exec('COMMIT')
      const after = (await update).rows[0].n
      await a.close()
      await b.close()
      return { before, waited, after }
    })
    expect(result).toEqual({ before: 10, waited: true, after: 22 })
  })

  it('runs a query in parallel workers', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const db = await pm.createSession()
      await db.exec(`CREATE TABLE big AS
          SELECT i, md5(i::text) AS v FROM generate_series(1, 100000) i;
        ANALYZE big;
        SET max_parallel_workers_per_gather = 2;
        SET parallel_setup_cost = 0;
        SET parallel_tuple_cost = 0;
        SET min_parallel_table_scan_size = 0`)
      const sql = `SELECT count(*)::int AS n FROM big WHERE v LIKE '%a%'`
      const { rows } = await db.query(`EXPLAIN (ANALYZE) ${sql}`)
      const { n } = (await db.query(sql)).rows[0]
      await db.exec('SET max_parallel_workers_per_gather = 0')
      const serial = (await db.query(sql)).rows[0].n
      await db.close()
      return {
        plan: rows.map((r: any) => r['QUERY PLAN']).join('\n'),
        same: n === serial,
      }
    })
    expect(result.plan).toContain('Workers Launched: 2')
    expect(result.same).toBe(true)
  })

  it('notifies other sessions', async () => {
    const payload = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const a = await pm.createSession()
      const b = await pm.createSession()
      let hear: (payload: string) => void
      const heard = new Promise<string>((resolve) => (hear = resolve))
      await a.listen('news', (payload: string) => hear(payload))
      await b.exec(`NOTIFY news, 'hello'`)
      const result = await heard
      await a.close()
      await b.close()
      return result
    })
    expect(payload).toBe('hello')
  })

  it('cancels a query, and times one out', async () => {
    const errors = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const a = await pm.createSession()
      const b = await pm.createSession()
      const messages: string[] = []
      const endless = 'SELECT count(*) FROM generate_series(1, 1e12::bigint)'
      const query = a.query(endless).catch((e: any) => messages.push(e.message))
      await new Promise((resolve) => setTimeout(resolve, 200))
      await b.query('SELECT pg_cancel_backend($1)', [a.backendPid])
      await query
      await a.exec(`SET statement_timeout = '200ms'`)
      await a.query(endless).catch((e: any) => messages.push(e.message))
      await a.close()
      await b.close()
      return messages
    })
    expect(errors).toEqual([
      'canceling statement due to user request',
      'canceling statement due to statement timeout',
    ])
  })

  it('stops a runaway recursion with an error', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const db = await pm.createSession()
      const messages: string[] = []
      await db.exec(`
        CREATE FUNCTION sql_f(n int) RETURNS int LANGUAGE sql
          AS 'SELECT CASE WHEN n < 0 THEN 0 ELSE sql_f(n + 1) END';
        CREATE FUNCTION plpgsql_f(n int) RETURNS int LANGUAGE plpgsql
          AS 'BEGIN RETURN plpgsql_f(n + 1) + 1; END'`)
      for (const sql of [
        'SELECT sql_f(1)',
        'SELECT plpgsql_f(1)',
        `SELECT ${'('.repeat(50_000)}1${')'.repeat(50_000)}`,
        `SELECT ${'abs('.repeat(20_000)}1${')'.repeat(20_000)}`,
        `SELECT 1${' + 1'.repeat(50_000)}`,
        `SELECT '${'['.repeat(100_000)}'::json`,
        `SELECT '${'['.repeat(100_000)}'::jsonb`,
        `SELECT repeat('(', 100000) ~ repeat('(', 100000)`,
      ]) {
        const message = await db.query(sql).then(
          () => 'no error',
          (e: any) => e.message,
        )
        messages.push(message)
      }
      const alive = (await db.query('SELECT 1 AS one')).rows[0].one
      await db.close()
      return { messages, alive }
    })
    expect(result.alive).toBe(1)
    for (const message of result.messages.slice(0, 2)) {
      expect(message).toBe('stack depth limit exceeded')
    }
    expect(result.messages.join('|')).not.toMatch(/closed|crash|terminat/)
  })

  it('recovers from a killed backend', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const a = await pm.createSession()
      const b = await pm.createSession()
      await a.exec('CREATE TABLE kept AS SELECT 7 AS n')
      const busy = a
        .query('SELECT count(*) FROM generate_series(1, 1e12::bigint)')
        .catch(() => 'lost')
      await new Promise((resolve) => setTimeout(resolve, 100))
      pm.signal('SIGKILL', a.backendPid)
      const first = await busy
      // all other sessions are closed too, as with any Postgres
      let rows
      for (let i = 0; i < 100 && !rows; i++) {
        try {
          const c = await pm.createSession()
          rows = (await c.query('SELECT n FROM kept')).rows
          await c.close()
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }
      return { first, rows, closed: b.closed }
    })
    expect(result).toEqual({ first: 'lost', rows: [{ n: 7 }], closed: true })
  })

  it('opens and closes many sessions', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const pids = new Set()
      for (let round = 0; round < 4; round++) {
        const sessions = await Promise.all(
          Array.from({ length: 15 }, () => pm.createSession()),
        )
        const answers = await Promise.all(
          sessions.map((s, i) => s.query('SELECT $1::int AS i', [i])),
        )
        answers.forEach((a: any, i) => {
          if (a.rows[0].i !== i) throw new Error('wrong answer')
        })
        for (const s of sessions) pids.add(s.backendPid)
        await Promise.all(sessions.map((s) => s.close()))
      }
      return pids.size
    })
    expect(result).toBe(60)
  })

  it('opens a database again, and with a single-process PGlite', async () => {
    const result = await page.evaluate(async () => {
      const { WorkerPostmaster, load } = globalThis as any
      const { PGlite } = await load('pglite/index.js')
      const { SharedMemFS } = await load('multi/index.js')
      const first = await WorkerPostmaster.create('memory://')
      const a = await first.createSession()
      await a.exec('CREATE TABLE t AS SELECT 1 AS n')
      await first.close()

      const pg = await PGlite.create({
        fs: new SharedMemFS({ buffer: first.fs.buffer }),
      })
      await pg.exec('UPDATE t SET n = n + 1')
      await pg.close()

      const second = await WorkerPostmaster.create('memory://', {
        fs: new SharedMemFS({ buffer: first.fs.buffer }),
      })
      const b = await second.createSession()
      const { rows } = await b.query('SELECT n FROM t')
      await second.close()
      return rows
    })
    expect(result).toEqual([{ n: 2 }])
  })

  it('says when it cannot connect to another host', async () => {
    const message = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const db = await pm.createSession()
      await db.exec('CREATE EXTENSION dblink')
      const error = await db
        .query(`SELECT dblink_connect('host=127.0.0.1 port=5432')`)
        .catch((e: any) => `${e.message} ${e.detail}`)
      await db.close()
      return error
    })
    expect(message).toMatch(/could not establish connection/)
    // (through a WebSocket: wss://127.0.0.1/v2 by default, and there is none)
    expect(message).toMatch(/refused/i)
  })

  it('starts in a worker', async () => {
    const result = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const worker = new Worker('/in-worker.js', { type: 'module' })
          worker.onmessage = (e) => resolve(e.data)
          worker.onerror = (e) => resolve(e.message)
        }),
    )
    expect(result).toEqual([{ n: 42 }])
  })

  it('installs an extension published with a plain memory import', async () => {
    const result = await page.evaluate(async () => {
      const { WorkerPostmaster } = globalThis as any
      const postmaster = await WorkerPostmaster.create('memory://', {
        extensions: { flipdemo: new URL('/flipdemo.tar.gz', location.href) },
      })
      const a = await postmaster.createSession()
      const b = await postmaster.createSession()
      await a.exec('CREATE EXTENSION flipdemo')
      const [one, two] = await Promise.all([
        a.query("SELECT flipdemo_distance('kitten', 'sitting') d"),
        b.query("SELECT flipdemo_distance('flaw', 'lawn') d"),
      ])
      await postmaster.close()
      return [one.rows[0].d, two.rows[0].d]
    })
    expect(result).toEqual([3, 2])
  })

  it('says what it does not support', async () => {
    const create = async (dataDir: string) => {
      const { load } = globalThis as any
      const { WorkerPostmaster } = await load('multi/index.js')
      return WorkerPostmaster.create(dataDir).then(
        () => 'created',
        (e: any) => e.message,
      )
    }
    expect(await page.evaluate(create, 'idb://x')).toMatch(/memory:\/\//)
    const plain = await browser.newPage()
    await plain.goto(`${url}/plain`)
    expect(await plain.evaluate(create, 'memory://')).toMatch(
      /cross-origin isolated/,
    )
    await plain.close()
  })

  it('shuts down', async () => {
    const result = await page.evaluate(async () => {
      const { pm } = globalThis as any
      const db = await pm.createSession()
      await pm.close()
      return db.closed
    })
    expect(result).toBe(true)
  })
})
