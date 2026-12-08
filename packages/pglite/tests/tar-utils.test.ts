import { describe, it, expect } from 'vitest'
import {
  createTarball,
  dumpTar,
  loadTarBytes,
  prepareTarBytes,
} from '../src/fs/tarUtils'

function makeMockMemFS() {
  const root: any = {
    mode: 0o040755,
    contents: {},
    mtime: Date.now(),
    node_ops: null,
  }
  const node_ops = {
    mknod(parent: any, name: string, mode: number, _dev: number) {
      const node: any = {
        mode,
        contents: new Uint8Array(0),
        usedBytes: 0,
        mtime: Date.now(),
        atime: Date.now(),
      }
      parent.contents[name] = node
      return node
    },
  }
  root.node_ops = node_ops
  const makeDir = (parent: any, name: string, mode = 0o040755) => {
    const node: any = {
      mode,
      contents: {},
      mtime: Date.now(),
      atime: Date.now(),
      node_ops,
    }
    if (parent) parent.contents[name] = node
    return node
  }
  const lookup = (p: string) => {
    const parts = p.split('/').filter(Boolean)
    let cur = root
    for (const part of parts) {
      if (
        !cur.contents ||
        !Object.prototype.hasOwnProperty.call(cur.contents, part)
      ) {
        throw new Error('ENOENT: ' + p)
      }
      cur = cur.contents[part]
    }
    return { node: cur }
  }
  const mkdirTree = (p: string) => {
    const parts = p.split('/').filter(Boolean)
    let cur = root
    for (const part of parts) {
      if (!Object.prototype.hasOwnProperty.call(cur.contents, part)) {
        makeDir(cur, part)
      }
      cur = cur.contents[part]
    }
  }
  return {
    isDir: (m: number) => (m & 0o170000) === 0o040000,
    isFile: (m: number) => (m & 0o170000) === 0o100000,
    isLink: (m: number) => (m & 0o170000) === 0o120000,
    lookupPath: lookup,
    mkdirTree,
    unlink(p: string) {
      const idx = p.lastIndexOf('/')
      const parent = lookup(p.slice(0, idx)).node
      delete parent.contents[p.slice(idx + 1)]
    },
    symlink(target: string, p: string) {
      const idx = p.lastIndexOf('/')
      const parent = lookup(p.slice(0, idx)).node
      parent.contents[p.slice(idx + 1)] = {
        mode: 0o120777,
        link: target,
        mtime: Date.now(),
      }
    },
  } as any
}

function makeRawHeader(name: string, size = 0): Uint8Array {
  const buf = new Uint8Array(1536)
  const enc = new TextEncoder()
  buf.set(enc.encode(name), 0)
  buf.set(enc.encode('0000644\0'), 100)
  buf.set(enc.encode('0000000\0'), 108)
  buf.set(enc.encode('0000000\0'), 116)
  buf.set(enc.encode(size.toString(8).padStart(11, '0') + '\0'), 124)
  buf.set(enc.encode('00000000000\0'), 136)
  buf.fill(32, 148, 156)
  buf[156] = 48
  let sum = 0
  for (let i = 0; i < 512; i++) sum += buf[i]
  buf.set(enc.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148)
  return buf
}

