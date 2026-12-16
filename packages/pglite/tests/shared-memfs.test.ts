import { describe, it, expect } from 'vitest'
import { Worker } from 'node:worker_threads'
import { PGlite } from '../dist/index.js'
import { SharedMemFS, SharedVolume } from '../dist/fs/shared-memfs/index.js'

const FILE = 0o100600
const DIR = 0o040700
const MB = 1024 * 1024

const filled = (length: number, value: number) =>
  new Uint8Array(length).fill(value)

function contentOf(
  volume: SharedVolume,
  file: { ino: number; generation: number },
) {
  const bytes = new Uint8Array(volume.size(file))
  volume.read(file, bytes, 0, bytes.length, 0)
  return bytes
}

describe('SharedVolume', () => {
  it('shows what one client does to another at once', () => {
    const a = new SharedVolume()
    const b = new SharedVolume({ buffer: a.buffer })
    expect(b.client).not.toBe(a.client)

    const file = a.create(a.root, 'file', FILE)
    const seen = b.lookup(b.root, 'file')!
    b.open(seen)
    a.write(file, filled(10_000, 1), 0, 10_000, 0)
    expect(contentOf(b, seen)).toEqual(filled(10_000, 1))
    b.write(seen, filled(5, 2), 0, 5, 9_998)
    expect(a.size(file)).toBe(10_003)
    expect(contentOf(a, file).subarray(9_996)).toEqual(
      new Uint8Array([1, 1, 2, 2, 2, 2, 2]),
    )
    expect(a.check()).toEqual([])
  })

  it('keeps a deleted file while somebody has it open', () => {
    const a = new SharedVolume()
    const b = new SharedVolume({ buffer: a.buffer })
    const file = a.create(a.root, 'file', FILE)
    a.write(file, filled(MB, 7), 0, MB, 0)
    const { used } = a.usage()
    b.open(file)
    a.remove(a.root, 'file', false)
    expect(a.lookup(a.root, 'file')).toBeUndefined()
    expect(contentOf(b, file)).toEqual(filled(MB, 7))
    b.close(file)
    expect(() => b.size(file)).toThrow('ENOENT')
    expect(a.usage().used).toBeLessThanOrEqual(used - MB)
    expect(a.check()).toEqual([])
  })

  it('does not take a new file for the old one of the same name', () => {
    const a = new SharedVolume()
    const old = a.create(a.root, 'file', FILE)
    a.remove(a.root, 'file', false)
    const next = a.create(a.root, 'file', FILE)
    expect(next.ino).toBe(old.ino)
    expect(() => a.open(old)).toThrow('ENOENT')
    a.open(next)
  })

  it('replaces the target of a rename', () => {
    const a = new SharedVolume()
    const dir = a.create(a.root, 'dir', DIR)
    const one = a.create(a.root, 'one', FILE)
    a.create(dir, 'two', FILE)
    a.write(one, filled(10, 1), 0, 10, 0)
    a.rename(a.root, 'one', dir, 'two')
    expect(a.list(a.root)).toEqual(['dir'])
    expect(a.readFile('dir/two')).toEqual(filled(10, 1))
    expect(() => a.remove(a.root, 'dir', true)).toThrow('ENOTEMPTY')
    expect(() => a.remove(a.root, 'dir', false)).toThrow('EISDIR')
    expect(a.check()).toEqual([])
  })

  it('reads zeros from holes and from where a file was cut', () => {
    const a = new SharedVolume()
    const file = a.create(a.root, 'file', FILE)
    a.write(file, filled(20_000, 1), 0, 20_000, 0)
    a.truncate(file, 100)
    a.truncate(file, 20_000)
    const expected = filled(20_000, 0)
    expected.fill(1, 0, 100)
    expect(contentOf(a, file)).toEqual(expected)
    a.truncate(file, 100)
    a.write(file, filled(10, 3), 0, 10, 30_000)
    expect(contentOf(a, file).subarray(100, 30_000)).toEqual(filled(29_900, 0))
    expect(a.check()).toEqual([])
  })

  it('stores large files and gets the blocks back', () => {
    const a = new SharedVolume()
    const file = a.create(a.root, 'file', FILE)
    const { used } = a.usage()
    const chunk = filled(3 * MB + 5, 0)
    // over the blocks through two levels, which start at 16 MB
    for (let i = 0; i < 12; i++) {
      chunk.fill(i + 1)
      expect(a.write(file, chunk, 0, chunk.length, i * chunk.length)).toBe(
        chunk.length,
      )
    }
    const bytes = contentOf(a, file)
    for (let i = 0; i < 12; i++) {
      const part = bytes.subarray(i * chunk.length, (i + 1) * chunk.length)
      expect(part.every((b) => b === i + 1)).toBe(true)
    }
    expect(a.check()).toEqual([])
    a.truncate(file, 17 * MB)
    expect(a.check()).toEqual([])
    a.truncate(file, 0)
    expect(a.usage().used).toBe(used)
    expect(a.check()).toEqual([])
  })

  it('says when it is full, and goes on once there is room', () => {
    const a = new SharedVolume({ maxSize: 2 * MB })
    const file = a.create(a.root, 'file', FILE)
    const written = a.write(file, filled(3 * MB, 1), 0, 3 * MB, 0)
    expect(written).toBeLessThan(3 * MB)
    expect(() => a.write(file, filled(MB, 1), 0, MB, written)).toThrow('ENOSPC')
    expect(a.check()).toEqual([])
    a.truncate(file, 0)
    expect(a.write(file, filled(MB, 1), 0, MB, 0)).toBe(MB)
    expect(a.check()).toEqual([])
  })

  it('has names of any kind', () => {
    const a = new SharedVolume()
    const names = ['ü', '日本語', 'x'.repeat(255), ' ', '..a']
    for (const name of names) a.create(a.root, name, FILE)
    expect(a.list(a.root)).toEqual(names)
    for (const name of names) expect(a.lookup(a.root, name)).toBeDefined()
    expect(() => a.create(a.root, 'x'.repeat(256), FILE)).toThrow(
      'ENAMETOOLONG',
    )
  })

  // The volume as it is before each single step of an operation is what a
  // thread leaves behind if it is killed there.
  it('recovers from a thread killed at any step', () => {
    const operations: [string, (v: SharedVolume) => void][] = [
      ['create', (v) => void v.create(v.root, 'new', FILE)],
      ['symlink', (v) => void v.create(v.root, 'new', 0o120777, 'file')],
      ['remove', (v) => v.remove(v.root, 'file', false)],
      ['rmdir', (v) => v.remove(v.root, 'dir', true)],
      ['rename', (v) => v.rename(v.root, 'file', v.root, 'new')],
      ['replace', (v) => v.rename(v.root, 'file', v.root, 'other')],
      [
        'move',
        (v) => v.rename(v.root, 'file', v.lookup(v.root, 'dir')!, 'moved'),
      ],
      ['open', (v) => v.open(v.lookup(v.root, 'file')!)],
      ['truncate', (v) => v.truncate(v.lookup(v.root, 'file')!, 50_000)],
      [
        'append',
        (v) => {
          const file = v.lookup(v.root, 'file')!
          v.write(file, filled(200_000, 9), 0, 200_000, v.size(file) - 10)
        },
      ],
      [
        'close a deleted file',
        (v) => {
          const file = v.lookup(v.root, 'other')!
          v.open(file)
          v.remove(v.root, 'other', false)
          v.close(file)
        },
      ],
    ]

    for (const [what, operation] of operations) {
      const volume = new SharedVolume({ maxSize: 4 * MB })
      const file = volume.create(volume.root, 'file', FILE)
      const other = volume.create(volume.root, 'other', FILE)
      volume.create(volume.root, 'dir', DIR)
      volume.write(file, filled(150_000, 5), 0, 150_000, 0)
      volume.write(other, filled(120_000, 6), 0, 120_000, 0)
      // some blocks, entries and inodes to use again
      const temporary = volume.create(volume.root, 'temporary', FILE)
      volume.write(temporary, filled(100_000, 8), 0, 100_000, 0)
      volume.remove(volume.root, 'temporary', false)

      const snapshots: SharedArrayBuffer[] = []
      const store = Atomics.store
      const step = () => {
        const copy = new SharedArrayBuffer(volume.buffer.byteLength)
        new Uint8Array(copy).set(new Uint8Array(volume.buffer))
        snapshots.push(copy)
      }
      Atomics.store = ((array: any, index: number, value: any) => {
        step()
        return (store as any).call(Atomics, array, index, value)
      }) as typeof Atomics.store
      try {
        operation(volume)
      } finally {
        Atomics.store = store
      }
      step()
      expect(snapshots.length).toBeGreaterThan(3)

      snapshots.forEach((buffer, i) => {
        const survivor = new SharedVolume({ buffer, lockTimeout: 0 })
        survivor.detach(volume.client)
        const where = `${what}, step ${i} of ${snapshots.length}`
        expect(survivor.check(), where).toEqual([])
        // it either happened or not, and the data is that of the file
        const names = survivor.list(survivor.root)
        const dir = survivor.stat('dir')
        if (dir) names.push(...survivor.list(dir))
        expect(
          names.filter((n) => ['file', 'new', 'moved', 'other'].includes(n))
            .length,
          where,
        ).toBeGreaterThanOrEqual(1)
        const left = survivor.readFile('file')
        if (left) {
          const same = Math.min(left.length, 50_000)
          expect(
            left.subarray(0, same).every((b) => b === 5),
            where,
          ).toBe(true)
        }
        // and the volume still works
        const next = survivor.create(survivor.root, 'next', FILE)
        survivor.write(next, filled(30_000, 1), 0, 30_000, 0)
        expect(survivor.readFile('next'), where).toEqual(filled(30_000, 1))
        expect(survivor.check(), where).toEqual([])
      })
    }
  }, 120_000)

  it('survives threads that work at the same time and are killed', async () => {
    const volume = new SharedVolume({ lockTimeout: 100 })
    for (const name of ['a', 'b', 'c']) volume.create(volume.root, name, DIR)
    const stop = new SharedArrayBuffer(4)
    const errors: unknown[] = []
    let seed = 1
    const start = async (steps: number) => {
      const client = volume.attach()
      const worker = new Worker(
        new URL('./shared-memfs-worker.js', import.meta.url),
        {
          workerData: {
            buffer: volume.buffer,
            client,
            seed: seed++,
            stop,
            steps,
          },
        },
      )
      worker.on('error', (e) => errors.push(e))
      const exited = new Promise<void>((resolve) =>
        worker.on('exit', () => {
          volume.detach(client)
          resolve()
        }),
      )
      await new Promise((resolve) => {
        worker.once('message', resolve)
        worker.once('exit', resolve)
      })
      return { worker, exited }
    }

    // some work through, others are killed in the middle of it
    const steady = await Promise.all([1, 2, 3].map(() => start(Infinity)))
    for (let round = 0; round < 40; round++) {
      const victims = await Promise.all([1, 2].map(() => start(Infinity)))
      await new Promise((resolve) => setTimeout(resolve, 5 + (round % 7) * 3))
      await Promise.all(victims.map((v) => v.worker.terminate()))
      await Promise.all(victims.map((v) => v.exited))
    }
    Atomics.store(new Int32Array(stop), 0, 1)
    await Promise.all(steady.map((s) => s.exited))
    // (detach() may have put off a part of its work)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(errors).toEqual([])
    expect(volume.check()).toEqual([])
  }, 120_000)
})

