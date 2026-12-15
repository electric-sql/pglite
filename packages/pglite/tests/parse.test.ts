import { describe, it, expect } from 'vitest'
import {
  RowDescriptionMessage,
  DataRowMessage,
  CommandCompleteMessage,
  ParameterDescriptionMessage,
} from '@electric-sql/pg-protocol/messages'
import { parseResults, parseDescribeStatementResults } from '../src/parse.js'
import { parsers as defaultParsers } from '../src/types.js'

function rowDescription(
  fields: Array<{ name: string; dataTypeID: number }>,
): RowDescriptionMessage {
  const msg = new RowDescriptionMessage(0, fields.length)
  msg.fields = fields.map((field, i) => ({
    name: field.name,
    tableID: 0,
    columnID: i + 1,
    dataTypeID: field.dataTypeID,
    dataTypeSize: -1,
    dataTypeModifier: -1,
    format: 'text',
  }))
  return msg
}

describe('parseResults', () => {
  it('parses object and array rows with mixed types, nulls, and unknown OIDs', () => {
    const messages = [
      rowDescription([
        { name: 'id', dataTypeID: 23 },
        { name: 'name', dataTypeID: 25 },
        { name: 'active', dataTypeID: 16 },
        { name: 'meta', dataTypeID: 3802 },
        { name: 'raw', dataTypeID: 999999 },
      ]),
      new DataRowMessage(0, ['1', 'alice', 't', '{"a":1}', 'custom']),
      new DataRowMessage(0, ['2', null, 'f', null, null]),
      new CommandCompleteMessage(0, 'SELECT 2'),
    ]

    const objRes = parseResults(messages, defaultParsers)
    expect(objRes).toEqual([
      {
        fields: [
          { name: 'id', dataTypeID: 23 },
          { name: 'name', dataTypeID: 25 },
          { name: 'active', dataTypeID: 16 },
          { name: 'meta', dataTypeID: 3802 },
          { name: 'raw', dataTypeID: 999999 },
        ],
        rows: [
          { id: 1, name: 'alice', active: true, meta: { a: 1 }, raw: 'custom' },
          { id: 2, name: null, active: false, meta: null, raw: null },
        ],
        command: 'SELECT',
        affectedRows: 0,
        rowCount: 2,
      },
    ])

    const arrRes = parseResults(messages, defaultParsers, { rowMode: 'array' })
    expect(arrRes[0].rows).toEqual([
      [1, 'alice', true, { a: 1 }, 'custom'],
      [2, null, false, null, null],
    ])
  })

  it('resolves Proxy query parsers once per column rather than per cell', () => {
    const lookedUp: string[] = []
    const queryParsers = new Proxy<Record<number, (x: string) => unknown>>(
      {},
      {
        get(_target, prop) {
          lookedUp.push(String(prop))
          if (prop === '23') return (x: string) => `id:${x}`
          return undefined
        },
      },
    )

    const messages = [
      rowDescription([
        { name: 'id', dataTypeID: 23 },
        { name: 'label', dataTypeID: 25 },
      ]),
      ...Array.from(
        { length: 50 },
        (_, i) => new DataRowMessage(0, [String(i), `v${i}`]),
      ),
      new CommandCompleteMessage(0, 'SELECT 50'),
    ]

    const res = parseResults(messages, defaultParsers, {
      parsers: queryParsers,
    })
    expect(lookedUp).toEqual(['23', '25'])
    expect(res[0].rows[0]).toEqual({ id: 'id:0', label: 'v0' })
    expect(res[0].rows[49]).toEqual({ id: 'id:49', label: 'v49' })
  })

  it('falls back to built-in parsers when defaultParsers omits a type', () => {
    const messages = [
      rowDescription([{ name: 'n', dataTypeID: 23 }]),
      new DataRowMessage(0, ['42']),
      new CommandCompleteMessage(0, 'SELECT 1'),
    ]

    const res = parseResults(messages, {})
    expect(res[0].rows).toEqual([{ n: 42 }])
  })

  it('matches Object.fromEntries semantics for duplicate names and __proto__', () => {
    const messages = [
      rowDescription([
        { name: 'dup', dataTypeID: 23 },
        { name: 'dup', dataTypeID: 23 },
        { name: '__proto__', dataTypeID: 25 },
      ]),
      new DataRowMessage(0, ['1', '2', 'safe']),
      new CommandCompleteMessage(0, 'SELECT 1'),
    ]

    const row = parseResults(messages, defaultParsers)[0].rows[0] as Record<
      string,
      unknown
    >
    expect(row.dup).toBe(2)
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(row, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(row, '__proto__')?.value).toBe(
      'safe',
    )
  })

  it('resets column metadata across multiple result sets and handles empty results', () => {
    const messages = [
      rowDescription([{ name: 'a', dataTypeID: 23 }]),
      new DataRowMessage(0, ['1']),
      new CommandCompleteMessage(0, 'SELECT 1'),
      rowDescription([
        { name: 'b', dataTypeID: 25 },
        { name: 'c', dataTypeID: 16 },
      ]),
      new DataRowMessage(0, ['hi', 't']),
      new CommandCompleteMessage(0, 'SELECT 1'),
    ]

    const res = parseResults(messages, defaultParsers)
    expect(res).toHaveLength(2)
    expect(res[0].rows).toEqual([{ a: 1 }])
    expect(res[1].rows).toEqual([{ b: 'hi', c: true }])

    expect(parseResults([], defaultParsers)).toEqual([
      { affectedRows: 0, rows: [], fields: [] },
    ])
  })

  it('ignores stray dataRow before rowDescription and parses parameter descriptions', () => {
    const messages = [
      new DataRowMessage(0, ['orphan']),
      new CommandCompleteMessage(0, 'INSERT 0 3'),
    ]
    const res = parseResults(messages, defaultParsers)
    expect(res[0]).toMatchObject({
      rows: [],
      fields: [],
      command: 'INSERT',
      affectedRows: 3,
      rowCount: 3,
    })

    const pd = new ParameterDescriptionMessage(0, 2)
    pd.dataTypeIDs = [23, 25]
    expect(parseDescribeStatementResults([pd])).toEqual([23, 25])
    expect(parseDescribeStatementResults([])).toEqual([])
  })
})
