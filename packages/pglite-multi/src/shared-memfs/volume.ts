/**
 * A file system in one SharedArrayBuffer, used by several threads at once.
 *
 * This is the storage of SharedMemFS and knows nothing of Emscripten or
 * Postgres. Every thread opens the same buffer with a `SharedVolume` of its
 * own. All state is in the buffer: what a thread changes, the others see
 * at once.
 *
 * Layout, in blocks of 8 kB (the size of a Postgres page):
 *
 *   0      header: lock, free lists, clients
 *   1-2    undo log
 *   3-10   hash table of the directory entries: (directory, name) -> entry
 *   11-    blocks of inodes, of directory entries, and the data of files
 *
 * Rules that keep it consistent:
 * - One lock for everything that changes the structure: names, sizes, which
 *   blocks a file has, who has it open. Reading, and writing to blocks a
 *   file already has, takes no lock: as on a real system, processes that
 *   read and write the same bytes at the same time have to coordinate.
 *   The same goes for truncating a file others are writing to.
 * - A thread can be killed at any point. Every word of the structure is
 *   noted in the undo log before it changes (`#set`), so that whoever
 *   cleans up after the thread (`detach`) can take back what it left half
 *   done.
 * - An inode has a bit for every client that has it open. A deleted file
 *   goes away when the last bit does.
 */

const BLOCK_SIZE = 8192
const BLOCK_WORDS = BLOCK_SIZE / 4

// ---- header (words)
const MAGIC = 0x50474c53
const VERSION = 1
const H_MAGIC = 0
const H_VERSION = 1
/** 0, or the client that holds the lock, plus one */
const H_LOCK = 2
const H_LOCK_WAITERS = 3
/** Blocks that were used and are free: a list through their first word */
const H_FREE_BLOCK = 4
const H_FREE_BLOCKS = 5
/** Blocks from this one on were never used */
const H_NBLOCKS = 6
const H_FREE_INODE = 7
const H_INODE_BLOCKS = 8
const H_FREE_ENTRY = 9
const H_ENTRY_BLOCKS = 10
const H_ROOT = 11
/** Entries in the undo log. 0: no change is under way */
const H_LOG_COUNT = 12
const H_GENERATION = 13
/** One word per client, not 0 if it is in use */
const H_CLIENTS = 16
const MAX_CLIENTS = 128

// ---- undo log: pairs of a word and its old value
const LOG = BLOCK_WORDS
const LOG_MAX = BLOCK_WORDS
// A change that can be split is committed once the log is this full. The
// rest is more than any step in between adds.
const LOG_SPLIT = LOG_MAX - 64

const HASH = 3 * BLOCK_WORDS
const HASH_SIZE = 8 * BLOCK_WORDS
const FIRST_BLOCK = 11

// ---- inode: 32 words. Its number is its place in the buffer. The first one
// of every block is not an inode, it links the blocks of inodes.
const INODE_WORDS = 32
/** Type and permissions, 0 if the inode is free */
const I_MODE = 0
/** Number of names: 0 or 1. Of a free inode: the next free one */
const I_NLINK = 1
/** Changes when the inode is used again for another file */
const I_GENERATION = 2
const I_SIZE = 4
const I_MTIME = 6
const I_CTIME = 8
const I_ATIME = 10
/** Of a directory: its entries */
const I_FIRST = 12
const I_LAST = 13
/** The blocks: 12 direct, then through one and through two levels */
const I_DIRECT = 14
const NDIRECT = 12
const I_INDIRECT = 26
const I_INDIRECT2 = 27
/** One bit per client that has the file open */
const I_OPENERS = 28
const OPENER_WORDS = MAX_CLIENTS / 32

// ---- directory entry: 72 words
const ENTRY_WORDS = 72
const ENTRIES_PER_BLOCK = 28
/** Next one in the hash chain, or in the list of free ones */
const E_NEXT = 0
const E_PARENT = 1
const E_INODE = 2
/** Neighbours in the directory */
const E_AFTER = 3
const E_BEFORE = 4
const E_HASH = 5
const E_NAME_LENGTH = 6
const E_NAME = 7
const MAX_NAME = 255

const MB = 1024 * 1024
const MAX_FILE_SIZE = 4096 * MB - BLOCK_SIZE
/** What words (32 bits, signed) can address */
const MAX_VOLUME_SIZE = 8192 * MB
const DEFAULT_MAX_SIZE = 4096 * MB
const INITIAL_SIZE = 16 * MB

const S_IFMT = 0o170000
export const S_IFDIR = 0o040000
export const S_IFREG = 0o100000
export const S_IFLNK = 0o120000

/** Error numbers, as Emscripten (WASI) has them */
export const Errno = {
  EBUSY: 10,
  EEXIST: 20,
  EFBIG: 22,
  EINVAL: 28,
  EISDIR: 31,
  ENAMETOOLONG: 37,
  ENODEV: 43,
  ENOENT: 44,
  ENOSPC: 51,
  ENOTDIR: 54,
  ENOTEMPTY: 55,
} as const

export class VolumeError extends Error {
  constructor(
    readonly code: keyof typeof Errno,
    detail = '',
  ) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'VolumeError'
  }
  get errno(): number {
    return Errno[this.code]
  }
}

/** A file or directory. Stays the same file whatever happens to its name. */
export interface FileRef {
  ino: number
  generation: number
}

