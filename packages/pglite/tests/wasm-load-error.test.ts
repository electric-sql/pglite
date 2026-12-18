import { describe, it, expect, vi, afterEach } from 'vitest'

// A dev server answers with an HTML page for a path that does not exist, for
// example after a bundler has moved a .wasm file away from where it is read.
let servedAsHtml: string | undefined

vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>()
  return {
    ...fs,
    readFile: (...args: Parameters<typeof fs.readFile>) =>
      servedAsHtml && String(args[0]).endsWith(servedAsHtml)
        ? Promise.resolve(Buffer.from('<!doctype html>'))
        : fs.readFile(...args),
  }
})

describe('wasm load errors', () => {
  afterEach(() => (servedAsHtml = undefined))

  it.each(['pglite.wasm', 'initdb.wasm'])(
    'should reject create() when %s cannot be compiled',
    async (file) => {
      // Each case needs a fresh cache of compiled modules.
      vi.resetModules()
      const { PGlite } = await import('../dist/index.js')
      servedAsHtml = file

      await expect(PGlite.create()).rejects.toMatchObject({
        message: expect.stringMatching(`${file}.*docs/bundler-support`),
        cause: expect.any(WebAssembly.CompileError),
      })
    },
  )
})