describe('tarUtils', () => {
  it('roundtrips long ustar paths, UTF-8 names, empty files, large files, and negative mtime', async () => {
    const fs1 = makeMockMemFS()
    const longDir = '/data/dir_' + 'x'.repeat(60) + '/sub_' + 'y'.repeat(40)
    fs1.mkdirTree(longDir)
    const longNode = fs1
      .lookupPath(longDir)
      .node.node_ops.mknod(
        fs1.lookupPath(longDir).node,
        'file.txt',
        0o100644,
        0,
      )
    longNode.contents = new TextEncoder().encode('hello long path')
    longNode.usedBytes = longNode.contents.length
    longNode.mtime = -5000

    const dataNode = fs1.lookupPath('/data').node
    dataNode.node_ops.mknod(dataNode, 'empty.bin', 0o100600, 0)

    const utf8Node = dataNode.node_ops.mknod(
      dataNode,
      'café_日本語.txt',
      0o100644,
      0,
    )
    utf8Node.contents = new TextEncoder().encode('utf8 content')
    utf8Node.usedBytes = utf8Node.contents.length

    const largeNode = dataNode.node_ops.mknod(dataNode, 'big.bin', 0o100644, 0)
    largeNode.contents = new Uint8Array(70000).fill(42)
    largeNode.usedBytes = 70000

    const tarBytes = createTarball(fs1, '/data/')
    const fs2 = makeMockMemFS()
    loadTarBytes(fs2, tarBytes, '/restored')

    expect(
      new TextDecoder().decode(
        fs2.lookupPath(
          '/restored/dir_' +
            'x'.repeat(60) +
            '/sub_' +
            'y'.repeat(40) +
            '/file.txt',
        ).node.contents,
      ),
    ).toBe('hello long path')
    expect(
      new TextDecoder().decode(
        fs2.lookupPath('/restored/café_日本語.txt').node.contents,
      ),
    ).toBe('utf8 content')
    expect(fs2.lookupPath('/restored/big.bin').node.contents.length).toBe(70000)
    expect(fs2.lookupPath('/restored/empty.bin').node.contents.byteLength).toBe(
      0,
    )
    expect(fs2.lookupPath('/restored/empty.bin').node.contents.buffer).not.toBe(
      tarBytes.buffer,
    )

    // Verify uncompressed dumpTar zero-copy parts path too
    const blob = await dumpTar(fs1, '/data', 'test', 'none')
    const bytes = await prepareTarBytes(blob)
    const fs3 = makeMockMemFS()
    loadTarBytes(fs3, bytes, '/out')
    expect(fs3.lookupPath('/out/big.bin').node.contents[69999]).toBe(42)
  })

  it('throws instead of silently truncating unsplittable >100-byte filenames or long symlinks', () => {
    const fs1 = makeMockMemFS()
    fs1.mkdirTree('/bad')
    fs1
      .lookupPath('/bad')
      .node.node_ops.mknod(
        fs1.lookupPath('/bad').node,
        'a'.repeat(110),
        0o100644,
        0,
      )
    expect(() => createTarball(fs1, '/bad')).toThrow(
      /cannot fit in ustar header/,
    )

    const fs2 = makeMockMemFS()
    fs2.mkdirTree('/badlink')
    fs2.symlink('t'.repeat(105), '/badlink/link')
    expect(() => createTarball(fs2, '/badlink')).toThrow(
      /symlink target too long/,
    )
  })

  it('rejects corrupted header checksums and truncated archives', () => {
    const fs1 = makeMockMemFS()
    fs1.mkdirTree('/data')
    const n = fs1
      .lookupPath('/data')
      .node.node_ops.mknod(fs1.lookupPath('/data').node, 'a.txt', 0o100644, 0)
    n.contents = new Uint8Array(1024).fill(7)
    n.usedBytes = 1024

    const tarBytes = createTarball(fs1, '/data')

    const badSum = tarBytes.slice()
    badSum[10] ^= 0xff
    expect(() => loadTarBytes(makeMockMemFS(), badSum, '/x')).toThrow(
      /Invalid tar header checksum/,
    )

    const truncated = tarBytes.subarray(0, 600)
    expect(() => loadTarBytes(makeMockMemFS(), truncated, '/x')).toThrow(
      /Truncated tar archive/,
    )
  })

  it('normalizes ./ prefixes and rejects path traversal entries', () => {
    const okTar = makeRawHeader('./sub/ok.txt', 0)
    const fsOk = makeMockMemFS()
    loadTarBytes(fsOk, okTar, '/root')
    expect(fsOk.lookupPath('/root/sub/ok.txt').node.usedBytes).toBe(0)

    const trav1 = makeRawHeader('../escape.txt', 0)
    expect(() => loadTarBytes(makeMockMemFS(), trav1, '/root')).toThrow(
      /path traversal/,
    )

    const trav2 = makeRawHeader('a/../../escape.txt', 0)
    expect(() => loadTarBytes(makeMockMemFS(), trav2, '/root')).toThrow(
      /path traversal/,
    )
  })
})
