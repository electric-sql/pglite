/**
 * Makes a SharedVolume a file system of an Emscripten module, as MEMFS and
 * NODEFS are.
 *
 * The nodes of the module only say which file of the volume they are: what
 * a file is and has can be changed by another thread at any time.
 */
import type { postgresMod } from '@electric-sql/pglite'
import {
  S_IFLNK,
  SharedVolume,
  VolumeError,
  type FileInfo,
  type FileRef,
} from './volume.js'

type PostgresMod = postgresMod.PostgresMod

// The types of Emscripten's FS do not have what a file system needs of it
interface Node extends FileRef {
  name: string
  mode: number
  parent: Node
  node_ops: object
  stream_ops: object
  /** The node of an open directory */
  listed?: boolean
}
interface Stream {
  fd: number
  node: Node
  position: number
}
interface Attributes {
  mode?: number
  size?: number
  timestamp?: number
  atime?: number | Date
  mtime?: number | Date
}

/**
 * Mount a volume in a module. To be called in `preRun`, once per module.
 */
export function mountSharedVolume(
  mod: PostgresMod,
  volume: SharedVolume,
  mountpoint: string,
) {
  const FS = mod.FS as any

  /** What fails in the volume fails in the module */
  function attempt<T>(operation: () => T): T {
    try {
      return operation()
    } catch (e) {
      if (!(e instanceof VolumeError)) throw e
      throw new FS.ErrnoError(e.errno)
    }
  }

  /**
   * The same, for a file the module has just looked up: if this fails, the
   * file may have appeared or gone in between.
   */
  let raced = false
  function attemptOnSeen<T>(operation: () => T): T {
    try {
      return attempt(operation)
    } catch (e) {
      raced = true
      throw e
    }
  }

  function createNode(parent: Node | null, name: string, file: FileInfo): Node {
    // Not FS.createNode(): it would keep the node to find it by its name
    const node = new FS.FSNode(parent, name, file.mode, 0)
    node.ino = file.ino
    node.generation = file.generation
    node.node_ops = node_ops
    node.stream_ops = stream_ops
    return node
  }

  // files this module has open: the volume only knows whether it has
  const opened = new Map<number, number>()

  function open(file: FileRef) {
    const count = opened.get(file.ino) ?? 0
    if (count === 0) volume.open(file)
    opened.set(file.ino, count + 1)
  }

  function close(file: FileRef) {
    const count = opened.get(file.ino)! - 1
    if (count > 0) {
      opened.set(file.ino, count)
    } else {
      opened.delete(file.ino)
      volume.close(file)
    }
  }

  // The module passes its memory, usually as an Int8Array. Copying between
  // arrays of the same type is faster.
  let memory = new Uint8Array(0)
  function bytesOf(buffer: ArrayBufferView): Uint8Array {
    if (buffer instanceof Uint8Array) return buffer
    if (
      memory.buffer !== buffer.buffer ||
      memory.byteOffset !== buffer.byteOffset ||
      memory.byteLength !== buffer.byteLength
    ) {
      memory = new Uint8Array(
        buffer.buffer,
        buffer.byteOffset,
        buffer.byteLength,
      )
    }
    return memory
  }

  const isDir = (node: Node) => FS.isDir(node.mode) as boolean

  const node_ops = {
    getattr(node: Node) {
      const info = attempt(() => volume.info(node))
      const size = isDir(node) ? 4096 : info.size
      return {
        dev: 1,
        ino: info.ino,
        mode: info.mode,
        nlink: info.nlink,
        uid: 0,
        gid: 0,
        rdev: 0,
        size,
        atime: new Date(info.atime),
        mtime: new Date(info.mtime),
        ctime: new Date(info.ctime),
        blksize: 4096,
        blocks: Math.ceil(size / 512),
      }
    },
    setattr(node: Node, attr: Attributes) {
      attemptOnSeen(() => {
        if (attr.mode !== undefined && attr.mode !== null) {
          volume.setMode(node, attr.mode)
          node.mode = attr.mode
        }
        if (attr.size !== undefined) volume.truncate(node, attr.size)
        const atime = attr.atime ?? attr.timestamp
        const mtime = attr.mtime ?? attr.timestamp
        if (atime !== undefined || mtime !== undefined) {
          volume.setTimes(
            node,
            atime === undefined ? undefined : Number(atime),
            mtime === undefined ? undefined : Number(mtime),
          )
        }
      })
    },
    lookup(parent: Node, name: string): Node {
      const file = attempt(() => volume.lookup(parent, name))
      if (file) return createNode(parent, name, file)
      // Reading a directory looks up every name it had. A file that is gone
      // since is left out if the error is EINVAL, and any other error ends
      // the reading (__syscall_getdents64).
      throw new FS.ErrnoError(parent.listed ? 28 : 44)
    },
    mknod(parent: Node, name: string, mode: number): Node {
      return createNode(
        parent,
        name,
        attemptOnSeen(() => volume.create(parent, name, mode)),
      )
    },
    rename(node: Node, newDir: Node, newName: string) {
      attempt(() => volume.rename(node.parent, node.name, newDir, newName))
      node.name = newName
    },
    unlink(parent: Node, name: string) {
      attempt(() => volume.remove(parent, name, false))
    },
    rmdir(parent: Node, name: string) {
      attempt(() => volume.remove(parent, name, true))
    },
    readdir(node: Node): string[] {
      return ['.', '..', ...attempt(() => volume.list(node))]
    },
    symlink(parent: Node, name: string, target: string): Node {
      return createNode(
        parent,
        name,
        attempt(() => volume.create(parent, name, S_IFLNK | 0o777, target)),
      )
    },
    readlink(node: Node): string {
      if (!FS.isLink(node.mode)) throw new FS.ErrnoError(28)
      const target = new Uint8Array(attempt(() => volume.size(node)))
      volume.read(node, target, 0, target.length, 0)
      return new TextDecoder().decode(target)
    },
  }

  const stream_ops = {
    open(stream: Stream) {
      if (isDir(stream.node)) {
        // (a view of the node: the one of the root is there for good)
        stream.node = Object.create(stream.node, { listed: { value: true } })
        return
      }
      try {
        attemptOnSeen(() => open(stream.node))
      } catch (e) {
        // (the module would keep the descriptor)
        FS.closeStream(stream.fd)
        throw e
      }
    },
    close(stream: Stream) {
      if (!isDir(stream.node)) attempt(() => close(stream.node))
    },
    dup(stream: Stream) {
      if (!isDir(stream.node)) attempt(() => open(stream.node))
    },
    read(
      stream: Stream,
      buffer: ArrayBufferView,
      offset: number,
      length: number,
      position: number,
    ): number {
      return volume.read(stream.node, bytesOf(buffer), offset, length, position)
    },
    write(
      stream: Stream,
      buffer: ArrayBufferView,
      offset: number,
      length: number,
      position: number,
    ): number {
      return attempt(() =>
        volume.write(stream.node, bytesOf(buffer), offset, length, position),
      )
    },
    llseek(stream: Stream, offset: number, whence: number): number {
      let position = offset
      if (whence === 1) position += stream.position
      else if (whence === 2 && !isDir(stream.node)) {
        position += volume.size(stream.node)
      }
      if (position < 0) throw new FS.ErrnoError(28)
      return position
    },
  }

  // The module remembers the files it has seen by their names, and would not
  // ask for them again. Here, another thread may have changed them since.
  const { lookupNode, hashAddNode, open: openFile } = FS
  FS.lookupNode = (parent: Node, name: string) =>
    parent.node_ops === node_ops
      ? node_ops.lookup(parent, name)
      : lookupNode.call(FS, parent, name)
  FS.hashAddNode = (node: Node) => {
    if (node.node_ops !== node_ops) hashAddNode.call(FS, node)
  }
  // Opening a file is several steps: look whether it exists, create or
  // truncate it, open it. If another thread creates or removes the file in
  // between, start over.
  FS.open = (path: string, flags: unknown, mode?: number) => {
    for (let attempts = 1; ; attempts++) {
      raced = false
      try {
        return openFile.call(FS, path, flags, mode)
      } catch (e) {
        if (!raced || attempts === 100) throw e
      }
    }
  }

  FS.mkdirTree(mountpoint)
  FS.mount(
    { mount: () => createNode(null, '/', volume.info(volume.root)) },
    {},
    mountpoint,
  )
}
