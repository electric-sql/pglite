---
outline: [2, 3]
---

# PGlite API

## Main Constructor

The main constructor is imported as:

```ts
import { PGlite } from '@electric-sql/pglite'
```

The preferred way to create a PGlite instance is with the `PGlite.create()` static method that returns a promise, resolving to the new PGlite instance.

`await PGlite.create(dataDir: string, options: PGliteOptions)`<br />
`await PGlite.create(options: PGliteOptions)`

There are a couple of advantages to using the static method:

- This awaits the [`.waitReady`](#waitready) promise, ensuring that the database has been fully initialised.
- When using TypeScript and extensions, the returned PGlite instance will have the extensions namespace on its type. This is not possible with the standard constructor due to TypesScript limitations.

A new PGlite instance can also be created using the `new PGlite()` constructor.

`new PGlite(dataDir: string, options: PGliteOptions)`<br/>
`new PGlite(options: PGliteOptions)`

#### `dataDir`

Path to the directory for storing the Postgres database. You can provide a URI scheme for various storage backends:

- `file://` or unprefixed<br />
  File system storage, available in Node and Bun.
- `idb://`<br />
  [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) storage, available in the browser.
- `memory://`<br />
  In-memory ephemeral storage, available in all platforms.

#### `options`

- `dataDir?: string`<br />
  The directory in which to store the Postgres database when not provided as the first argument.
- `debug?: 1-5`<br />
  the Postgres debug level. Logs are sent to the console.
- `relaxedDurability?: boolean`<br />
  Under relaxed durability mode, PGlite will not wait for flushes to storage to complete after each query before returning results. This is particularly useful when using the IndexedDB file system.
- `fs?: Filesystem`<br />
  The alternative to providing a dataDir with a filesystem prefix is to initialise a `Filesystem` yourself and provide it here. See [Filesystems](./filesystems.md)
- `loadDataDir?: Blob | File`<br />
  A tarball of a PGlite `datadir` to load when the database starts. This should be a tarball produced from the related [`.dumpDataDir()`](#dumpdatadir) method, or a tarball of a native PGDATA folder (compatible with v0.6.x, PG19)
- `extensions?: Extensions`<br />
  An object containing the extensions you wish to load.
- `username?: string`<br />
  The username of the user to connect to the database as. Permissions will be applied in the context of this user.
- `database?: string`<br />
  The database from the Postgres cluster within the `dataDir` to connect to.
- `initialMemory?: number`<br />
  The initial amount of memory in bytes to allocate for the PGlite instance. PGlite will grow the memory automatically, but if you have a particularly large database you can set this higher to prevent the pause during memory growth.
- `pgliteWasmModule?: WebAssembly.Module`<br />
  A precompiled pglite WASM module to use instead of downloading the default version, or when using a bundler that either can, or requires, loading the WASM module with a ESM import.
- `initdbWasmModule?: WebAssembly.Module`<br />
  A precompiled initdb WASM module to use instead of downloading the default version, or when using a bundler that either can, or requires, loading the WASM module with a ESM import.
- `fsBundle?: Blob | File`<br />
  A filesystem bundle to use instead of downloading the default version. This is useful if in a restricted environment such as an edge worker.
- `parsers: ParserOptions` <br />
  An object of type `{ [pgType: number]: (value: string) => any; }` mapping Postgres data type IDs to parser functions. For convenience, the `pglite` package exports a constant for most common Postgres types.

  ```ts
  import { PGlite, types } from '@electric-sql/pglite'

  const pg = await PGlite.create({
    parsers: {
      [types.TEXT]: (value) => value.toUpperCase(),
    },
  })
  ```

- `serializers: SerializerOptions` <br />
  An object of type `{ [pgType: number]: (value: any) => string; }` mapping Postgres data type IDs to serializer functions.

  ```ts
  import { PGlite, types } from '@electric-sql/pglite'

  const pg = await PGlite.create({
    serializers: {
      [types.NUMERIC]: (value) => value.toString(),
    },
  })
  ```

- `startParams?: string[]` <br />
  An array of strings that will be passed to the Postgres process as start parameters. This is the set of parameters one would pass to a native PostgreSQL instance.

  ```ts
  import { PGlite } from '@electric-sql/pglite'

  const pg = await PGlite.create({
    startParams: [
      ...PGlite.defaultStartParams,
      '-c',
      'application_name=My awesome backend',
    ],
  })
  ```

- `initDbStartParams?: string[]` <br />
  An array of strings that will be passed to the initdb process as start parameters. This is the set of parameters one would pass to a native initdb exe.

  ```ts
  import { PGlite } from '@electric-sql/pglite'

  const pg = await PGlite.create({
    initDbStartParams: ['--locale-provider=icu', '--icu-locale=de'],
  })
  ```

- `postgresqlconf?: string[] | string` <br />
  A `postgresql.conf` file as an array of strings or a single string. You can use it to pass parameters to the PostgreSQL process. See [official documentation](https://www.postgresql.org/docs/current/config-setting.html#CONFIG-SETTING-CONFIGURATION-FILE) for details.

- `pgDataProxyFs?: PgDataProxyFs` <br />
  PGDATA directory can be shared between modules. For example this is used during initialization of the database, when the PGlite instance that is run by `initdb` shares the same PGDATA directory with the long lived instance that will execute the user queries. This avoids copying the folders between thos instances.
  The same is used by `clone()`: the PGDATA directory of the cloned instance is mounted in a temp folder inside the cloning instance from where it is copied to the PGDATA dir.

#### `options.extensions`

PGlite and Postgres extensions are loaded into a PGLite instance on start, and can include both a WASM build of a Postgres extension and/or a PGlite client plugin.

The `options.extensions` parameter is an object of `namespace: extension` parings. The namespace is used to expose the PGlite client plugin included in the extension. An example of this is the [live queries](./live-queries.md) extension.

```ts
import { PGlite } from '@electric-sql/pglite'
import { live } from '@electric-sql/pglite/live'
import { vector } from '@electric-sql/pglite-pgvector'

const pg = await PGlite.create({
  extensions: {
    live, // Live query extension, is a PGlite client plugin
    vector, // Postgres pgvector extension
  },
})

// The `live` namespace is added by the use of the
// `live` key in the `extensions` object.
pg.live.query('...')
```

For information on how to develop a PGlite extension see [Extension Development](../extensions/development.md).

## Methods

### query

`.query<T>(query: string, params?: any[], options?: QueryOptions): Promise<Results<T>>`

Execute a single statement, optionally with parameters.

Uses the _extended query_ Postgres wire protocol.

Returns single [result object](#results-t-objects).

##### Example

```ts
await pg.query('INSERT INTO test (name) VALUES ($1);', ['test'])
// { affectedRows: 1 },
```

##### Query Options

The `query` and `exec` methods take an optional `options` objects with the following parameters:

- `rowMode: "object" | "array"` <br />
  The returned row object type, either an object of `fieldName: value` mappings or an array of positional values. Defaults to `"object"`.
- `parsers: ParserOptions` <br />
  An object mapping Postgres data type IDs to parser functions. This option overrides any parsers set at the instance level. Only the entries for the result's column types are read, so the object can be a `Proxy` that returns a parser for any type ID.
  ```ts
  import { types } from '@electric-sql/pglite'
  await pg.query(`SELECT * FROM test WHERE name = $1;`, ['test'], {
    parsers: {
      [types.TEXT]: (value) => value.toUpperCase(),
    },
  })
  ```
- `serializers: SerializerOptions` <br />
  An object mapping Postgres data type IDs to serializer functions. This option overrides any serializers set at the instance level.
  ```ts
  import { types } from '@electric-sql/pglite'
  await pg.query(`INSERT INTO test (numeric) VALUES ($1);`, [100n], {
    serializers: {
      [types.NUMERIC]: (value: number | bigint) => value.toString(),
    },
  })
  ```
- `blob: Blob | File` <br />
  Attach a `Blob` or `File` object to the query that can used with a `COPY FROM` command by using the virtual `/dev/blob` device, see [importing and exporting](#dev-blob).
- `paramTypes: number[]` <br />
  Postgres data type IDs for the query parameters, in order (`query` only). Without them, Postgres infers each parameter's type from the query, and a parameter it can't infer, such as in `SELECT $1`, is sent and returned as `text`. The serializer for each parameter is chosen by the resulting type.
  ```ts
  import { types } from '@electric-sql/pglite'
  const res = await pg.query('SELECT $1 AS value;', [42], {
    paramTypes: [types.INT4],
  })
  // res.rows[0].value === 42 (a number, not the string '42')
  ```
- `onNotice: (notice: NoticeMessage) => void` <br />
  A callback for each notice the server sends while running this query, such as from `RAISE NOTICE` in a function or a `DO` block.
  ```ts
  await pg.exec(`DO $$ BEGIN RAISE NOTICE 'hello'; END $$;`, {
    onNotice: (notice) => console.log(notice.message), // 'hello'
  })
  ```

### sql

`   .sql<T>``: Promise<Results<T>>`

`.sql<T>(strings: TemplateStringsArray, ...params: any[]): Promise<Results<T>>`

You can also use the [`    sql`` `](#tagged-template-queries) tagged template literal to create queries:

```ts
await pg.sql`SELECT * FROM test WHERE name = ${'test'}`
// equivalent of pg.query('SELECT * FROM test WHERE name = $1', ['test'])
```

See the [templating](#tagged-template-queries) section for more details on how to use the tagged template literal along with various helpers for more complex cases.

### exec

`.exec(query: string, options?: QueryOptions): Promise<Array<Results>>`

Execute one or more statements. _(note that parameters are not supported)_

This is useful for applying database migrations, or running multi-statement SQL that doesn't use parameters.

Uses the _simple query_ Postgres wire protocol.

Returns array of [result objects](#results-t-objects); one for each statement.

##### Example

```ts
await pg.exec(`
  CREATE TABLE IF NOT EXISTS test (
    id SERIAL PRIMARY KEY,
    name TEXT
  );
  INSERT INTO test (name) VALUES ('test');
  SELECT * FROM test;
`)
// [
//   { affectedRows: 0 },
//   { affectedRows: 1 },
//   {
//     rows: [
//       { id: 1, name: 'test' }
//     ]
//     affectedRows: 0,
//     fields: [
//       { name: 'id', dataTypeID: '23' },
//       { name: 'name', dataTypeID: '25' },
//     ]
//   }
// ]
```

### transaction

`.transaction<T>(callback: (tx: Transaction) => Promise<T>)`

To start an interactive transaction, pass a callback to the transaction method. It is passed a `Transaction` object which can be used to perform operations within the transaction.

The transaction will be committed when the promise returned from your callback resolves, and automatically rolled back if the promise is rejected.

If a statement error is caught inside the callback without recovering through a savepoint, the transaction remains aborted. If `COMMIT` rolls it back, `.transaction()` rejects with `TransactionAbortedError`, a `DatabaseError` with code `25P02`.

##### `Transaction` objects

- `tx.query<T>(query: string, params?: any[], options?: QueryOptions): Promise<Results<T>>`<br />
  The same as the main [`.query` method](#querytquery-string-params-any-promiseresultst).
- `   tx.sql<T>``: Promise<Results<T>>`<br />
  The same as the main [`.sql` template string method](#tagged-template-queries).
- `tx.exec(query: string, options?: QueryOptions): Promise<Array<Results>>`<br />
  The same as the main [`.exec` method](#execquery-string-promisearrayresults).
- `tx.rollback()`<br />
  Rollback and close the current transaction.

##### Example

```ts
await pg.transaction(async (tx) => {
  await tx.query(
    'INSERT INTO test (name) VALUES ('$1');',
    [ 'test' ]
  );
  return await ts.query('SELECT * FROM test;');
});
```

### close

`.close(): Promise<void>`

Close the database, ensuring it is shut down cleanly.

A persistent database that is not closed (a closed browser tab, a killed process) is recovered from its write-ahead log on the next start, and a `SERIAL` column can skip up to 32 values. See [IndexedDB FS](./filesystems.md#sequences-after-a-tab-closes-without-close).

### listen

`.listen(channel: string, callback: (payload: string) => void): Promise<(() => Promise<void>>`

Subscribe to a [pg_notify](https://www.postgresql.org/docs/current/sql-notify.html) channel. The callback will receive the payload from the notification.

Returns an unsubscribe function to unsubscribe from the channel.

##### Example

```ts
const unsub = await pg.listen('test', (payload) => {
  console.log('Received:', payload)
})
await pg.query("NOTIFY test, 'Hello, world!'")
```

Channel names are case sensitive if double-quoted (`pg.listen('"TeST"')`). Otherwise channel name will be lower cased (`pg.listen('TeStiNG')` == `pg.listen('testing')`).

### unlisten

`.unlisten(channel: string, callback?: (payload: string) => void): Promise<void>`

Unsubscribe from the channel. If a callback is provided it removes only that callback from the subscription. When no callback is provided, it unsubscribes all callbacks for the channel.

### onNotification

`onNotification(callback: (channel: string, payload: string) => void): () => void`

Add an event handler for all notifications received from Postgres.

**Note:** This does not subscribe to the notification; you will need to manually subscribe with `LISTEN channel_name`.

### offNotification

`offNotification(callback: (channel: string, payload: string) => void): void`

Remove an event handler for all notifications received from Postgres.

### dumpDataDir

`dumpDataDir(compression?: 'auto' | 'gzip' | 'none', doCheckpoint?: boolean): Promise<File | Blob>`

Dump the Postgres `datadir` to a Gzipped tarball.

The compression option defaults to `auto` which uses compression where possible. You can explicit opt in or out of compression with `gzip` and `none`. When you specify that compression is required with `gzip`, if the environment doesn't support a suitable compression API it will throw an error.

By default a `CHECKPOINT` runs before the dump, so the dump can be loaded without crash recovery and its sequences continue where the source stopped. Pass `false` as `doCheckpoint` to skip it. Dumping is then faster, but a `SERIAL` column of the loaded copy can skip up to 32 values.

This can then be used in combination with the [`loadDataDir`](#options) option when starting PGlite to load a dumped database from storage.

::: tip NOTE

The datadir dump may not be compatible with other Postgres versions; it is only designed for importing back into PGlite.

:::

### execProtocol

`execProtocol(message: Uint8Array, options?: ExecProtocolOptions): Promise<Array<[BackendMessage, Uint8Array]>>`

Execute a Postgres wire protocol message, returning an array of tuples, one for each wire protocol result message, consisting of:

1. The passed message object - see [pg-protocol](https://github.com/brianc/node-postgres/tree/master/packages/pg-protocol)
2. The raw `Uint8Array` for that message.

This API is safe to use alongside the other PGlite query APIs as it handles error, transactions and notifications.

### execProtocolRaw

`execProtocolRaw(message: Uint8Array, options?: ExecProtocolOptions): Promise<Uint8Array>`

Execute a Postgres wire protocol message, returning the unparsed result `Uint8Array`, this includes all wire protocol result messages emitted as a result of your message and will require external passing. This is the lowest level API exposed by PGlite and can be used to interact with a PGlite database using existing Postgres clients. It is likely that you will want to use something such as [pg-gateway](https://github.com/supabase-community/pg-gateway) that uses this internally to expose the database on a TCP socket.

::: warning WARNING

`execProtocolRaw` bypasses PGlite's protocol wrappers that manage error/notice messages,
transactions, and notification listeners. Only use if you need to bypass these wrappers and don't intend to use the above features. [`execProtocol`](#execprotocol) is a safer alternative.

:::

`execProtocolRawStream(message: Uint8Array, options: ExecProtocolOptionsStream): void`
Same as `execProtocolRaw` but returns raw messages in the `options.onRawData` callback as they arrive from the backend. This is particularly useful when expecting large sets of data.
See a usage example in the `pglite-socket` project, where the server uses this method to pass the results to the client socket as they arrive.

### describeQuery

`.describeQuery(query: string, options?: QueryOptions): Promise<DescribeQueryResult>`

Get type information about a query's parameters and result fields without executing it. This is useful for understanding the expected parameter types and the structure of the results that would be returned. It can be used to build a type inference system for queries using PGlite.

Returns an object with:

- `queryParams: Array<{ dataTypeID: number, serializer: Function }>` <br/>
  Information about each parameter's Postgres type ID and the serializer function used to convert JavaScript values to Postgres format.

- `resultFields: Array<{ name: string, dataTypeID: number, parser: Function }>` <br/>
  Information about each result field including its name, Postgres type ID, and the parser function used to convert Postgres values to JavaScript format.

### refreshArrayTypes

`.refreshArrayTypes(): Promise<void>`

Refresh the array types in the database. This is useful when you have added columns that contain array types (ie. array of enums) and need to update the internal array type cache. This is done automatically when the database is started, but can be called manually if needed.

##### Example

```ts
await pg.describeQuery('SELECT * FROM test WHERE name = $1', ['test'])

// returns:
{
  queryParams: [{ dataTypeID: 25, serializer: Function }],
  resultFields: [{ name: "id", dataTypeID: 23, parser: Function }],
}
```

### clone

`.clone(doCheckpoint?: boolean): Promise<PGlite>`

Clones the current instance. This is useful when a series of operations, like unit or integration test, need to be run on the same database without having to recreate the database each time, or for each test.

By default a `CHECKPOINT` runs before the copy, so the clone starts without crash recovery and its sequences continue where the source stopped. Pass `false` as `doCheckpoint` to skip it. Cloning is then faster, but a `SERIAL` column of the clone can skip up to 32 values.

### copyToFS

`.copyToFS(filePath: string, data: Uint8Array, mode?: number)`

Copies the `data` to a file at `filePath` in the virtual filesystem and sets the optional `mode` of the file.

##### Example

```ts
await pg.copyToFS(
  '/tmp/test.txt',
  new TextEncoder().encode('PGlite says hi!'),
  0o0644,
)
```

## Properties

### ready

`.ready` _`boolean (read only)`_

Whether the database is ready to accept queries.

### closed

`.closed` _`boolean (read only)`_

Whether the database is closed and no longer accepting queries.

### waitReady

`.waitReady` _`Promise<void>`_

Promise that resolves when the database is ready to use.

::: tip NOTE

Query methods will wait for the `waitReady` promise to resolve if called before the database has fully initialised, and so it is not necessary to wait for it explicitly.

:::

## `Results<T>` Objects

Result objects have the following properties:

- `rows: Row<T>[]`<br />
  The rows returned by the query.

- `affectedRows?: number` <br />
  Count of the rows affected by the query. Note, this is _not_ the count of rows returned, it is the number or rows in the database changed by the query.

- `command?: string` <br />
  The command of the query that was run, taken from the command tag reported by Postgres, e.g. `SELECT`, `INSERT` or `CREATE`. Matches the `command` field of node-postgres query results.

- `rowCount?: number` <br />
  The number of rows reported by the command tag, e.g. the rows returned by a `SELECT` or changed by an `UPDATE`. Not set when the tag carries no count (e.g. `CREATE TABLE`). Unlike `affectedRows` this is per statement and not cumulative; it matches the `rowCount` field of node-postgres query results.

- `fields: { name: string; dataTypeID: number }[]`<br />
  Field name and Postgres data type ID for each field returned.

- `blob?: Blob` <br />
  A `Blob` containing the data written to the virtual `/dev/blob/` device by a `COPY TO` command. See [/dev/blob](#dev-blob).

## `Row<T>` Objects

Rows objects are a key / value mapping for each row returned by the query.

The `.query<T>()` method can take a TypeScript type describing the expected shape of the returned rows.

::: tip NOTE

These types are not validated at run time, the result is only cast to the provided type.

:::

## Tagged Template Queries

PGlite has support for using [tagged template literals](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Template_literals#tagged_templates) to construct SQL queries via the `    .sql`` ` method on both the main PGlite instance and [Transaction](#transaction-objects) objects. Substituted template values are automatically converted to query parameters, and you receive the same results as calling the [`query`](#query) API directly.

```ts
const name = getName()
await pg.sql`SELECT * FROM test WHERE name = ${name}`
```

There are helpers in the `template` export to create more complex and parametrizeable templated queries:

- `    identifier`` ` <br />
  Tag identifiers like column and table names to escape them with quotes and prevent them from becoming parameters.
- `    raw`` ` <br />
  Tag any string that you want to avoid being interpreted as a parameter. Will allow you to still do regular string templating.
- `    sql`` ` <br />
  Tag nested templated literals to preserve behaviour and parametrization. Will allow you to create reusable templating utilities
- `    query`` ` <br />
  Use at the top level tag in order to generate the parametrized query without passing it to the `query` API. Returns a `{ query: string, params: any[] }` object with the parametrized query and any parameters used in the query.

If you require additional configurations or complex binary parameters it's best to use the [`query` method](#query).

##### Example

```ts
import { identifier, raw, sql, query } from '@electric-sql/pglite/template'

await pg.sql`SELECT * FROM ${identifier`test`} WHERE name = ${'test'}`
// equivalent of pg.query('SELECT * FROM "test" WHERE name = $1', ['test'])

const filterStmt = (filterVar?: string) =>
  filterVar ? sql`WHERE name = ${filterVar}` : raw`WHERE 1=1`

await pg.sql`SELECT * FROM test ${filterStmt('test')}`
// equivalent of pg.query('SELECT * FROM "test" WHERE name = $1', ['test'])
await pg.sql`SELECT * FROM test ${filterStmt(null)}`
// equivalent of pg.query('SELECT * FROM "test" WHERE 1=1, [])

query`SELECT * FROM ${identifier`test`} WHERE name = ${'test'}`
// { query: 'SELECT * FROM "test" WHERE name = $1', params: ['test'] }
```

## /dev/blob

PGlite has support for importing and exporting via the SQL `COPY TO/FROM` command by using a virtual `/dev/blob` device.

To import a file, pass the `File` or `Blob` in the query options as `blob`, and copy from the `/dev/blob` device.

```ts
await pg.query("COPY my_table FROM '/dev/blob';", [], {
  blob: MyBlob,
})
```

To export a table or query to a file, you just need to write to the `/dev/blob` device; the file will be returned as `blob` on the query results:

```ts
const ret = await pg.query("COPY my_table TO '/dev/blob';")
// ret.blob is a `Blob` object with the data from the copy.
```
