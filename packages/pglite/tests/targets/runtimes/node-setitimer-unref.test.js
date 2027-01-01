import { describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const distIndexUrl = new URL('../../../dist/index.js', import.meta.url).href
const distIndexCjsPath = fileURLToPath(
  new URL('../../../dist/index.cjs', import.meta.url),
)

describe('node setitimer unref (#1232)', () => {
  it('exits promptly after a write without calling db.close() (ESM)', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
        import { PGlite } from ${JSON.stringify(distIndexUrl)}
        const db = await PGlite.create()
        await db.query('create table t (x int)')
        await db.query('insert into t values (1)')
        const res = await db.query('select x from t')
        const t = Date.now()
        process.on('exit', () => {
          console.log(JSON.stringify({ rows: res.rows, elapsed: Date.now() - t }))
        })
        `,
      ],
      { timeout: 8000 },
    )
    const { rows, elapsed } = JSON.parse(stdout)
    expect(rows).toEqual([{ x: 1 }])
    expect(elapsed).toBeLessThan(2000)
  })

  it('exits promptly after a write without calling db.close() (CJS)', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        '--eval',
        `
        const { PGlite } = require(${JSON.stringify(distIndexCjsPath)})
        ;(async () => {
          const db = await PGlite.create()
          await db.query('create table t (x int)')
          await db.query('insert into t values (1)')
          const res = await db.query('select x from t')
          const t = Date.now()
          process.on('exit', () => {
            console.log(JSON.stringify({ rows: res.rows, elapsed: Date.now() - t }))
          })
        })()
        `,
      ],
      { timeout: 8000 },
    )
    const { rows, elapsed } = JSON.parse(stdout)
    expect(rows).toEqual([{ x: 1 }])
    expect(elapsed).toBeLessThan(2000)
  })
})
