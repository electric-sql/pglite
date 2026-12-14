import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'
import { applyMessagesToTableWithCopy } from '../src/apply'
import type { InsertChangeMessage } from '../src/types'

describe('applyMessagesToTableWithCopy', () => {
  it('stores text values that are special in CSV unchanged', async () => {
    const pg = await PGlite.create()
    await pg.exec('CREATE TABLE copy_text (id INT PRIMARY KEY, value TEXT);')

    const values = [
      '\\N',
      'carriage\rreturn',
      'crlf\r\n',
      '',
      'a, "b"\nc',
      null,
    ]
    const rows = values.map((value, id) => ({ id, value }))

    await applyMessagesToTableWithCopy({
      pg,
      table: 'copy_text',
      messages: rows.map(
        (value) =>
          ({
            key: String(value.id),
            value,
            headers: { operation: 'insert' },
          }) as InsertChangeMessage,
      ),
      debug: false,
    })

    const result = await pg.query('SELECT id, value FROM copy_text ORDER BY id')
    expect(result.rows).toEqual(rows)
    await pg.close()
  })
})
