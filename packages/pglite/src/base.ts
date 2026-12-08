import { query as queryTemplate } from './templating.js'
import { parseDescribeStatementResults, parseResults } from './parse.js'
import {
  type Serializer,
  type Parser,
  serializers,
  parsers,
  arraySerializer,
  arrayParser,
} from './types.js'
import type {
  DebugLevel,
  PGliteInterface,
  Results,
  Transaction,
  QueryOptions,
  ExecProtocolOptions,
  ExecProtocolResult,
  DescribeQueryResult,
  ExecProtocolOptionsStream,
} from './interface.js'

import { serialize as serializeProtocol } from '@electric-sql/pg-protocol'
import {
  RowDescriptionMessage,
  ParameterDescriptionMessage,
  DatabaseError,
  BackendMessage,
} from '@electric-sql/pg-protocol/messages'
import { makePGliteError, TransactionAbortedError } from './errors.js'

const EXECUTE_RE = /^\s*EXECUTE\b/i
function isFastQueryEligible(query: string): boolean {
  return !query.includes('/dev/blob') && !EXECUTE_RE.test(query)
}

function wrapPgErr(
  e: any,
  query: string,
  params?: any[],
  options?: QueryOptions,
) {
  return e instanceof DatabaseError
    ? makePGliteError({ e, options, params, query })
    : e
}

function settleOutcomes(
  batch: QueuedPipeItem[],
  outcomes: Array<{ ok: true; res: Results<any> } | { ok: false; err: any }>,
): void {
  for (let i = 0; i < batch.length; i++) {
    const o = outcomes[i]
    const it = batch[i]
    if (o.ok) it.resolve(o.res)
    else it.reject(wrapPgErr(o.err, it.sql, it.params))
  }
}

interface QueuedPipeItem {
  sql: string
  params: any[]
  resolve: (res: any) => void
  reject: (err: any) => void
}

