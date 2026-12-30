# Filesystems

PGlite has a virtual file system layer that allows it to run in environments that don't traditionally have filesystem access.

PGlite VFSs are under active development, and we plan to extend the range of options in future, as well as make it easy for users to create their own filesystems.

We would recommend using the IndexedDB VFS in the browser at the current time as the OPFS VFS is not supported by Safari.

## In-memory FS

The in-memory FS is the default when starting PGlite, and it is available on all platforms. All files are kept in memory and there is no persistence, other than calling [`pg.dumpDataDir()`](./api.md#dumpdatadir) and then using the [`loadDataDir`](./api.md#options) option at start.

To use the in-memory FS you can use one of these methods:

- Don't provide a `dataDir` option
  ```ts
  const pg = new PGlite()
  ```
- Set the `dataDir` to `memory://`
  ```ts
  const pg = new PGlite('memory://')
  ```
- Import and pass the FS explicitly
  ```ts
  import { MemoryFS } from '@electric-sql/pglite'
  const pg = new PGlite({
    fs: new MemoryFS(),
  })
  ```

### Platform Support

| Node | Bun | Deno | Chrome | Safari | Firefox |
| ---- | --- | ---- | ------ | ------ | ------- |
| ✓    | ✓   | ✓    | ✓      | ✓      | ✓       |

## Node FS

The Node FS uses the Node.js file system API to implement a VFS for PGLite. It is available in both Node and Bun.

To use the Node FS you can use one of these methods:

- Set the `dataDir` to a directory on your filesystem
  ```ts
  const pg = new PGlite('./path/to/datadir/')
  ```
- Import and pass the FS explicitly
  ```ts
  import { NodeFS } from '@electric-sql/pglite'
  const pg = new PGlite({
    fs: new NodeFS('./path/to/datadir/'),
  })
  ```

#### Platform Support

| Node | Bun | Deno | Chrome | Safari | Firefox |
| ---- | --- | ---- | ------ | ------ | ------- |
| ✓    | ✓   | ✓    |        |        |         |

### Reopening a database from another Node.js process

Use one PGlite instance at a time for a given data directory. Wait for [`pg.close()`](./api.md#close) to finish in the first process before opening that directory in the second.

Save this as `report.mjs` in a project with `@electric-sql/pglite` installed. Start with no `report-db` directory next to the script.

```js
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const dataDir = fileURLToPath(new URL('./report-db', import.meta.url))
const pg = await PGlite.create(dataDir)
try {
  if (process.argv[2] === 'save') {
    await pg.exec('CREATE TABLE report AS SELECT 2 AS overdue')
  } else {
    const { rows } = await pg.query('SELECT overdue FROM report')
    console.log(rows[0].overdue)
  }
} finally {
  await pg.close()
}
```

```sh
node report.mjs save && node report.mjs
```

The first process saves the count and closes the database. The second opens the same directory and prints `2`. Both processes use the directory next to the script, even if you change working directories.

## IndexedDB FS

The [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) FS persists the database to IndexedDB in the browser. It's a layer over the in-memory filesystem, loading all files for the database into memory on start, and flushing them to IndexedDB after each query if they have changed.

To use the IndexedDB FS you can use one of these methods:

- Set the `dataDir` with a `idb://` prefix, the database will be stored in an IndexedDB named with the path provided
  ```ts
  const pg = new PGlite('idb://my-database')
  ```
- Import and pass the FS explicitly
  ```ts
  import { IdbFs } from '@electric-sql/pglite'
  const pg = new PGlite({
    fs: new IdbFs('my-database'),
  })
  ```

The IndexedDB filesystem works at the file level, storing whole files (Postgres has a single file per table or index) as blobs in IndexedDB. Flushing whole files can take a few milliseconds after each query. To aid in building responsive apps we provide a `relaxedDurability` mode that can be [configured when starting](./api.md#options) PGlite. Under this mode, the results of a query are returned immediately, and the flush to IndexedDB is scheduled to occur asynchronously afterwards. Typically, this is immediately after the query returns with no delay.

### Sharing an IndexedDB database across tabs

Open only one PGlite instance per IndexedDB database at a time. Each instance loads its own copy of the files into memory. If two tabs open `idb://my-database` independently, a flush from one tab can overwrite changes made by the other.

To share the database across tabs on the same origin, use [`PGliteWorker` in each tab](./multi-tab-worker.md#passing-options-to-a-worker). Pass the same `dataDir` to each worker and use it when creating PGlite in `init`. By default, the worker module URL and `dataDir` determine which workers elect a single leader. If you set an explicit `id`, use the same one in every tab and a different one for each database.

### Sequences after a tab closes without `close()`

If a tab goes away before PGlite shuts down, Postgres runs crash recovery the next time the database is opened. Postgres logs the next 32 values of each sequence ahead of use, so after recovery a `SERIAL` column can skip ahead (ids 1, 34, 67). Ids stay unique, but they are not consecutive. To keep them in step, call [`pg.close()`](./api.md#close) before the page unloads, or run `CHECKPOINT` after the writes that matter. `CHECKPOINT` writes every changed file and this filesystem stores whole files, so avoid running it after every query.

[`dumpDataDir()`](./api.md#dumpdatadir) and [`clone()`](./api.md#clone) run `CHECKPOINT` first, so a dump or a clone does not skip values when it is loaded. Both take a `doCheckpoint` argument to skip it.

### Platform Support

| Node | Bun | Deno | Chrome | Safari | Firefox |
| ---- | --- | ---- | ------ | ------ | ------- |
|      |     |      | ✓      | ✓      | ✓       |

## OPFS AHP FS

The OPFS AHP filesystem is built on top of the [Origin Private Filesystem](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) in the browser and uses an "access handle pool". It is only available when PGlite is run in a Web Worker, this could be any worker you configure. We provide a [Multi Tab Worker](./multi-tab-worker.md) to aid in using PGlite from multiple tabs in the browser.

To use the OPFS AHP FS you can use one of these methods:

- Set the `dataDir` to a directory within the origins OPFS
  ```ts
  const pg = new PGlite('opfs-ahp://path/to/datadir/')
  ```
- Import and pass the FS explicitly
  ```ts
  import { OpfsAhpFS } from '@electric-sql/pglite/opfs-ahp'
  const pg = new PGlite({
    fs: new OpfsAhpFS('./path/to/datadir/'),
  })
  ```

### Platform Support

| Node | Bun | Deno | Chrome | Safari | Firefox |
| ---- | --- | ---- | ------ | ------ | ------- |
|      |     |      | ✓      |        | ✓       |

Unfortunately, Safari appears to have a limit of 252 open sync access handles, this prevents this VFS from working due to a standard Postgres install consisting of over 300 files.

### What is an "access handle pool"?

The Origin Private Filesystem API provides both asynchronous and synchronous methods, but the synchronous methods are limited to read, write and flush. You are unable to traverse the filesystem or open files synchronously. PGlite is a fully synchronous WASM build of Postgres and unable to call async APIs while handling a query. While it is possible to build an async WASM Postgres using [Asyncify](https://emscripten.org/docs/porting/asyncify.html), it adds significant overhead in both file size and performance.

To overcome these limitations, and to provide a fully synchronous file system to PGlite on top of OPFS, we use something called an "access handle pool". When you first start PGlite we open a pool of OPFS access handles with randomised file names; these are then allocated to files as needed. After each query, a pool maintenance job is scheduled that maintains its size. When you inspect the OPFS directory where the database is stored, you will not see the normal Postgres directory layout, but rather a pool of files and a state file containing the directory tree mapping along with file metadata.

The PGlite OPFS AHP FS is inspired by the [wa-sqlite](https://github.com/rhashimoto/wa-sqlite) access handle pool file system by [Roy Hashimoto](https://github.com/rhashimoto).

## MemfsFrontendFS - Virtual FS - experimental

This VFS is experimental, use at your own risk!

This experimental filesystem lets you plugin your own storage backing system. As the name suggests, it stores all data in memory but it also stores data in a `StorageBackend`. The `StorageBackend` is expected to implement the following interface:

```typescript
/**
 * Where a MemfsFrontendFS persists its files.
 */
export interface StorageBackend {
  /**
   * Called once, before the emscripten module starts.
   */
  init(): Promise<void>
  /**
   * List the persisted entries, parents before their children.
   */
  load(): AsyncIterable<StorageEntry>
  /**
   * Persist the changes of one flush. Never called concurrently, if it throws
   * the changes stay pending and are passed again with the next flush.
   */
  apply(
    changes: ChangeSet,
    options: { relaxedDurability: boolean },
  ): Promise<void>
  /**
   * Called once, after the final flush.
   */
  close(): Promise<void>
}
```

The `MemfsFrontendFS` works by initially loading all the data from the `StorageBackend` (`load()`). Any reads will return directly from the memory FS. All the writes will be queued and executed at the end of each query (through `apply()`).

If you want to implement your own FS, all you need to do is implement `StorageBackend` and pass it to `MemfsFrontendFS`. See for example `OpfsBackend` filesystem in `packages/pglite/src/fs/memfs2opfs.ts`.

## Memfs2OpfsFS - experimental

This filesystem is experimental, use at your own risk!

The `Memfs2OpfsFS` filesystem is built on top of `MemfsFrontendFS` in `packages/pglite/src/fs/memfs2opfs.ts`. The backing filesystem is, as the name suggests, [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system).

You can use it as a replacement for the above `OPFS-AHP`, the entire fs will be kept in memory but flushed to OPFS after each query. See a usage example in `packages/pglite/examples/memfs2opfs.html`.