describe('PGlite on SharedMemFS', () => {
  it('runs, and finds the database again', async () => {
    const fs = new SharedMemFS()
    const pg = await PGlite.create({ fs })
    await pg.exec(`
      CREATE TABLE t (id int PRIMARY KEY, v text);
      INSERT INTO t SELECT i, repeat('x', i % 100) FROM generate_series(1, 20000) i;
      CREATE INDEX ON t (v);
      DELETE FROM t WHERE id % 2 = 0;
    `)
    await pg.exec('VACUUM FULL t')
    await pg.exec('CHECKPOINT')
    await pg.close()
    expect(fs.volume.check()).toEqual([])

    // another object on the same memory
    const again = await PGlite.create({
      fs: new SharedMemFS({ buffer: fs.buffer }),
    })
    const { rows } = await again.query(
      'SELECT count(*)::int AS n, sum(length(v))::int AS s FROM t',
    )
    expect(rows).toEqual([{ n: 10_000, s: 500_000 }])
    await again.close()
    expect(fs.volume.check()).toEqual([])
  })

  it('tells a missing file from a file that went away while listing', async () => {
    const pg = await PGlite.create({ fs: new SharedMemFS() })
    const list = (dir: string, missingOk: boolean) =>
      pg.query(`SELECT pg_ls_dir('${dir}', ${missingOk}, false)`)
    // (the directory was read: what it does not have is still just missing)
    expect((await list('.', false)).rows.length).toBeGreaterThan(10)
    expect((await list('missing', true)).rows).toEqual([])
    await expect(list('missing', false)).rejects.toThrow(
      /No such file or directory/,
    )
    await pg.close()
  })

  it('only reads links as links', async () => {
    const pg = await PGlite.create({ fs: new SharedMemFS() })
    const FS = pg.Module.FS
    const dir = '/pglite/data'
    FS.symlink('PG_VERSION', `${dir}/link`)
    expect(FS.readlink(`${dir}/link`)).toMatch(/PG_VERSION$/)
    for (const path of [dir, `${dir}/PG_VERSION`]) {
      expect(() => FS.readlink(path)).toThrow(
        expect.objectContaining({ errno: 28 }),
      )
    }
    await pg.close()
  })

  it('dumps the database and loads a dump', async () => {
    const pg = await PGlite.create({ fs: new SharedMemFS() })
    await pg.exec('CREATE TABLE t AS SELECT 42 AS v')
    const dump = await pg.dumpDataDir()
    await pg.close()

    const fromMemory = await PGlite.create({ loadDataDir: dump })
    expect((await fromMemory.query('SELECT v FROM t')).rows).toEqual([
      { v: 42 },
    ])
    await fromMemory.close()

    const shared = await PGlite.create({
      fs: new SharedMemFS(),
      loadDataDir: dump,
    })
    expect((await shared.query('SELECT v FROM t')).rows).toEqual([{ v: 42 }])
    await shared.close()
  })

  it('can be cloned', async () => {
    const pg = await PGlite.create({ fs: new SharedMemFS() })
    await pg.exec('CREATE TABLE t AS SELECT 1 AS v')
    const clone = await pg.clone()
    await clone.exec('INSERT INTO t VALUES (2)')
    const count = 'SELECT count(*)::int AS n FROM t'
    expect((await clone.query(count)).rows).toEqual([{ n: 2 }])
    expect((await pg.query(count)).rows).toEqual([{ n: 1 }])
    await clone.close()
    await pg.close()
  })

  it('reports a full volume as an error and goes on', async () => {
    const pg = await PGlite.create({
      fs: new SharedMemFS({ maxSize: 96 * MB }),
    })
    // (unlogged: running out of space for WAL is fatal for any Postgres)
    await pg.exec('CREATE UNLOGGED TABLE t (v text)')
    await expect(
      pg.exec(`
        ALTER TABLE t ALTER v SET STORAGE EXTERNAL;
        INSERT INTO t SELECT repeat('x', 1000000) FROM generate_series(1, 200);
      `),
    ).rejects.toThrow(/No space left on device/)
    expect((await pg.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }])
    await pg.close()
  })
})
