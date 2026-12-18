import { afterEach, describe, expect, it, vi } from 'vitest'

import { OpfsAhpFS } from '../dist/fs/opfs-ahp.js'

/**
 * Stubs for the File System Access pieces `OpfsAhpFS` uses, so the pool code
 * can be driven in Node: an opfs-ahp pool failure on a browser (for example
 * Safari's 252 sync-access-handle cap) must reject `init()`, not leave it
 * pending.
 */

class FakeSyncHandle {
  closed = false
  constructor(private readonly file: FakeFile) {}

  getSize() {
    return this.file.content.byteLength
  }

  read(buffer: ArrayBuffer, options: { at: number }) {
    const target = new Uint8Array(buffer)
    const source = this.file.content.subarray(options.at)
    const n = Math.min(target.byteLength, source.byteLength)
    target.set(source.subarray(0, n), 0)
    return n
  }

  write(buffer: ArrayBuffer | Uint8Array, options: { at: number }) {
    const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
    const needed = options.at + data.byteLength
    const next = new Uint8Array(Math.max(this.file.content.byteLength, needed))
    next.set(this.file.content)
    next.set(data, options.at)
    this.file.content = next
    return data.byteLength
  }

  truncate(size: number) {
    this.file.content = this.file.content.slice(0, size)
  }

  flush() {}

  close() {
    this.closed = true
  }
}

class FakeFile {
  content = new Uint8Array()
  /** When set, opening a sync access handle on this file fails with it. */
  openError: Error | null = null

  constructor(readonly name: string) {}

  async createSyncAccessHandle() {
    if (this.openError) throw this.openError
    return new FakeSyncHandle(this)
  }

  async createWritable() {
    return {
      write: async (data: string) => {
        this.content = new TextEncoder().encode(data)
      },
      close: async () => {},
    }
  }
}

class FakeDirectory {
  readonly files = new Map<string, FakeFile>()
  readonly dirs = new Map<string, FakeDirectory>()
  /** When set, the next removeEntry call fails with it. */
  removeError: Error | null = null

  constructor(readonly name = '') {}

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    let dir = this.dirs.get(name)
    if (!dir) {
      if (!options?.create) {
        throw new DOMException('Not found', 'NotFoundError')
      }
      dir = new FakeDirectory(name)
      this.dirs.set(name, dir)
    }
    return dir
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    let file = this.files.get(name)
    if (!file) {
      if (!options?.create) {
        throw new DOMException('Not found', 'NotFoundError')
      }
      file = new FakeFile(name)
      this.files.set(name, file)
    }
    return file
  }

  async removeEntry(name: string) {
    if (this.removeError) throw this.removeError
    if (!this.files.delete(name) && !this.dirs.delete(name)) {
      throw new DOMException('Not found', 'NotFoundError')
    }
  }
}

function useOpfs(root: FakeDirectory) {
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => root },
  })
}

function stateFile(root: FakeDirectory, pool: string[]) {
  const dir = root.dirs.get('test') ?? new FakeDirectory('test')
  root.dirs.set('test', dir)
  const file = new FakeFile('state.txt')
  file.content = new TextEncoder().encode(
    JSON.stringify({
      root: { type: 'directory', lastModified: 0, mode: 0, children: {} },
      pool,
    }),
  )
  dir.files.set('state.txt', file)
  const data = new FakeDirectory('data')
  dir.dirs.set('data', data)
  return { dir, data, file }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OpfsAhpFS pool errors', () => {
  it('rejects when creating a pool file cannot open a sync access handle', async () => {
    const root = new FakeDirectory()
    useOpfs(root)
    // Fail the second pool file created on a new database.
    const getFileHandle = FakeDirectory.prototype.getFileHandle
    let created = 0
    const spy = vi
      .spyOn(FakeDirectory.prototype, 'getFileHandle')
      .mockImplementation(async function (
        this: FakeDirectory,
        name: string,
        options?: { create?: boolean },
      ) {
        const file = await getFileHandle.call(this, name, options)
        if (options?.create && this.name === 'data' && ++created === 2) {
          file.openError = new DOMException(
            'Invalid platform file handle',
            'UnknownError',
          )
        }
        return file
      })
    try {
      const fs = new OpfsAhpFS('test', {
        initialPoolSize: 3,
        maintainedPoolSize: 1,
      })
      const error = await fs.init({} as never, {}).then(
        () => null,
        (e: unknown) => e,
      )
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(
        /^opfs-ahp: failed to create pool file "[^"]+": Invalid platform file handle$/,
      )
      expect((error as Error & { cause?: unknown }).cause).toMatchObject({
        name: 'UnknownError',
        message: 'Invalid platform file handle',
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('rejects when reopening an existing pool file cannot open a sync access handle', async () => {
    const root = new FakeDirectory()
    const { data } = stateFile(root, ['pool-a', 'pool-b'])
    // The state file must hold a real state, otherwise init treats it as new.
    for (const name of ['pool-a', 'pool-b']) {
      data.files.set(name, new FakeFile(name))
    }
    data.files.get('pool-b')!.openError = new DOMException(
      'Access handle is held by another tab',
      'NoModificationAllowedError',
    )
    useOpfs(root)

    const fs = new OpfsAhpFS('test', {
      initialPoolSize: 3,
      maintainedPoolSize: 1,
    })
    const error = await fs.init({} as never, {}).then(
      () => null,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(
      'opfs-ahp: failed to open pool handle "pool-b": Access handle is held by another tab',
    )
    expect((error as Error & { cause?: unknown }).cause).toMatchObject({
      name: 'NoModificationAllowedError',
    })
  })

  it('rejects when shrinking the pool cannot remove a pool file', async () => {
    const root = new FakeDirectory()
    const { data } = stateFile(root, ['pool-a', 'pool-b'])
    for (const name of ['pool-a', 'pool-b']) {
      data.files.set(name, new FakeFile(name))
    }
    data.removeError = new DOMException('Denied', 'NoModificationAllowedError')
    useOpfs(root)

    const fs = new OpfsAhpFS('test', {
      initialPoolSize: 3,
      maintainedPoolSize: 1,
    })
    const error = await fs.init({} as never, {}).then(
      () => null,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(
      'opfs-ahp: failed to delete pool file "pool-b": Denied',
    )
    expect((error as Error & { cause?: unknown }).cause).toMatchObject({
      name: 'NoModificationAllowedError',
    })
  })

  it('still builds the pool when handles can be opened', async () => {
    const root = new FakeDirectory()
    useOpfs(root)
    const fs = new OpfsAhpFS('test', {
      initialPoolSize: 2,
      maintainedPoolSize: 1,
    })
    await fs.init({} as never, {})
    const data = root.dirs.get('test')!.dirs.get('data')!
    expect(data.files.size).toBe(2)
  })
})