export abstract class BasePGlite
  implements Pick<PGliteInterface, 'query' | 'sql' | 'exec' | 'transaction'>
{
  serializers: Record<number | string, Serializer> = { ...serializers }
  parsers: Record<number | string, Parser> = { ...parsers }
  #arrayTypesInitialized = false

  // # Abstract properties:
  abstract debug: DebugLevel

  // # Private properties:
  #inTransaction = false
  private _pipeQ: QueuedPipeItem[] = []
  private _pipeSched = false

  protected _flushTopPipeline(): void {
    if (this._pipeQ.length === 0) return
    const batch = this._pipeQ
    this._pipeQ = []
    this._pipeSched = false
    if (
      !this.#inTransaction &&
      this._canRunFast(undefined) &&
      this._tryLockTxAndQuerySync()
    ) {
      try {
        if (batch.length === 1) {
          const it = batch[0]
          try {
            const res = this._runFastQuerySync(
              it.sql,
              it.params,
              undefined,
              false,
            )
            const syncP = this._afterFastWriteSync()
            if (syncP) syncP.then(() => it.resolve(res), it.reject)
            else it.resolve(res)
          } catch (e) {
            it.reject(wrapPgErr(e, it.sql, it.params))
          }
        } else {
          const outcomes = this._runFastPipelineSync(batch)
          const syncP = this._afterFastWriteSync()
          if (syncP)
            syncP.then(
              () => settleOutcomes(batch, outcomes),
              (err) => {
                for (const it of batch) it.reject(err)
              },
            )
          else settleOutcomes(batch, outcomes)
        }
      } finally {
        this._unlockTxAndQuerySync()
      }
      return
    }
    for (const it of batch) {
      this._queryAsync(it.sql, it.params, undefined).then(it.resolve, it.reject)
    }
  }

  protected _isReadySync(): boolean {
    return false
  }
  protected _canRunFast(_options?: QueryOptions): boolean {
    return false
  }
  protected _tryLockTxAndQuerySync(): boolean {
    return false
  }
  protected _unlockTxAndQuerySync(): void {}
  protected _tryLockQuerySync(): boolean {
    return false
  }
  protected _unlockQuerySync(): void {}
  protected _runFastQuerySync<T>(
    _query: string,
    _params: any[],
    _options: QueryOptions | undefined,
    _inTransaction: boolean,
  ): Results<T> {
    throw new Error('Fast query not supported')
  }
  protected _runFastPipelineSync(
    _entries: Array<{ sql: string; params: any[]; options?: QueryOptions }>,
  ): Array<{ ok: true; res: Results<any> } | { ok: false; err: any }> {
    throw new Error('Fast pipeline not supported')
  }
  protected _afterFastWriteSync(): Promise<void> | null {
    return null
  }
  protected _onExecComplete(_sql: string): void {}
  protected _onArrayTypesRefreshed(): void {}

  // # Abstract methods:

  /**
   * Execute a postgres wire protocol message
   * @param message The postgres wire protocol message to execute
   * @returns The result of the query
   */
  abstract execProtocol(
    message: Uint8Array,
    { syncToFs, onNotice }: ExecProtocolOptions,
  ): Promise<ExecProtocolResult>

  /**
   * Execute a postgres wire protocol message
   * @param message The postgres wire protocol message to execute
   * @returns The parsed results of the query
   */
  abstract execProtocolStream(
    message: Uint8Array,
    { syncToFs, onNotice }: ExecProtocolOptions,
  ): Promise<BackendMessage[]>

  /**
   * Execute a postgres wire protocol message directly without wrapping the response.
   * Only use if `execProtocol()` doesn't suite your needs.
   *
   * **Warning:** This bypasses PGlite's protocol wrappers that manage error/notice messages,
   * transactions, and notification listeners. Only use if you need to bypass these wrappers and
   * don't intend to use the above features.
   *
   * @param message The postgres wire protocol message to execute
   * @returns The direct message data response produced by Postgres
   */
  abstract execProtocolRaw(
    message: Uint8Array,
    { syncToFs }: ExecProtocolOptions,
  ): Promise<Uint8Array>

  /**
   * Execute a postgres wire protocol message directly without wrapping the response.
   * Only use if `execProtocol()` doesn't suite your needs.
   *
   * **Warning:** This bypasses PGlite's protocol wrappers that manage error/notice messages,
   * transactions, and notification listeners. Only use if you need to bypass these wrappers and
   * don't intend to use the above features.
   *
   * @param message The postgres wire protocol message to execute
   * @param options.onRawData Callback to receive streaming data
   */
  abstract execProtocolRawStream(
    message: Uint8Array,
    { syncToFs, onRawData }: ExecProtocolOptionsStream,
  ): Promise<void>

  /**
   * Sync the database to the filesystem
   * @returns Promise that resolves when the database is synced to the filesystem
   */
  abstract syncToFs(): Promise<void>

  /**
   * Handle a file attached to the current query
   * @param file The file to handle
   */
  abstract _handleBlob(blob?: File | Blob): Promise<void>

  /**
   * Get the written file
   */
  abstract _getWrittenBlob(): Promise<File | Blob | undefined>

  /**
   * Cleanup the current file
   */
  abstract _cleanupBlob(): Promise<void>

  abstract _checkReady(): Promise<void>
  abstract _runExclusiveQuery<T>(fn: () => Promise<T>): Promise<T>
  abstract _runExclusiveTransaction<T>(fn: () => Promise<T>): Promise<T>

  /**
   * Listen for notifications on a channel
   */
  abstract listen(
    channel: string,
    callback: (payload: string) => void,
    tx?: Transaction,
  ): Promise<(tx?: Transaction) => Promise<void>>

  // # Concrete implementations:

  /**
   * Initialize the array types
   * The oid if the type of an element and the typarray is the oid of the type of the
   * array.
   * We extract these from the database then create the serializers/parsers for
   * each type.
   * This should be called at the end of #init() in the implementing class.
   */
  async _initArrayTypes({ force = false } = {}) {
    if (this.#arrayTypesInitialized && !force) return
    this.#arrayTypesInitialized = true

    const types = await this.query<{ oid: number; typarray: number }>(`
      SELECT b.oid, b.typarray
      FROM pg_catalog.pg_type a
      LEFT JOIN pg_catalog.pg_type b ON b.oid = a.typelem
      WHERE a.typcategory = 'A'
      GROUP BY b.oid, b.typarray
      ORDER BY b.oid
    `)

    for (const type of types.rows) {
      this.serializers[type.typarray] = (x) =>
        arraySerializer(x, this.serializers[type.oid], type.typarray)
      this.parsers[type.typarray] = (x) =>
        arrayParser(x, this.parsers[type.oid], type.typarray)
    }
    this._onArrayTypesRefreshed()
  }

  async #execProtocolNoSync(
    message: Uint8Array,
    options: ExecProtocolOptions = {},
  ): Promise<BackendMessage[]> {
    const results = await this.execProtocolStream(message, {
      ...options,
      syncToFs: false,
    })

    return results
  }

  /**
   * Re-syncs the array types from the database
   * This is useful if you add a new type to the database and want to use it, otherwise pglite won't recognize it.
   */
  async refreshArrayTypes() {
    await this._initArrayTypes({ force: true })
  }

  /**
   * Execute a single SQL statement
   * This uses the "Extended Query" postgres wire protocol message.
   * @param query The query to execute
   * @param params Optional parameters for the query
   * @returns The result of the query
   */
  query<T>(
    query: string,
    params?: any[],
    options?: QueryOptions,
  ): Promise<Results<T>> {
    if (
      !this.#inTransaction &&
      !options &&
      isFastQueryEligible(query) &&
      this._canRunFast(undefined)
    ) {
      return new Promise<Results<T>>((resolve, reject) => {
        this._pipeQ.push({ sql: query, params: params ?? [], resolve, reject })
        if (!this._pipeSched) {
          this._pipeSched = true
          queueMicrotask(() => this._flushTopPipeline())
        }
      })
    }
    this._flushTopPipeline()
    if (
      !this.#inTransaction &&
      isFastQueryEligible(query) &&
      this._canRunFast(options) &&
      this._tryLockTxAndQuerySync()
    ) {
      try {
        const res = this._runFastQuerySync<T>(
          query,
          params ?? [],
          options,
          false,
        )
        const syncP = this._afterFastWriteSync()
        return syncP ? syncP.then(() => res) : Promise.resolve(res)
      } catch (e) {
        return Promise.reject(wrapPgErr(e, query, params, options))
      } finally {
        this._unlockTxAndQuerySync()
      }
    }
    return this._queryAsync<T>(query, params, options)
  }

  private _queryAsync<T>(
    query: string,
    params?: any[],
    options?: QueryOptions,
  ): Promise<Results<T>> {
    if (this._isReadySync()) {
      return this._runExclusiveTransaction(() =>
        this.#runQuery<T>(query, params, options),
      )
    }
    return this._checkReady().then(() =>
      this._runExclusiveTransaction(() =>
        this.#runQuery<T>(query, params, options),
      ),
    )
  }

  sql<T>(
    sqlStrings: TemplateStringsArray,
    ...params: any[]
  ): Promise<Results<T>> {
    this._flushTopPipeline()
    const { query, params: actualParams } = queryTemplate(sqlStrings, ...params)
    if (
      !this.#inTransaction &&
      isFastQueryEligible(query) &&
      this._canRunFast(undefined) &&
      this._tryLockTxAndQuerySync()
    ) {
      try {
        const res = this._runFastQuerySync<T>(
          query,
          actualParams,
          undefined,
          false,
        )
        const syncP = this._afterFastWriteSync()
        return syncP ? syncP.then(() => res) : Promise.resolve(res)
      } catch (e) {
        return Promise.reject(wrapPgErr(e, query, actualParams))
      } finally {
        this._unlockTxAndQuerySync()
      }
    }
    return this._queryAsync<T>(query, actualParams)
  }

  exec(query: string, options?: QueryOptions): Promise<Array<Results>> {
    this._flushTopPipeline()
    if (this._isReadySync()) {
      return this._runExclusiveTransaction(() =>
        this.#runExec(query, options),
      ).then((res) => {
        this._onExecComplete(query)
        return res
      })
    }
    return this._checkReady().then(() =>
      this._runExclusiveTransaction(() => this.#runExec(query, options)).then(
        (res) => {
          this._onExecComplete(query)
          return res
        },
      ),
    )
  }

  async #runQuery<T>(
    query: string,
    params: any[] = [],
    options?: QueryOptions,
  ): Promise<Results<T>> {
    if (
      isFastQueryEligible(query) &&
      this._canRunFast(options) &&
      this._tryLockQuerySync()
    ) {
      try {
        return this._runFastQuerySync<T>(
          query,
          params,
          options,
          this.#inTransaction,
        )
      } catch (e) {
        throw wrapPgErr(e, query, params, options)
      } finally {
        this._unlockQuerySync()
      }
    }
    return await this._runExclusiveQuery(async () => {
      if (isFastQueryEligible(query) && this._canRunFast(options)) {
        try {
          return this._runFastQuerySync<T>(
            query,
            params,
            options,
            this.#inTransaction,
          )
        } catch (e) {
          throw wrapPgErr(e, query, params, options)
        }
      }
      // We need to parse, bind and execute a query with parameters
      this.#log('runQuery', query, params, options)
      await this._handleBlob(options?.blob)

      let results = []

      try {
        const parseResults = await this.#execProtocolNoSync(
          serializeProtocol.parse({ text: query, types: options?.paramTypes }),
          options,
        )

        const dataTypeIDs = parseDescribeStatementResults(
          await this.#execProtocolNoSync(
            serializeProtocol.describe({ type: 'S' }),
            options,
          ),
        )

        const values = params.map((param, i) => {
          const oid = dataTypeIDs[i]
          if (param === null || param === undefined) {
            return null
          }
          const serialize = options?.serializers?.[oid] ?? this.serializers[oid]
          if (serialize) {
            return serialize(param)
          } else {
            return param.toString()
          }
        })

        results = [
          ...parseResults,
          ...(await this.#execProtocolNoSync(
            serializeProtocol.bind({
              values,
            }),
            options,
          )),
          ...(await this.#execProtocolNoSync(
            serializeProtocol.describe({ type: 'P' }),
            options,
          )),
          ...(await this.#execProtocolNoSync(
            serializeProtocol.execute({}),
            options,
          )),
        ]
      } catch (e) {
        if (e instanceof DatabaseError) {
          const pgError = makePGliteError({ e, options, params, query })
          throw pgError
        }
        throw e
      } finally {
        results.push(
          ...(await this.#execProtocolNoSync(
            serializeProtocol.sync(),
            options,
          )),
        )
      }

      await this._cleanupBlob()
      if (!this.#inTransaction) {
        await this.syncToFs()
      }
      const blob = await this._getWrittenBlob()
      return parseResults(results, this.parsers, options, blob)[0] as Results<T>
    })
  }

  /**
   * Internal method to execute a query
   * Not protected by the transaction mutex, so it can be used inside a transaction
   * @param query The query to execute
   * @param params Optional parameters for the query
   * @returns The result of the query
   */
  async #runExec(
    query: string,
    options?: QueryOptions,
  ): Promise<Array<Results>> {
    return await this._runExclusiveQuery(async () => {
      // No params so we can just send the query
      this.#log('runExec', query, options)
      await this._handleBlob(options?.blob)
      let results = []
      try {
        results = await this.#execProtocolNoSync(
          serializeProtocol.query(query),
          options,
        )
      } catch (e) {
        if (e instanceof DatabaseError) {
          const pgError = makePGliteError({
            e,
            options,
            params: undefined,
            query,
          })
          throw pgError
        }
        throw e
      } finally {
        results.push(
          ...(await this.#execProtocolNoSync(
            serializeProtocol.sync(),
            options,
          )),
        )
      }
      if (this.#inTransaction) {
        this._onExecComplete(query)
      }
      this._cleanupBlob()
      if (!this.#inTransaction) {
        await this.syncToFs()
      }
      const blob = await this._getWrittenBlob()
      return parseResults(
        results,
        this.parsers,
        options,
        blob,
      ) as Array<Results>
    })
  }

  /**
   * Describe a query
   * @param query The query to describe
   * @returns A description of the result types for the query
   */
  async describeQuery(
    query: string,
    options?: QueryOptions,
  ): Promise<DescribeQueryResult> {
    this._flushTopPipeline()
    await this._checkReady()
    return await this._runExclusiveTransaction(() =>
      this._runExclusiveQuery(() => this.#runDescribeQuery(query, options)),
    )
  }

  async #runDescribeQuery(
    query: string,
    options?: QueryOptions,
  ): Promise<DescribeQueryResult> {
    let messages = []
    try {
      await this.#execProtocolNoSync(
        serializeProtocol.parse({ text: query, types: options?.paramTypes }),
        options,
      )

      messages = await this.#execProtocolNoSync(
        serializeProtocol.describe({ type: 'S' }),
        options,
      )
    } catch (e) {
      if (e instanceof DatabaseError) {
        const pgError = makePGliteError({
          e,
          options,
          params: undefined,
          query,
        })
        throw pgError
      }
      throw e
    } finally {
      messages.push(
        ...(await this.#execProtocolNoSync(serializeProtocol.sync(), options)),
      )
    }

    const paramDescription = messages.find(
      (msg): msg is ParameterDescriptionMessage =>
        msg.name === 'parameterDescription',
    )
    const resultDescription = messages.find(
      (msg): msg is RowDescriptionMessage => msg.name === 'rowDescription',
    )

    const queryParams =
      paramDescription?.dataTypeIDs.map((dataTypeID) => ({
        dataTypeID,
        serializer: this.serializers[dataTypeID],
      })) ?? []

    const resultFields =
      resultDescription?.fields.map((field) => ({
        name: field.name,
        dataTypeID: field.dataTypeID,
        parser: this.parsers[field.dataTypeID],
      })) ?? []

    return { queryParams, resultFields }
  }

  /**
   * Execute a transaction
   * @throws {TransactionAbortedError} If COMMIT rolls back an aborted transaction.
   * @param callback A callback function that takes a transaction object
   * @returns The result of the transaction
   */
  async transaction<T>(callback: (tx: Transaction) => Promise<T>): Promise<T> {
    this._flushTopPipeline()
    await this._checkReady()
    return await this._runExclusiveTransaction(async () => {
      await this.#runExec('BEGIN')
      this.#inTransaction = true

      // Once a transaction is closed, we throw an error if it's used again
      let closed = false
      const checkClosed = () => {
        if (closed) {
          throw new Error('Transaction is closed')
        }
      }

      const tx: Transaction = {
        query: async <T>(
          query: string,
          params?: any[],
          options?: QueryOptions,
        ): Promise<Results<T>> => {
          checkClosed()
          return await this.#runQuery(query, params, options)
        },
        sql: async <T>(
          sqlStrings: TemplateStringsArray,
          ...params: any[]
        ): Promise<Results<T>> => {
          checkClosed()
          const { query, params: actualParams } = queryTemplate(
            sqlStrings,
            ...params,
          )
          return await this.#runQuery(query, actualParams)
        },
        exec: async (
          query: string,
          options?: QueryOptions,
        ): Promise<Array<Results>> => {
          checkClosed()
          return await this.#runExec(query, options)
        },
        rollback: async () => {
          checkClosed()
          // Close before awaiting rollback to prevent further use of this transaction.
          closed = true
          await this.#runExec('ROLLBACK')
        },
        listen: async (
          channel: string,
          callback: (payload: string) => void,
        ) => {
          checkClosed()
          return await this.listen(channel, callback, tx)
        },
        get closed() {
          return closed
        },
      }

      try {
        const result = await callback(tx)
        if (!closed) {
          closed = true
          const [result] = await this.#runExec('COMMIT')
          if (result.command === 'ROLLBACK') {
            throw makePGliteError({
              e: new TransactionAbortedError(),
              query: 'COMMIT',
              params: undefined,
              options: undefined,
            })
          }
        }
        this.#inTransaction = false
        return result
      } catch (e) {
        if (!closed) {
          closed = true
          await this.#runExec('ROLLBACK')
        }
        this.#inTransaction = false
        throw e
      }
    })
  }

  /**
   * Run a function exclusively, no other transactions or queries will be allowed
   * while the function is running.
   * This is useful when working with the execProtocol methods as they are not blocked,
   * and do not block the locks used by transactions and queries.
   * @param fn The function to run
   * @returns The result of the function
   */
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    return await this._runExclusiveQuery(fn)
  }

  /**
   * Internal log function
   */
  #log(...args: any[]) {
    if (this.debug > 0) {
      console.log(...args)
    }
  }
}
