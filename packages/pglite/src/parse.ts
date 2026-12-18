import {
  BackendMessage,
  RowDescriptionMessage,
  DataRowMessage,
  CommandCompleteMessage,
  ParameterDescriptionMessage,
} from '@electric-sql/pg-protocol/messages'
import type { Results, QueryOptions } from './interface.js'
import { parsers as builtinParsers, type Parser } from './types.js'

/**
 * This function is used to parse the results of either a simple or extended query.
 * https://www.postgresql.org/docs/current/protocol-flow.html#PROTOCOL-FLOW-SIMPLE-QUERY
 */
export function parseResults(
  messages: Array<BackendMessage>,
  defaultParsers: Record<number | string, Parser>,
  options?: QueryOptions,
  blob?: Blob,
): Array<Results> {
  const resultSets: Results[] = []
  let currentResultSet: Results = { rows: [], fields: [] }
  let fieldNames: string[] | undefined
  let fieldTypes: number[] | undefined
  let fieldParsers: Array<Parser | undefined> | undefined
  let affectedRows = 0

  const queryParsers = options?.parsers
  const isArrayMode = options?.rowMode === 'array'

  for (let m = 0; m < messages.length; m++) {
    const message = messages[m]
    switch (message.name) {
      case 'rowDescription': {
        const msg = message as RowDescriptionMessage
        const n = msg.fields.length
        const fields = new Array<{ name: string; dataTypeID: number }>(n)
        fieldNames = new Array<string>(n)
        fieldTypes = new Array<number>(n)
        fieldParsers = new Array<Parser | undefined>(n)
        for (let i = 0; i < n; i++) {
          const field = msg.fields[i]
          const type = field.dataTypeID
          fields[i] = { name: field.name, dataTypeID: type }
          fieldNames[i] = field.name
          fieldTypes[i] = type
          fieldParsers[i] =
            queryParsers?.[type] ?? defaultParsers[type] ?? builtinParsers[type]
        }
        currentResultSet.fields = fields
        break
      }
      case 'dataRow': {
        if (!fieldNames || !fieldTypes || !fieldParsers) break
        const msg = message as DataRowMessage
        const rawFields = msg.fields
        const n = rawFields.length
        if (isArrayMode) {
          const row = new Array<unknown>(n)
          for (let i = 0; i < n; i++) {
            const raw = rawFields[i]
            if (raw === null) {
              row[i] = null
            } else {
              const parser = fieldParsers[i]
              row[i] = parser ? parser(raw, fieldTypes[i]) : raw
            }
          }
          currentResultSet.rows.push(row)
        } else {
          // rowMode === "object"
          const row: Record<string, unknown> = {}
          for (let i = 0; i < n; i++) {
            const raw = rawFields[i]
            let value: unknown
            if (raw === null) {
              value = null
            } else {
              const parser = fieldParsers[i]
              value = parser ? parser(raw, fieldTypes[i]) : raw
            }
            const name = fieldNames[i]
            if (name === '__proto__') {
              Object.defineProperty(row, name, {
                value,
                writable: true,
                enumerable: true,
                configurable: true,
              })
            } else {
              row[name] = value
            }
          }
          currentResultSet.rows.push(row)
        }
        break
      }
      case 'commandComplete': {
        const msg = message as CommandCompleteMessage

        // A command tag that carries a row count ends in it ("SELECT 2",
        // "UPDATE 3", "INSERT 0 5"); all other tags end in a word
        // ("CREATE TABLE").
        const parts = msg.text.split(' ')
        const command = parts[0]
        const rowCount = parseInt(parts[parts.length - 1], 10)

        switch (command) {
          case 'INSERT':
          case 'UPDATE':
          case 'DELETE':
          case 'COPY':
          case 'MERGE':
            affectedRows += rowCount
            break
        }

        const result = {
          ...currentResultSet,
          command,
          affectedRows,
        }

        if (!Number.isNaN(rowCount)) {
          result.rowCount = rowCount
        }

        if (blob) {
          result.blob = blob
        }

        resultSets.push(result)

        currentResultSet = { rows: [], fields: [] }
        fieldNames = undefined
        fieldTypes = undefined
        fieldParsers = undefined
        break
      }
    }
  }

  if (resultSets.length === 0) {
    resultSets.push({
      affectedRows: 0,
      rows: [],
      fields: [],
    })
  }

  return resultSets
}

/** Get the dataTypeIDs from a list of messages, if it's available. */
export function parseDescribeStatementResults(
  messages: Array<BackendMessage>,
): number[] {
  const message = messages.find(
    (msg): msg is ParameterDescriptionMessage =>
      msg.name === 'parameterDescription',
  )

  if (message) {
    return message.dataTypeIDs
  }

  return []
}