export interface FileInfo extends FileRef {
  mode: number
  nlink: number
  size: number
  /** Milliseconds */
  atime: number
  mtime: number
  ctime: number
}

export interface SharedVolumeOptions {
  /** An existing volume, of this thread or another one. Default: a new one */
  buffer?: SharedArrayBuffer
  /**
   * The most a new volume can grow to, in bytes, at most 8 GB. It only takes
   * the memory it needs, but does not give memory back. Default: 4 GB, or
   * less where so much cannot be reserved.
   */
  maxSize?: number
  /** Which client this is, if another thread did `attach()` for it */
  client?: number
  /**
   * How long to wait for the lock, in milliseconds, before failing with
   * EBUSY. Default: forever. The thread that cleans up after others
   * (`detach`) must not wait forever: one of them may hold the lock.
   */
  lockTimeout?: number
}

type GrowableBuffer = SharedArrayBuffer & {
  readonly maxByteLength: number
  readonly growable: boolean
  grow(size: number): void
}

function reserve(maxSize: number | undefined): GrowableBuffer {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error(
      'SharedMemFS needs SharedArrayBuffer. In a browser, the page has to be ' +
        'cross-origin isolated.',
    )
  }
  if (!('grow' in SharedArrayBuffer.prototype)) {
    throw new Error('SharedMemFS needs growable SharedArrayBuffers')
  }
  const create = (max: number) =>
    new (SharedArrayBuffer as any)(Math.min(INITIAL_SIZE, max), {
      maxByteLength: max,
    }) as GrowableBuffer
  if (maxSize !== undefined) {
    const max = Math.floor(maxSize / BLOCK_SIZE) * BLOCK_SIZE
    if (!(max >= MB && max <= MAX_VOLUME_SIZE)) {
      throw new Error('maxSize must be between 1 MB and 8 GB')
    }
    return create(max)
  }
  for (let max = DEFAULT_MAX_SIZE; ; max /= 2) {
    try {
      return create(max)
    } catch (e) {
      if (max <= 256 * MB) throw e
    }
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export class SharedVolume {
  readonly buffer: SharedArrayBuffer
  /** The number of this client: who holds the lock, who has a file open */
  readonly client: number
  readonly root: FileRef
  readonly #lockTimeout: number
  #i32!: Int32Array
  #u8!: Uint8Array
  #f64!: Float64Array

  constructor(options: SharedVolumeOptions = {}) {
    this.#lockTimeout = options.lockTimeout ?? Infinity
    this.buffer = options.buffer ?? reserve(options.maxSize)
    this.#refresh()
    const i32 = this.#i32
    if (!options.buffer) {
      i32[H_VERSION] = VERSION
      i32[H_NBLOCKS] = FIRST_BLOCK
      i32[H_MAGIC] = MAGIC
    } else if (i32[H_MAGIC] !== MAGIC || i32[H_VERSION] !== VERSION) {
      throw new Error('The buffer is not a SharedMemFS volume')
    }
    this.client = options.client ?? this.attach()
    if (!options.buffer) {
      this.#change(() => {
        // (Postgres wants its directory to be private)
        this.#set(H_ROOT, this.#newInode(S_IFDIR | 0o700))
      })
    }
    this.root = this.#ref(this.#i32[H_ROOT])
  }

  // ---------- memory ----------

  #refresh() {
    // Views of a fixed length, replaced when the buffer has grown
    const size = this.buffer.byteLength
    this.#i32 = new Int32Array(this.buffer, 0, size / 4)
    this.#u8 = new Uint8Array(this.buffer, 0, size)
    this.#f64 = new Float64Array(this.buffer, 0, size / 8)
  }

  /** The bytes of the volume, with at least this block in them */
  #bytes(block: number): Uint8Array {
    if ((block + 1) * BLOCK_SIZE > this.#u8.length) this.#refresh()
    return this.#u8
  }

  // ---------- the lock and changes ----------

  #lock() {
    const me = this.client + 1
    if (Atomics.compareExchange(this.#i32, H_LOCK, 0, me) !== 0) {
      this.#waitForLock(me)
    }
    if (this.buffer.byteLength !== this.#u8.length) this.#refresh()
  }

  #waitForLock(me: number) {
    const i32 = this.#i32
    for (let i = 0; i < 100; i++) {
      if (Atomics.compareExchange(i32, H_LOCK, 0, me) === 0) return
    }
    const giveUp = performance.now() + this.#lockTimeout
    Atomics.add(i32, H_LOCK_WAITERS, 1)
    try {
      for (;;) {
        const owner = Atomics.compareExchange(i32, H_LOCK, 0, me)
        if (owner === 0) return
        const left = giveUp - performance.now()
        if (left <= 0) throw new VolumeError('EBUSY', 'the volume is locked')
        try {
          Atomics.wait(i32, H_LOCK, owner, Math.min(left, 1000))
        } catch {
          // the main thread of a browser may not wait: try again at once
        }
      }
    } finally {
      Atomics.sub(i32, H_LOCK_WAITERS, 1)
    }
  }

  #unlock() {
    Atomics.store(this.#i32, H_LOCK, 0)
    if (Atomics.load(this.#i32, H_LOCK_WAITERS) > 0) {
      Atomics.notify(this.#i32, H_LOCK, 1)
    }
  }

  #locked<T>(read: () => T): T {
    this.#lock()
    try {
      return read()
    } finally {
      this.#unlock()
    }
  }

  /** Change the structure: either everything `change` does happens or nothing */
  #change<T>(change: () => T): T {
    this.#lock()
    try {
      const result = change()
      this.#commit()
      return result
    } catch (e) {
      this.#rollback()
      throw e
    } finally {
      this.#unlock()
    }
  }

  /** Change a word of the structure, in a way that can be taken back */
  #set(word: number, value: number) {
    const i32 = this.#i32
    const n = i32[H_LOG_COUNT]
    if (n >= LOG_MAX) throw new Error('SharedMemFS: the undo log is full')
    i32[LOG + 2 * n] = word
    i32[LOG + 2 * n + 1] = i32[word]
    Atomics.store(i32, H_LOG_COUNT, n + 1)
    Atomics.store(i32, word, value)
  }

  /** What was done up to here stays. The lock is still held. */
  #commit() {
    Atomics.store(this.#i32, H_LOG_COUNT, 0)
  }

  #commitIfFull() {
    if (this.#i32[H_LOG_COUNT] >= LOG_SPLIT) this.#commit()
  }

  #rollback() {
    const i32 = this.#i32
    for (let n = i32[H_LOG_COUNT] - 1; n >= 0; n--) {
      Atomics.store(i32, i32[LOG + 2 * n], i32[LOG + 2 * n + 1])
      Atomics.store(i32, H_LOG_COUNT, n)
    }
  }

  // ---------- blocks ----------

  /** A block for the caller, with anything in it */
  #newBlock(): number {
    const i32 = this.#i32
    const free = i32[H_FREE_BLOCK]
    if (free) {
      const next = i32[free * BLOCK_WORDS]
      // the caller overwrites the link: note it
      this.#set(free * BLOCK_WORDS, 0)
      this.#set(H_FREE_BLOCK, next)
      this.#set(H_FREE_BLOCKS, i32[H_FREE_BLOCKS] - 1)
      return free
    }
    const block = i32[H_NBLOCKS]
    const size = this.buffer.byteLength
    if ((block + 1) * BLOCK_SIZE > size) {
      const buffer = this.buffer as GrowableBuffer
      const step = Math.max(INITIAL_SIZE, size / 8)
      const larger = Math.min(
        Math.ceil((size + step) / BLOCK_SIZE) * BLOCK_SIZE,
        buffer.maxByteLength,
      )
      if (larger <= size) throw new VolumeError('ENOSPC')
      try {
        buffer.grow(larger)
      } catch {
        throw new VolumeError('ENOSPC', 'the buffer cannot grow')
      }
      this.#refresh()
    }
    this.#set(H_NBLOCKS, block + 1)
    return block
  }

  #newZeroedBlock(): number {
    const block = this.#newBlock()
    this.#u8.fill(0, block * BLOCK_SIZE, (block + 1) * BLOCK_SIZE)
    return block
  }

  /** Free the block this word points to */
  #freeBlockAt(word: number) {
    const i32 = this.#i32
    const block = i32[word]
    this.#set(word, 0)
    this.#set(block * BLOCK_WORDS, i32[H_FREE_BLOCK])
    this.#set(H_FREE_BLOCK, block)
    this.#set(H_FREE_BLOCKS, i32[H_FREE_BLOCKS] + 1)
  }

  /** The block of a file at this index, 0 if it has none (a hole) */
  #blockAt(inode: number, index: number): number {
    let i32 = this.#i32
    if (index < NDIRECT) return Atomics.load(i32, inode + I_DIRECT + index)
    index -= NDIRECT
    let table: number
    if (index < BLOCK_WORDS) {
      table = Atomics.load(i32, inode + I_INDIRECT)
    } else {
      index -= BLOCK_WORDS
      const tables = Atomics.load(i32, inode + I_INDIRECT2)
      if (!tables) return 0
      this.#bytes(tables)
      i32 = this.#i32
      table = Atomics.load(
        i32,
        tables * BLOCK_WORDS + Math.floor(index / BLOCK_WORDS),
      )
      index %= BLOCK_WORDS
    }
    if (!table) return 0
    this.#bytes(table)
    return Atomics.load(this.#i32, table * BLOCK_WORDS + index)
  }

  /** The word that says which block a file has at this index */
  #blockWord(inode: number, index: number): number {
    if (index < NDIRECT) return inode + I_DIRECT + index
    index -= NDIRECT
    const table = (word: number) => {
      if (!this.#i32[word]) this.#set(word, this.#newZeroedBlock())
      return this.#i32[word] * BLOCK_WORDS
    }
    if (index < BLOCK_WORDS) return table(inode + I_INDIRECT) + index
    index -= BLOCK_WORDS
    const word = table(inode + I_INDIRECT2) + Math.floor(index / BLOCK_WORDS)
    return table(word) + (index % BLOCK_WORDS)
  }

  /**
   * Free the blocks of a file from this index on. Done in steps if there are
   * many: the file must not need them anymore (its size says so).
   */
  #freeBlocks(inode: number, from: number) {
    const i32 = this.#i32
    for (let i = from; i < NDIRECT; i++) {
      if (i32[inode + I_DIRECT + i]) this.#freeBlockAt(inode + I_DIRECT + i)
    }
    const freeTable = (word: number, levels: number, from: number) => {
      const table = i32[word] * BLOCK_WORDS
      if (!table) return
      const span = levels === 2 ? BLOCK_WORDS : 1
      for (let i = Math.max(0, Math.floor(from / span)); i < BLOCK_WORDS; i++) {
        if (!i32[table + i]) continue
        if (levels === 2) freeTable(table + i, 1, from - i * span)
        else this.#freeBlockAt(table + i)
        this.#commitIfFull()
      }
      if (from <= 0) this.#freeBlockAt(word)
      this.#commitIfFull()
    }
    freeTable(inode + I_INDIRECT, 1, from - NDIRECT)
    freeTable(inode + I_INDIRECT2, 2, from - NDIRECT - BLOCK_WORDS)
    this.#commit()
  }

  // ---------- inodes ----------

  #newInode(mode: number): number {
    if (!this.#i32[H_FREE_INODE]) {
      const block = this.#newZeroedBlock()
      const i32 = this.#i32
      const first = (block * BLOCK_WORDS) / INODE_WORDS
      const last = first + BLOCK_WORDS / INODE_WORDS - 1
      for (let ino = first + 1; ino < last; ino++) {
        i32[ino * INODE_WORDS + I_NLINK] = ino + 1
      }
      i32[block * BLOCK_WORDS] = i32[H_INODE_BLOCKS]
      this.#set(H_INODE_BLOCKS, block)
      this.#set(H_FREE_INODE, first + 1)
    }
    const i32 = this.#i32
    const ino = i32[H_FREE_INODE]
    const inode = ino * INODE_WORDS
    this.#set(H_FREE_INODE, i32[inode + I_NLINK])
    i32.fill(0, inode + I_GENERATION, inode + INODE_WORDS)
    this.#set(H_GENERATION, (i32[H_GENERATION] + 1) | 0)
    i32[inode + I_GENERATION] = i32[H_GENERATION]
    const now = Date.now()
    this.#f64[(inode + I_ATIME) / 2] = now
    this.#f64[(inode + I_MTIME) / 2] = now
    this.#f64[(inode + I_CTIME) / 2] = now
    this.#set(inode + I_NLINK, 1)
    this.#set(inode + I_MODE, mode)
    return ino
  }

  #isOpen(inode: number): boolean {
    for (let w = 0; w < OPENER_WORDS; w++) {
      if (this.#i32[inode + I_OPENERS + w]) return true
    }
    return false
  }

  /** Free a file that has no name anymore, if nobody has it open either */
  #freeIfUnused(inode: number) {
    const i32 = this.#i32
    if (i32[inode + I_NLINK] !== 0 || this.#isOpen(inode)) return
    // what led here stays: the blocks are freed in steps. If that is cut
    // short, detach() finds the inode and goes on.
    this.#commit()
    this.#freeBlocks(inode, 0)
    this.#set(inode + I_NLINK, i32[H_FREE_INODE])
    this.#set(inode + I_MODE, 0)
    this.#set(H_FREE_INODE, inode / INODE_WORDS)
    this.#commit()
  }

  #ref(ino: number): FileRef {
    return {
      ino,
      generation: this.#i32[ino * INODE_WORDS + I_GENERATION],
    }
  }

  /** Where the inode is. Fails if the file is gone. */
  #inode(file: FileRef): number {
    const inode = file.ino * INODE_WORDS
    if (
      this.#i32[inode + I_GENERATION] !== file.generation ||
      this.#i32[inode + I_MODE] === 0
    ) {
      throw new VolumeError('ENOENT')
    }
    return inode
  }

  #directory(file: FileRef): number {
    const inode = this.#inode(file)
    if ((this.#i32[inode + I_MODE] & S_IFMT) !== S_IFDIR) {
      throw new VolumeError('ENOTDIR')
    }
    return inode
  }

  #size(inode: number): number {
    return Atomics.load(this.#i32, inode + I_SIZE) >>> 0
  }

  #info(inode: number): FileInfo {
    const i32 = this.#i32
    const f64 = this.#f64
    return {
      ino: inode / INODE_WORDS,
      generation: i32[inode + I_GENERATION],
      mode: i32[inode + I_MODE],
      nlink: i32[inode + I_NLINK],
      size: this.#size(inode),
      atime: f64[(inode + I_ATIME) / 2],
      mtime: f64[(inode + I_MTIME) / 2],
      ctime: f64[(inode + I_CTIME) / 2],
    }
  }

  // ---------- directory entries ----------

  #name(name: string): Uint8Array {
    const bytes = encoder.encode(name)
    if (bytes.length > MAX_NAME) throw new VolumeError('ENAMETOOLONG', name)
    return bytes
  }

  #hash(parent: number, name: Uint8Array): number {
    let h = 0x811c9dc5 ^ parent
    for (let i = 0; i < name.length; i++) {
      h = Math.imul(h ^ name[i], 0x01000193)
    }
    return (h ^ (h >>> 15)) & (HASH_SIZE - 1)
  }

  #findEntry(parent: number, name: Uint8Array): number {
    const i32 = this.#i32
    const u8 = this.#u8
    let entry = i32[HASH + this.#hash(parent, name)]
    next: for (; entry; entry = i32[entry + E_NEXT]) {
      if (
        i32[entry + E_PARENT] !== parent ||
        i32[entry + E_NAME_LENGTH] !== name.length
      ) {
        continue
      }
      const at = (entry + E_NAME) * 4
      for (let i = 0; i < name.length; i++) {
        if (u8[at + i] !== name[i]) continue next
      }
      return entry
    }
    return 0
  }

  #entryName(entry: number): string {
    const at = (entry + E_NAME) * 4
    // (TextDecoder takes no shared memory: slice() copies)
    return decoder.decode(
      new Uint8Array(
        this.#u8.subarray(at, at + this.#i32[entry + E_NAME_LENGTH]),
      ),
    )
  }

  #addEntry(dir: number, name: Uint8Array, ino: number) {
    if (!this.#i32[H_FREE_ENTRY]) {
      const block = this.#newZeroedBlock()
      const i32 = this.#i32
      const first = block * BLOCK_WORDS
      for (let i = 0; i < ENTRIES_PER_BLOCK - 1; i++) {
        i32[first + i * ENTRY_WORDS + E_NEXT] = first + (i + 1) * ENTRY_WORDS
      }
      // the last word links the blocks of entries
      i32[first + BLOCK_WORDS - 1] = i32[H_ENTRY_BLOCKS]
      this.#set(H_ENTRY_BLOCKS, block)
      this.#set(H_FREE_ENTRY, first)
    }
    const i32 = this.#i32
    const entry = i32[H_FREE_ENTRY]
    this.#set(H_FREE_ENTRY, i32[entry + E_NEXT])
    const parent = dir / INODE_WORDS
    const bucket = HASH + this.#hash(parent, name)
    const last = i32[dir + I_LAST]
    this.#set(entry + E_NEXT, i32[bucket])
    i32[entry + E_PARENT] = parent
    i32[entry + E_INODE] = ino
    i32[entry + E_AFTER] = 0
    i32[entry + E_BEFORE] = last
    i32[entry + E_HASH] = bucket
    i32[entry + E_NAME_LENGTH] = name.length
    this.#u8.set(name, (entry + E_NAME) * 4)
    this.#set(bucket, entry)
    this.#set(last ? last + E_AFTER : dir + I_FIRST, entry)
    this.#set(dir + I_LAST, entry)
    this.#touch(dir)
  }

  #removeEntry(dir: number, entry: number) {
    const i32 = this.#i32
    let link = i32[entry + E_HASH]
    while (i32[link] !== entry) link = i32[link] + E_NEXT
    this.#set(link, i32[entry + E_NEXT])
    const before = i32[entry + E_BEFORE]
    const after = i32[entry + E_AFTER]
    this.#set(before ? before + E_AFTER : dir + I_FIRST, after)
    this.#set(after ? after + E_BEFORE : dir + I_LAST, before)
    // #addEntry writes a free entry without noting it. Note what an undo
    // needs if the entry is used again in this very change (rename).
    for (const w of [E_PARENT, E_INODE, E_AFTER, E_BEFORE, E_HASH]) {
      this.#set(entry + w, 0)
    }
    this.#set(entry + E_NEXT, i32[H_FREE_ENTRY])
    this.#set(H_FREE_ENTRY, entry)
    this.#touch(dir)
  }

  #touch(inode: number) {
    const now = Date.now()
    this.#f64[(inode + I_MTIME) / 2] = now
    this.#f64[(inode + I_CTIME) / 2] = now
  }

  // ---------- names ----------

  /** The file of this name in a directory, undefined if there is none */
  lookup(dir: FileRef, name: string): FileInfo | undefined {
    const bytes = this.#name(name)
    return this.#locked(() => {
      this.#directory(dir)
      const entry = this.#findEntry(dir.ino, bytes)
      return entry
        ? this.#info(this.#i32[entry + E_INODE] * INODE_WORDS)
        : undefined
    })
  }

  /**
   * Create a file, directory or symbolic link (`mode` says which). Fails
   * if the name exists.
   * @param target What a symbolic link points to
   */
  create(dir: FileRef, name: string, mode: number, target = ''): FileInfo {
    const bytes = this.#name(name)
    return this.#change(() => {
      const parent = this.#directory(dir)
      // a directory that was removed, but is still known to somebody
      if (this.#i32[parent + I_NLINK] === 0) throw new VolumeError('ENOENT')
      if (this.#findEntry(dir.ino, bytes)) throw new VolumeError('EEXIST', name)
      const ino = this.#newInode(mode)
      const inode = ino * INODE_WORDS
      if (target) {
        const link = encoder.encode(target)
        if (link.length > BLOCK_SIZE) throw new VolumeError('ENAMETOOLONG')
        const block = this.#newZeroedBlock()
        this.#u8.set(link, block * BLOCK_SIZE)
        this.#set(inode + I_DIRECT, block)
        this.#set(inode + I_SIZE, link.length)
      }
      this.#addEntry(parent, bytes, ino)
      return this.#info(inode)
    })
  }

  /** Remove a name. The file goes away when nobody has it open anymore. */
  remove(dir: FileRef, name: string, directory: boolean) {
    const bytes = this.#name(name)
    this.#change(() => {
      const parent = this.#directory(dir)
      const entry = this.#findEntry(dir.ino, bytes)
      if (!entry) throw new VolumeError('ENOENT', name)
      const inode = this.#i32[entry + E_INODE] * INODE_WORDS
      this.#checkRemovable(inode, directory)
      this.#removeEntry(parent, entry)
      this.#set(inode + I_NLINK, 0)
      this.#freeIfUnused(inode)
    })
  }

  #checkRemovable(inode: number, directory: boolean) {
    if ((this.#i32[inode + I_MODE] & S_IFMT) === S_IFDIR) {
      if (!directory) throw new VolumeError('EISDIR')
      if (this.#i32[inode + I_FIRST]) throw new VolumeError('ENOTEMPTY')
    } else if (directory) {
      throw new VolumeError('ENOTDIR')
    }
  }

  /** Give a file another name, in place of the one that has it already */
  rename(dir: FileRef, name: string, newDir: FileRef, newName: string) {
    const from = this.#name(name)
    const to = this.#name(newName)
    this.#change(() => {
      const i32 = this.#i32
      const oldParent = this.#directory(dir)
      const newParent = this.#directory(newDir)
      if (i32[newParent + I_NLINK] === 0) throw new VolumeError('ENOENT')
      const entry = this.#findEntry(dir.ino, from)
      if (!entry) throw new VolumeError('ENOENT', name)
      const ino = i32[entry + E_INODE]
      const directory = (i32[ino * INODE_WORDS + I_MODE] & S_IFMT) === S_IFDIR
      const target = this.#findEntry(newDir.ino, to)
      const replaced = target ? i32[target + E_INODE] * INODE_WORDS : 0
      if (target) {
        if (target === entry) return
        this.#checkRemovable(replaced, directory)
        this.#removeEntry(newParent, target)
        this.#set(replaced + I_NLINK, 0)
      }
      // (in this order: the entry that is used again is the one of the
      // target, which has the same name, and not the one still to undo to)
      this.#addEntry(newParent, to, ino)
      this.#removeEntry(oldParent, entry)
      if (replaced) this.#freeIfUnused(replaced)
    })
  }

  /** The names in a directory */
  list(dir: FileRef): string[] {
    return this.#locked(() => {
      const i32 = this.#i32
      const names: string[] = []
      for (
        let entry = i32[this.#directory(dir) + I_FIRST];
        entry;
        entry = i32[entry + E_AFTER]
      ) {
        names.push(this.#entryName(entry))
      }
      return names
    })
  }

  // ---------- files ----------

  /**
   * This client has the file open: it stays until `close`, even without a
   * name. Opening it again makes no difference, the caller has to count.
   */
  open(file: FileRef) {
    this.#change(() => {
      const inode = this.#inode(file)
      // without a name and being open to nobody: about to be freed
      if (this.#i32[inode + I_NLINK] === 0 && !this.#isOpen(inode)) {
        throw new VolumeError('ENOENT')
      }
      const word = inode + I_OPENERS + (this.client >> 5)
      this.#set(word, this.#i32[word] | (1 << (this.client & 31)))
    })
  }

  close(file: FileRef) {
    this.#change(() => {
      const inode = this.#inode(file)
      this.#clearOpener(inode, this.client)
      this.#freeIfUnused(inode)
    })
  }

  #clearOpener(inode: number, client: number): boolean {
    const word = inode + I_OPENERS + (client >> 5)
    const bit = 1 << (client & 31)
    if (!(this.#i32[word] & bit)) return false
    this.#set(word, this.#i32[word] & ~bit)
    return true
  }

  info(file: FileRef): FileInfo {
    return this.#info(this.#inode(file))
  }

  size(file: FileRef): number {
    return this.#size(this.#inode(file))
  }

  setMode(file: FileRef, mode: number) {
    this.#change(() => {
      const word = this.#inode(file) + I_MODE
      this.#set(word, (this.#i32[word] & S_IFMT) | (mode & 0o7777))
    })
  }

  setTimes(file: FileRef, atime?: number, mtime?: number) {
    const inode = this.#inode(file)
    if (atime !== undefined) this.#f64[(inode + I_ATIME) / 2] = atime
    if (mtime !== undefined) this.#f64[(inode + I_MTIME) / 2] = mtime
    this.#f64[(inode + I_CTIME) / 2] = Date.now()
  }

  /** Read into `target` at `offset`. Returns how many bytes there were. */
  read(
    file: FileRef,
    target: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number {
    const inode = file.ino * INODE_WORDS
    const total = Math.min(length, this.#size(inode) - position)
    if (total <= 0) return 0
    for (let done = 0; done < total; ) {
      const at = position + done
      const inBlock = at % BLOCK_SIZE
      const n = Math.min(BLOCK_SIZE - inBlock, total - done)
      const block = this.#blockAt(inode, Math.floor(at / BLOCK_SIZE))
      if (block) {
        const start = block * BLOCK_SIZE + inBlock
        target.set(this.#bytes(block).subarray(start, start + n), offset + done)
      } else {
        target.fill(0, offset + done, offset + done + n)
      }
      done += n
    }
    return total
  }

  /** Write `source` from `offset` on. Returns how many bytes were written. */
  write(
    file: FileRef,
    source: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number {
    const inode = file.ino * INODE_WORDS
    let done = 0
    // what is there already, without the lock
    if (position + length <= this.#size(inode)) {
      while (done < length) {
        const at = position + done
        const block = this.#blockAt(inode, Math.floor(at / BLOCK_SIZE))
        if (!block) break
        const inBlock = at % BLOCK_SIZE
        const n = Math.min(BLOCK_SIZE - inBlock, length - done)
        this.#bytes(block).set(
          source.subarray(offset + done, offset + done + n),
          block * BLOCK_SIZE + inBlock,
        )
        done += n
      }
    }
    if (done < length) {
      done += this.#extend(
        file,
        source.subarray(offset + done, offset + length),
        position + done,
      )
    }
    this.#f64[(inode + I_MTIME) / 2] = Date.now()
    return done
  }

  /** Write where the file has no blocks yet, or past its end */
  #extend(file: FileRef, source: Uint8Array, position: number): number {
    if (position + source.length > MAX_FILE_SIZE) throw new VolumeError('EFBIG')
    let done = 0
    this.#lock()
    try {
      const inode = this.#inode(file)
      this.#clearTail(inode)
      // the size comes last: until then nobody reads what is being added
      const publish = (end: number) => {
        if (end > this.#size(inode)) this.#set(inode + I_SIZE, end | 0)
        this.#commit()
      }
      while (done < source.length) {
        const at = position + done
        const inBlock = at % BLOCK_SIZE
        const n = Math.min(BLOCK_SIZE - inBlock, source.length - done)
        const data = source.subarray(done, done + n)
        let word: number
        let fresh = 0
        try {
          word = this.#blockWord(inode, Math.floor(at / BLOCK_SIZE))
          if (!this.#i32[word]) {
            fresh = n === BLOCK_SIZE ? this.#newBlock() : this.#newZeroedBlock()
          }
        } catch (e) {
          // full: as write() does, keep what there was room for
          if (done === 0 || !(e instanceof VolumeError)) throw e
          break
        }
        const block = this.#i32[word]
        if (block) {
          this.#u8.set(data, block * BLOCK_SIZE + inBlock)
        } else {
          // a hole is in the middle of the file, where others read without
          // the lock: the block gets its content before its place
          this.#u8.set(data, fresh * BLOCK_SIZE + inBlock)
          this.#set(word, fresh)
        }
        done += n
        if (this.#i32[H_LOG_COUNT] >= LOG_SPLIT) publish(position + done)
      }
      publish(position + done)
    } catch (e) {
      this.#rollback()
      throw e
    } finally {
      this.#unlock()
    }
    return done
  }

  /** The file gets longer: what is in its last block past the end is zero */
  #clearTail(inode: number) {
    const size = this.#size(inode)
    const inBlock = size % BLOCK_SIZE
    if (inBlock === 0) return
    const block = this.#blockAt(inode, Math.floor(size / BLOCK_SIZE))
    if (block) {
      const start = block * BLOCK_SIZE
      this.#u8.fill(0, start + inBlock, start + BLOCK_SIZE)
    }
  }

  truncate(file: FileRef, size: number) {
    if (size > MAX_FILE_SIZE) throw new VolumeError('EFBIG')
    this.#change(() => {
      const inode = this.#inode(file)
      const old = this.#size(inode)
      if (size > old) this.#clearTail(inode)
      this.#set(inode + I_SIZE, size | 0)
      if (size < old) {
        this.#commit()
        this.#freeBlocks(inode, Math.ceil(size / BLOCK_SIZE))
      }
      this.#touch(inode)
    })
  }

  // ---------- by path, for the program around the processes ----------

  /** What is at this path. Symbolic links are not followed. */
  stat(path: string): FileInfo | undefined {
    let file: FileInfo | undefined = this.info(this.root)
    for (const name of path.split('/')) {
      if (!name) continue
      if ((file.mode & S_IFMT) !== S_IFDIR) return undefined
      file = this.lookup(file, name)
      if (!file) return undefined
    }
    return file
  }

  /** The content of a file, undefined if there is none */
  readFile(path: string): Uint8Array | undefined {
    const file = this.stat(path)
    if (!file || (file.mode & S_IFMT) !== S_IFREG) return undefined
    const content = new Uint8Array(file.size)
    // (it may have changed since)
    return content.subarray(0, this.read(file, content, 0, file.size, 0))
  }

  /** How much of the memory is in use */
  usage(): { used: number; allocated: number; max: number } {
    return this.#locked(() => ({
      used: (this.#i32[H_NBLOCKS] - this.#i32[H_FREE_BLOCKS]) * BLOCK_SIZE,
      allocated: this.buffer.byteLength,
      max: (this.buffer as GrowableBuffer).maxByteLength,
    }))
  }

  // ---------- clients ----------

  /** Get a client number, for this thread or for one about to start */
  attach(): number {
    for (let client = 0; client < MAX_CLIENTS; client++) {
      const word = H_CLIENTS + client
      if (Atomics.compareExchange(this.#i32, word, 0, 1) === 0) return client
    }
    throw new VolumeError('EBUSY', 'too many threads use the volume')
  }

  /**
   * The thread of this client is gone, whatever it was doing: take back a
   * change it left half done, release the lock, close its files.
   *
   * Only call this once the thread has really ended.
   */
  detach(client: number) {
    const me = this.client + 1
    const lock = Atomics.compareExchange(this.#i32, H_LOCK, client + 1, me)
    const died = lock === client + 1
    if (!died) {
      try {
        this.#lock()
      } catch (e) {
        if (!(e instanceof VolumeError)) throw e
        // Somebody else holds it: maybe a thread that has died as well, whose
        // turn comes when this one returns to its event loop.
        setTimeout(() => this.detach(client), 1)
        return
      }
    }
    try {
      if (this.buffer.byteLength !== this.#u8.length) this.#refresh()
      if (died) this.#rollback()
      this.#forEachInode((inode) => {
        const closed = this.#clearOpener(inode, client)
        this.#commit()
        if (died) {
          // it may have been freeing blocks, or a whole file
          const size = this.#size(inode)
          this.#freeBlocks(inode, Math.ceil(size / BLOCK_SIZE))
        }
        if (closed || died) this.#freeIfUnused(inode)
      })
      Atomics.store(this.#i32, H_CLIENTS + client, 0)
    } finally {
      this.#unlock()
    }
  }

  #forEachInode(visit: (inode: number) => void) {
    const i32 = this.#i32
    for (
      let block = i32[H_INODE_BLOCKS];
      block;
      block = i32[block * BLOCK_WORDS]
    ) {
      const first = block * BLOCK_WORDS
      for (
        let inode = first + INODE_WORDS;
        inode < first + BLOCK_WORDS;
        inode += INODE_WORDS
      ) {
        if (i32[inode + I_MODE] !== 0) visit(inode)
      }
    }
  }

  // ---------- for tests ----------

  /**
   * Check that the structure is sound: every block and entry is used exactly
   * once or free, every file has the names it should have. Returns what is
   * wrong. Nobody may be using the volume.
   */
  check(): string[] {
    const i32 = this.#i32
    const problems: string[] = []
    if (i32[H_LOCK]) problems.push(`locked by client ${i32[H_LOCK] - 1}`)
    if (i32[H_LOG_COUNT]) problems.push('a change is half done')

    const nblocks = i32[H_NBLOCKS]
    const uses = new Uint8Array(nblocks)
    const use = (block: number, what: string) => {
      if (block < FIRST_BLOCK || block >= nblocks) {
        problems.push(`${what}: block ${block} does not exist`)
        return false
      }
      if (uses[block]++) {
        problems.push(`${what}: block ${block} is used twice`)
        return false
      }
      return true
    }
    let free = 0
    for (let b = i32[H_FREE_BLOCK]; b; b = i32[b * BLOCK_WORDS]) {
      if (!use(b, 'free list')) break
      free++
    }
    if (free !== i32[H_FREE_BLOCKS]) {
      problems.push(`${free} free blocks, counted ${i32[H_FREE_BLOCKS]}`)
    }

    let inodes = 0
    let names = 0
    let entriesUsed = 0
    for (let b = i32[H_INODE_BLOCKS]; b; b = i32[b * BLOCK_WORDS]) {
      if (!use(b, 'inodes')) break
      inodes += BLOCK_WORDS / INODE_WORDS - 1
    }
    let entries = 0
    for (let b = i32[H_ENTRY_BLOCKS]; b; ) {
      if (!use(b, 'entries')) break
      entries += ENTRIES_PER_BLOCK
      b = i32[(b + 1) * BLOCK_WORDS - 1]
    }
    for (let ino = i32[H_FREE_INODE]; ino; ) {
      if (i32[ino * INODE_WORDS + I_MODE] || --inodes < 0) {
        problems.push(`free inode ${ino} is in use, or free twice`)
        break
      }
      ino = i32[ino * INODE_WORDS + I_NLINK]
    }
    this.#forEachInode((inode) => {
      inodes--
      const ino = inode / INODE_WORDS
      const blocks = Math.ceil(this.#size(inode) / BLOCK_SIZE)
      const walk = (word: number, levels: number, index: number) => {
        const b = i32[word]
        if (!b) return
        if (!use(b, `inode ${ino}`)) return
        if (index >= blocks) problems.push(`inode ${ino}: block past its end`)
        for (let i = 0; levels > 0 && i < BLOCK_WORDS; i++) {
          const span = levels === 2 ? BLOCK_WORDS : 1
          walk(b * BLOCK_WORDS + i, levels - 1, index + i * span)
        }
      }
      for (let i = 0; i < NDIRECT; i++) walk(inode + I_DIRECT + i, 0, i)
      walk(inode + I_INDIRECT, 1, NDIRECT)
      walk(inode + I_INDIRECT2, 2, NDIRECT + BLOCK_WORDS)

      if (ino !== i32[H_ROOT]) names += i32[inode + I_NLINK]
      if (i32[inode + I_NLINK] === 0 && !this.#isOpen(inode)) {
        problems.push(`inode ${ino} has no name and is not open`)
      }
      let before = 0
      for (let e = i32[inode + I_FIRST]; e; e = i32[e + E_AFTER]) {
        const name = this.#entryName(e)
        if (i32[e + E_BEFORE] !== before || i32[e + E_PARENT] !== ino) {
          problems.push(`entry ${name} of inode ${ino} is misplaced`)
          break
        }
        if (this.#findEntry(ino, encoder.encode(name)) !== e) {
          problems.push(`entry ${name} of inode ${ino} is not found by name`)
        }
        if (!i32[i32[e + E_INODE] * INODE_WORDS + I_MODE]) {
          problems.push(`entry ${name} of inode ${ino} leads to a free inode`)
        }
        before = e
        entriesUsed++
      }
      if (i32[inode + I_LAST] !== before) {
        problems.push(`inode ${ino}: wrong last entry`)
      }
    })
    if (inodes !== 0) problems.push(`${inodes} inodes are lost`)
    if (names !== entriesUsed) {
      problems.push(`${names} files with a name, ${entriesUsed} names`)
    }
    for (let e = i32[H_FREE_ENTRY]; e && entries >= 0; e = i32[e + E_NEXT]) {
      entries--
    }
    if (entries !== entriesUsed) problems.push('entries are lost or used twice')
    const lost = uses.subarray(FIRST_BLOCK).filter((n) => n === 0).length
    if (lost) problems.push(`${lost} blocks are lost`)
    return problems
  }
}
