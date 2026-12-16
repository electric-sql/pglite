import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import type { Extension } from '../dist/index.js'
import { testEsmCjsAndDTC } from './test-utils.ts'

const fsBundle = new Blob([
  await readFile(new URL('../dist/pglite.data', import.meta.url)),
])

await testEsmCjsAndDTC(async (importType) => {
  const { PGlite } =
    importType === 'esm'
      ? await import('../dist/index.js')
      : ((await import(
          '../dist/index.cjs'
        )) as unknown as typeof import('../dist/index.js'))

  it('rejects startup with the actual and expected sizes for a truncated FS bundle', async () => {
    const truncated = fsBundle.slice(0, -1)
    await expect(
      PGlite.create({ fsBundle: truncated }).then((db) => db.close()),
    ).rejects.toThrow(
      `Invalid FS bundle size: ${truncated.size} !== ${fsBundle.size}`,
    )
  })

  it('propagates a failed bundle read without a second rejection', async () => {
    const failure = new Error('Could not read bundle')
    class UnreadableBundle extends Blob {
      async arrayBuffer(): Promise<ArrayBuffer> {
        throw failure
      }
    }
    await expect(
      PGlite.create({ fsBundle: new UnreadableBundle() }).then((db) =>
        db.close(),
      ),
    ).rejects.toBe(failure)
  })

  it('keeps the resolved bundle available during extension setup', async () => {
    const buffer = await fsBundle.arrayBuffer()
    class ResolvedBundle extends Blob {
      arrayBuffer() {
        return Promise.resolve(buffer)
      }
    }
    const inspect: Extension = {
      name: 'inspect',
      async setup(_, opts) {
        expect(opts.getPreloadedPackage('pglite.data', fsBundle.size)).toBe(
          buffer,
        )
        return {}
      },
    }
    const db = await PGlite.create({
      fsBundle: new ResolvedBundle([buffer]),
      extensions: { inspect },
    })
    try {
      expect((await db.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }])
    } finally {
      await db.close()
    }
  })

  it('checks the bundle even when an extension supplies preInit', async () => {
    // Restore an existing database so a second, extension-free initdb
    // instance cannot mask a missing size check in the first instance.
    const seed = await PGlite.create()
    const loadDataDir = await seed
      .dumpDataDir('none')
      .finally(() => seed.close())
    const preInit = vi.fn()
    const custom: Extension = {
      name: 'custom',
      async setup(_, opts) {
        return { emscriptenOpts: { ...opts, preInit: [preInit] } }
      },
    }
    const options = { loadDataDir, extensions: { custom } }
    const truncated = fsBundle.slice(0, -1)
    await expect(
      PGlite.create({ ...options, fsBundle: truncated }).then((db) =>
        db.close(),
      ),
    ).rejects.toThrow(
      `Invalid FS bundle size: ${truncated.size} !== ${fsBundle.size}`,
    )
    expect(preInit).not.toHaveBeenCalled()

    const db = await PGlite.create({ ...options, fsBundle })
    try {
      expect(preInit).toHaveBeenCalledTimes(1)
      expect((await db.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }])
    } finally {
      await db.close()
    }
  })
})
