import type { Offset, Row } from '@electric-sql/client'
import {
  ChangeMessage,
  isChangeMessage,
  isControlMessage,
  ShapeStreamOptions,
} from '@electric-sql/client'
import { MultiShapeStream } from '@electric-sql/experimental'
import type { Extension, PGliteInterface } from '@electric-sql/pglite'
import {
  migrateSubscriptionMetadataTables,
  getSubscriptionState,
  updateSubscriptionState,
  deleteSubscriptionState,
  ShapeSubscriptionState,
  SubscriptionState,
} from './subscriptionState'
import type {
  ElectricSyncOptions,
  SyncShapesToTablesOptions,
  SyncShapesToTablesResult,
  SyncShapeToTableOptions,
  SyncShapeToTableResult,
  InsertChangeMessage,
  Lsn,
} from './types'
import {
  applyInsertsToTable,
  applyMessageToTable,
  applyMessagesToTableWithCopy,
  applyMessagesToTableWithJson,
} from './apply'

export * from './types'

const isMoveIn = ({ headers }: ChangeMessage<any>): boolean =>
  (headers as Record<string, unknown>).is_move_in === true

async function createPlugin(
  pg: PGliteInterface,
  options?: ElectricSyncOptions,
) {
  const debug = options?.debug ?? false
  const metadataSchema = options?.metadataSchema ?? 'electric'
  const streams: Array<{
    stream: MultiShapeStream<Record<string, Row<unknown>>>
    aborter: AbortController
  }> = []

  // We keep an in-memory lock per table such that two
  // shapes are not synced into one table - this will be
  // resolved by using reference counting in shadow tables
  const shapePerTableLock = new Map<string, void>()

  let initMetadataTablesDone = false
  const initMetadataTables = async () => {
    if (initMetadataTablesDone) return
    initMetadataTablesDone = true
    await migrateSubscriptionMetadataTables({
      pg,
      metadataSchema,
    })
  }

  const syncShapesToTables = async ({
    key,
    shapes,
    useCopy = false, // DEPRECATED: use initialInsertMethod instead
    initialInsertMethod = 'insert',
    onInitialSync,
    onError,
  }: SyncShapesToTablesOptions): Promise<SyncShapesToTablesResult> => {
    let unsubscribed = false
    await initMetadataTables()

    Object.values(shapes)
      .filter((shape) => !shape.onMustRefetch) // Shapes with onMustRefetch bypass the lock
      .forEach((shape) => {
        if (shapePerTableLock.has(shape.table)) {
          throw new Error('Already syncing shape for table ' + shape.table)
        }
        shapePerTableLock.set(shape.table)
      })

    let subState: SubscriptionState | null = null

    // if key is not null, ensure persistence of subscription state
    // is possible and check if it is already persisted
    if (key !== null) {
      subState = await getSubscriptionState({
        pg,
        metadataSchema,
        subscriptionKey: key,
      })
      if (debug && subState) {
        console.log('resuming from subscription state', subState)
      }
    }

    // If it's a new subscription there is no state to resume from
    const isNewSubscription = subState === null

    // We need to handle the old useCopy option
    // We check if it's set to true and initialInsertMethod is it's default value
    if (useCopy && initialInsertMethod === 'insert') {
      initialInsertMethod = 'csv'
      console.warn(
        'The useCopy option is deprecated and will be removed in a future version. Use initialInsertMethod instead.',
      )
    }

    // If it's a new subscription we can do a `COPY FROM` to insert the initial data
    // TODO: in future when we can have multiple shapes on the same table we will need
    // to make sure we only do a `COPY FROM` on the first shape on the table as they
    // may overlap and so the insert logic will be wrong.
    let useInsert = !isNewSubscription || initialInsertMethod === 'insert'

    // Track if onInitialSync has been called
    let onInitialSyncCalled = false

    // Map of shape name to lsn to changes
    // We accumulate changes for each lsn and then apply them all at once
    const changes = new Map<string, Map<Lsn, ChangeMessage<Row<unknown>>[]>>(
      Object.keys(shapes).map((key) => [key, new Map()]),
    )

    // We track the handle and offset that each shape can resume from after a
    // restart. The `lastOffset` of a stream can be ahead of the changes that we
    // commit, and a resumed stream only sends the changes after its offset.
    const resumePoints = new Map<string, ShapeSubscriptionState>(
      Object.entries(shapes).map(([key, { shape }]) => {
        const { handle, offset } = subState?.shape_metadata[key] ?? shape
        return [key, { handle: handle!, offset: offset ?? '-1' }]
      }),
    )
    const updateResumePoint = (
      shapeName: string,
      update: Partial<ShapeSubscriptionState>,
    ) =>
      resumePoints.set(shapeName, {
        ...resumePoints.get(shapeName)!,
        ...update,
      })

    const getResumeLsn = (shapeName: string): Lsn => {
      const { offset } = resumePoints.get(shapeName)!
      return BigInt(offset.match(/^\d+/)?.[0] ?? 0)
    }

    // Initial rows, move-ins and compacted changes have no lsn, so for those we
    // keep the offset of the stream. The key is the lsn that they are buffered at.
    const offsetsWithoutLsn = new Map<string, Map<Lsn, Offset>>(
      Object.keys(shapes).map((key) => [key, new Map()]),
    )

    // We track the newest lsn that we have buffered changes at for each shape
    const newestLsns = new Map<string, Lsn>()
    const getNewestLsn = (shapeName: string) => {
      const newestLsn = newestLsns.get(shapeName)
      return newestLsn !== undefined && changes.get(shapeName)!.has(newestLsn)
        ? newestLsn
        : BigInt(0)
    }

    // We track the highest completely buffered lsn for each shape
    const completeLsns = new Map<string, Lsn>(
      Object.keys(shapes).map((key) => [key, BigInt(-1)]),
    )

    // We track which shapes need a truncate
    // These are truncated at the start of the next commit
    const truncateNeeded = new Set<string>()

    // We also have to track the last lsn that we have committed
    // This is across all shapes
    const lastCommittedLsn: Lsn = subState?.last_lsn ?? BigInt(-1)

    // We need our own aborter to be able to abort the streams but still accept the
    // signals from the user for each shape, and so we monitor the user provided signal
    // for each shape and abort our own aborter when the user signal is aborted.
    const aborter = new AbortController()
    Object.values(shapes)
      .filter((shapeOptions) => !!shapeOptions.shape.signal)
      .forEach((shapeOptions) => {
        shapeOptions.shape.signal!.addEventListener(
          'abort',
          () => aborter.abort(),
          {
            once: true,
          },
        )
      })

    const multiShapeStream = new MultiShapeStream<Record<string, Row<unknown>>>(
      {
        shapes: Object.fromEntries(
          Object.entries(shapes).map(([key, shapeOptions]) => {
            const shapeMetadata = subState?.shape_metadata[key]
            return [
              key,
              {
                ...shapeOptions.shape,
                ...(shapeMetadata
                  ? {
                      offset: shapeMetadata.offset,
                      handle: shapeMetadata.handle,
                    }
                  : {}),
                signal: aborter.signal,
              } satisfies ShapeStreamOptions,
            ]
          }),
        ),
      },
    )

    const insertMethods = {
      json: applyMessagesToTableWithJson,
      csv: applyMessagesToTableWithCopy,
      useCopy: applyMessagesToTableWithCopy,
      insert: applyInsertsToTable,
    } as const

    const commitUpToLsn = async (targetLsn: Lsn) => {
      // We need to collect all the messages for each shape that we need to commit
      const messagesToCommit = new Map<string, ChangeMessage<Row<unknown>>[]>(
        Object.keys(shapes).map((shapeName) => [shapeName, []]),
      )
      for (const [shapeName, shapeChanges] of changes.entries()) {
        const messagesForShape = messagesToCommit.get(shapeName)!
        const shapeOffsetsWithoutLsn = offsetsWithoutLsn.get(shapeName)!
        for (const lsn of shapeChanges.keys()) {
          if (lsn <= targetLsn) {
            for (const message of shapeChanges.get(lsn)!) {
              messagesForShape.push(message)
            }
            // The offset of a change is made of its lsn and its position
            const lastWithLsn = shapeChanges
              .get(lsn)!
              .filter(({ headers }) => headers.lsn)
              .at(-1)
            const offset =
              shapeOffsetsWithoutLsn.get(lsn) ??
              (lastWithLsn &&
                (`${lsn}_${lastWithLsn.headers.op_position as number}` as Offset))
            if (offset) {
              updateResumePoint(shapeName, { offset })
            }
            shapeOffsetsWithoutLsn.delete(lsn)
            shapeChanges.delete(lsn)
          }
        }
      }

      // Another commit can move the resume points before this transaction starts
      const shapeMetadata = Object.fromEntries(resumePoints)

      await pg.transaction(async (tx) => {
        if (debug) {
          console.time('commit')
        }

        // Set the syncing flag to true during this transaction so that
        // user defined triggers on the table are able to chose how to run
        // during a sync
        await tx.exec(`SET LOCAL ${metadataSchema}.syncing = true;`)

        for (const [shapeName, initialMessages] of messagesToCommit.entries()) {
          const shape = shapes[shapeName]
          let messages = initialMessages

          // If we need to truncate the table, do so
          if (truncateNeeded.has(shapeName)) {
            if (debug) {
              console.log('truncating table', shape.table)
            }
            if (shape.onMustRefetch) {
              await shape.onMustRefetch(tx)
            } else {
              const schema = shape.schema || 'public'
              await tx.exec(`DELETE FROM "${schema}"."${shape.table}";`)
            }
            truncateNeeded.delete(shapeName)
          }

          // Apply the changes to the table
          if (!useInsert) {
            // We can do a `COPY FROM`/json_to_recordset to insert the initial data
            // Split messageAggregator into initial inserts and remaining messages
            const initialInserts: InsertChangeMessage[] = []
            const remainingMessages: ChangeMessage<any>[] = []
            let foundNonInsert = false
            for (const message of messages) {
              if (
                !foundNonInsert &&
                message.headers.operation === 'insert' &&
                !isMoveIn(message)
              ) {
                initialInserts.push(message as InsertChangeMessage)
              } else {
                foundNonInsert = true
                remainingMessages.push(message)
              }
            }
            if (initialInserts.length > 0 && initialInsertMethod === 'csv') {
              // As `COPY FROM` doesn't trigger a NOTIFY, we pop
              // the last insert message and and add it to the be beginning
              // of the remaining messages to be applied after the `COPY FROM`
              remainingMessages.unshift(initialInserts.pop()!)
            }
            messages = remainingMessages

            // Do the `COPY FROM`/json_to_recordset with initial inserts
            if (initialInserts.length > 0) {
              await insertMethods[initialInsertMethod]({
                pg: tx,
                table: shape.table,
                schema: shape.schema,
                messages: initialInserts as InsertChangeMessage[],
                mapColumns: shape.mapColumns,
                primaryKey: shape.primaryKey,
                debug,
              })

              // We don't want to do a `COPY FROM`/json_to_recordset again after that
              useInsert = true
            }
          }

          const bulkInserts: InsertChangeMessage[] = []
          const bulkKeys = new Set<string>()
          let change: ChangeMessage<any> | null = null
          const messagesLength = messages.length
          for (let i = 0; i < messagesLength; i++) {
            const changeMessage = messages[i]
            if (changeMessage.headers.operation === 'insert') {
              bulkInserts.push(changeMessage as InsertChangeMessage)
              bulkKeys.add(changeMessage.key)
            } else {
              change = changeMessage
            }

            // Move-ins are upserts, so they can't be in one insert with other rows
            // or with an older version of the same row
            const next = messages[i + 1]
            const needsNewInsert =
              next &&
              (isMoveIn(next) !== isMoveIn(changeMessage) ||
                (isMoveIn(next) && bulkKeys.has(next.key)))

            if (change || needsNewInsert || i === messagesLength - 1) {
              if (bulkInserts.length > 0) {
                await applyInsertsToTable({
                  pg: tx,
                  table: shape.table,
                  schema: shape.schema,
                  messages: bulkInserts as InsertChangeMessage[],
                  mapColumns: shape.mapColumns,
                  primaryKey: shape.primaryKey,
                  debug,
                })
                bulkInserts.length = 0
                bulkKeys.clear()
              }
              if (change) {
                await applyMessageToTable({
                  pg: tx,
                  table: shape.table,
                  schema: shape.schema,
                  message: change,
                  mapColumns: shape.mapColumns,
                  primaryKey: shape.primaryKey,
                  debug,
                })
                change = null
              }
            }
          }
        }

        if (key) {
          await updateSubscriptionState({
            pg: tx,
            metadataSchema,
            subscriptionKey: key,
            shapeMetadata,
            lastLsn: targetLsn,
            debug,
          })
        }
        if (unsubscribed) {
          await tx.rollback()
        }
      })
      if (debug) console.timeEnd('commit')
      if (
        onInitialSync &&
        !onInitialSyncCalled &&
        multiShapeStream.isUpToDate
      ) {
        onInitialSync()
        onInitialSyncCalled = true
      }
    }

    multiShapeStream.subscribe(async (messages) => {
      if (unsubscribed) {
        return
      }
      if (debug) {
        console.log('received messages', messages.length)
      }

      // A change without an lsn has to be committed together with the next change
      // in the response, as we don't know an offset in between to resume from
      const nextLsns = new Map<string, Lsn>()
      const lsnsOfNextChange = new Map<ChangeMessage<Row<unknown>>, Lsn>()
      for (const message of [...messages].reverse()) {
        if (!isChangeMessage(message)) continue
        const nextLsn = nextLsns.get(message.shape)
        if (typeof message.headers.lsn === 'string') {
          nextLsns.set(message.shape, BigInt(message.headers.lsn))
        } else if (nextLsn !== undefined) {
          lsnsOfNextChange.set(message, nextLsn)
        }
      }

      messages.forEach((message) => {
        const lastCommittedLsnForShape =
          completeLsns.get(message.shape) ?? BigInt(-1) // we default to -1 if there are no previous changes
        if (isChangeMessage(message)) {
          const shapeChanges = changes.get(message.shape)!
          const lsn =
            typeof message.headers.lsn === 'string'
              ? BigInt(message.headers.lsn)
              : BigInt(0) // we default to 0 if there no lsn on the message

          // Move-in messages from subquery-based shapes don't have an LSN
          // because they come from direct DB queries, not from replication.
          // We should never skip these based on LSN filtering.
          if (!isMoveIn(message) && lsn <= lastCommittedLsnForShape) {
            // We are replaying changes / have already seen this lsn
            // skip and move on to the next message
            return
          }
          const isLastOfLsn =
            (message.headers.last as boolean | undefined) ?? false
          // Without a next change, it goes after the newest change that we have
          const bufferLsn =
            lsn > BigInt(0)
              ? lsn
              : (lsnsOfNextChange.get(message) ?? getNewestLsn(message.shape))
          if (!shapeChanges.has(bufferLsn)) {
            shapeChanges.set(bufferLsn, [])
          }
          shapeChanges.get(bufferLsn)!.push(message)
          newestLsns.set(message.shape, bufferLsn)
          if (isLastOfLsn) {
            completeLsns.set(message.shape, lsn)
          }
        } else if (isControlMessage(message)) {
          switch (message.headers.control) {
            case 'up-to-date': {
              // Update the complete lsn for this shape
              if (debug) {
                console.log('received up-to-date', message)
              }
              if (typeof message.headers.global_last_seen_lsn !== `string`) {
                throw new Error(`global_last_seen_lsn is not a string`)
              }
              const globalLastSeenLsn = BigInt(
                message.headers.global_last_seen_lsn,
              )
              if (globalLastSeenLsn <= lastCommittedLsnForShape) {
                // We are replaying changes / have already seen this lsn
                // skip and move on to the next message
                return
              }
              completeLsns.set(message.shape, globalLastSeenLsn)
              break
            }
            case 'must-refetch': {
              // Reset the changes for this shape
              if (debug) {
                console.log('received must-refetch', message)
              }
              const shapeChanges = changes.get(message.shape)!
              shapeChanges.clear()
              completeLsns.set(message.shape, BigInt(-1))
              // Track that we need to truncate the table for this shape
              truncateNeeded.add(message.shape)
              updateResumePoint(message.shape, { offset: '-1' })
              offsetsWithoutLsn.get(message.shape)!.clear()
              break
            }
          }
        }
      })
      for (const shapeName of new Set(messages.map(({ shape }) => shape))) {
        const { shapeHandle, lastOffset } = multiShapeStream.shapes[shapeName]
        updateResumePoint(shapeName, { handle: shapeHandle })

        const shapeChanges = changes.get(shapeName)!
        const newestLsn = getNewestLsn(shapeName)
        const newestChange = shapeChanges.get(newestLsn)?.at(-1)
        const upToDateLsn = messages
          .filter(isControlMessage)
          .filter(({ shape }) => shape === shapeName)
          .at(-1)?.headers.global_last_seen_lsn as string | undefined
        // In SSE mode the stream makes up this offset from the latest up-to-date
        // message, which can be from messages that we don't have yet
        const isSseOffset = upToDateLsn && /_0$/.test(lastOffset)
        if (
          newestChange &&
          !newestChange.headers.lsn &&
          messages.some((message) => message === newestChange)
        ) {
          if (!isSseOffset) {
            offsetsWithoutLsn.get(shapeName)!.set(newestLsn, lastOffset)
          } else if (
            BigInt(upToDateLsn) > newestLsn &&
            BigInt(upToDateLsn) > getResumeLsn(shapeName)
          ) {
            offsetsWithoutLsn
              .get(shapeName)!
              .set(newestLsn, `${upToDateLsn}_0` as Offset)
          }
        } else if ((resumePoints.get(shapeName)!.offset as string) === 'now') {
          updateResumePoint(shapeName, { offset: lastOffset })
        }
      }

      const lowestCommittedLsn = Array.from(completeLsns.values()).reduce(
        (m, e) => (e < m ? e : m), // Min of all complete lsn
      )

      // Normal commit needed
      const isCommitNeeded = lowestCommittedLsn > lastCommittedLsn
      // We've had a must-refetch and are catching up on one of the shape
      const isMustRefetchAndCatchingUp =
        lowestCommittedLsn >= lastCommittedLsn && truncateNeeded.size > 0

      if (isCommitNeeded || isMustRefetchAndCatchingUp) {
        // We have new changes to commit
        commitUpToLsn(lowestCommittedLsn)
        // Await a timeout to start a new task and allow other connections to do work
        await new Promise((resolve) => setTimeout(resolve))
      }
    }, onError)

    streams.push({
      stream: multiShapeStream,
      aborter,
    })
    const unsubscribe = () => {
      if (debug) {
        console.log('unsubscribing')
      }
      unsubscribed = true
      multiShapeStream.unsubscribeAll()
      aborter.abort()
      for (const shape of Object.values(shapes)) {
        shapePerTableLock.delete(shape.table)
      }
    }
    return {
      unsubscribe,
      get isUpToDate() {
        return multiShapeStream.isUpToDate
      },
      streams: Object.fromEntries(
        Object.keys(shapes).map((shapeName) => [
          shapeName,
          multiShapeStream.shapes[shapeName],
        ]),
      ),
    }
  }

  const syncShapeToTable = async (
    options: SyncShapeToTableOptions,
  ): Promise<SyncShapeToTableResult> => {
    const multiShapeSub = await syncShapesToTables({
      shapes: {
        shape: {
          shape: options.shape,
          table: options.table,
          schema: options.schema,
          mapColumns: options.mapColumns,
          primaryKey: options.primaryKey,
          onMustRefetch: options.onMustRefetch,
        },
      },
      key: options.shapeKey,
      useCopy: options.useCopy, // DEPRECATED: use initialInsertMethod instead
      initialInsertMethod: options.initialInsertMethod,
      onInitialSync: options.onInitialSync,
      onError: options.onError,
    })
    return {
      unsubscribe: multiShapeSub.unsubscribe,
      get isUpToDate() {
        return multiShapeSub.isUpToDate
      },
      stream: multiShapeSub.streams.shape,
    }
  }
  const deleteSubscription = async (key: string) => {
    await deleteSubscriptionState({
      pg,
      metadataSchema,
      subscriptionKey: key,
    })
  }

  const namespaceObj = {
    initMetadataTables,
    syncShapesToTables,
    syncShapeToTable,
    deleteSubscription,
  }

  const close = async () => {
    for (const { stream, aborter } of streams) {
      stream.unsubscribeAll()
      aborter.abort()
    }
  }

  return {
    namespaceObj,
    close,
  }
}

export type SyncNamespaceObj = Awaited<
  ReturnType<typeof createPlugin>
>['namespaceObj']

export type PGliteWithSync = PGliteInterface & {
  sync: SyncNamespaceObj
}

export function electricSync(options?: ElectricSyncOptions) {
  return {
    name: 'Postgres Sync',
    setup: async (pg: PGliteInterface) => {
      const { namespaceObj, close } = await createPlugin(pg, options)
      return {
        namespaceObj,
        close,
      }
    },
  } satisfies Extension
}
