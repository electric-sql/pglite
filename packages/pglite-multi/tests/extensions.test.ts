import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { WorkerPostmaster, setSharedMemoryImport } from '../dist/index.js'
import {
  demoExtensionBundle,
  installedLibrary,
} from './support/demo-extension.js'

const memoryImport = (bytes: Uint8Array) =>
  WebAssembly.Module.imports(new WebAssembly.Module(bytes)).find(
    (i) => i.kind === 'memory',
  )

/** Whether the engine links the module with a memory of that kind */
const accepts = (bytes: Uint8Array, shared: boolean) => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared })
  const imports: any = new Proxy(
    {},
    {
      get: (_, module) =>
        new Proxy(
          {},
          {
            get: (_, name) =>
              module === 'env' && name === 'memory' ? memory : undefined,
          },
        ),
    },
  )
  try {
    new WebAssembly.Instance(new WebAssembly.Module(bytes), imports)
  } catch (e) {
    // the memory is the first import: anything after it is another matter
    return !/memory/.test((e as Error).message)
  }
  return true
}

describe('the memory import of a library', () => {
  const built = installedLibrary('fuzzystrmatch.so')

  it('is a shared one as built for the server', () => {
    expect(accepts(built, true)).toBe(true)
    expect(accepts(built, false)).toBe(false)
    expect(setSharedMemoryImport(built, true)).toBe(built)
  })

  it('can be made plain, and shared again', () => {
    const plain = setSharedMemoryImport(built, false)
    expect(accepts(plain, false)).toBe(true)
    expect(accepts(plain, true)).toBe(false)
    expect(setSharedMemoryImport(plain, false)).toBe(plain)

    const shared = setSharedMemoryImport(plain, true)
    expect(accepts(shared, true)).toBe(true)
    // only the import changed: back to the very bytes of the build
    expect(Buffer.from(shared).equals(Buffer.from(built))).toBe(true)
  })

  it('leaves the rest of the module as it is', () => {
    const plain = setSharedMemoryImport(built, false)
    const names = (bytes: Uint8Array) => {
      const module = new WebAssembly.Module(bytes)
      return JSON.stringify([
        WebAssembly.Module.imports(module).filter((i) => i.kind !== 'memory'),
        WebAssembly.Module.exports(module),
      ])
    }
    expect(names(plain)).toBe(names(built))
    expect(memoryImport(plain)).toBeDefined()
  })

  it('refuses what is not a module', () => {
    expect(() => setSharedMemoryImport(new Uint8Array(16), true)).toThrow(
      /not a WebAssembly module/i,
    )
  })
})

describe('the extensions option', () => {
  let dir: string
  let bundle: URL

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-multi-ext-'))
    const file = path.join(dir, 'flipdemo.tar.gz')
    fs.writeFileSync(file, demoExtensionBundle())
    bundle = pathToFileURL(file)
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('does not know the extension without it', async () => {
    await using postmaster = await WorkerPostmaster.create('memory://')
    const session = await postmaster.createSession()
    await expect(session.exec('CREATE EXTENSION flipdemo')).rejects.toThrow(
      /flipdemo/,
    )
  })

  it('installs an extension published with a plain memory import', async () => {
    // as an extension package gives it: an object with a setup function
    const flipdemo = {
      name: 'flipdemo',
      setup: async (_pg: unknown, emscriptenOpts: any) => ({
        emscriptenOpts,
        bundlePath: bundle,
      }),
    }
    await using postmaster = await WorkerPostmaster.create('memory://', {
      extensions: { flipdemo },
    })
    const a = await postmaster.createSession()
    const b = await postmaster.createSession()
    await a.exec('CREATE EXTENSION flipdemo')
    // every backend loads the library itself
    const [one, two] = await Promise.all([
      a.query<{ d: number }>("SELECT flipdemo_distance('kitten', 'sitting') d"),
      b.query<{ d: number }>("SELECT flipdemo_distance('flaw', 'lawn') d"),
    ])
    expect(one.rows[0].d).toBe(3)
    expect(two.rows[0].d).toBe(2)
  })

  it('takes the URL of the archive', async () => {
    await using postmaster = await WorkerPostmaster.create('memory://', {
      extensions: { flipdemo: bundle },
    })
    const session = await postmaster.createSession()
    await session.exec('CREATE EXTENSION flipdemo')
    const { rows } = await session.query<{ d: number }>(
      "SELECT flipdemo_distance('a', 'b') d",
    )
    expect(rows[0].d).toBe(1)
  })

  it('says which extension could not be loaded', async () => {
    await expect(
      WorkerPostmaster.create('memory://', {
        extensions: { missing: new URL('file:///nonexistent/missing.tar.gz') },
      }),
    ).rejects.toThrow(/the extension "missing"/)
  })

  it('refuses an extension that is not an archive of files', async () => {
    const plugin = {
      name: 'plugin',
      setup: async () => ({ namespaceObj: { hello: () => 'world' } }),
    }
    await expect(
      WorkerPostmaster.create('memory://', { extensions: { plugin } }),
    ).rejects.toThrow(/"plugin" cannot be used with multi-instance PGlite/)
  })
})
