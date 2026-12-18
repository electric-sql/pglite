import { describe, expect, it } from 'vitest'
import { checkWebSocketUrl, parseConnectionString } from '../src/connection'

describe('parseConnectionString', () => {
  it('parses a connection string', () => {
    expect(
      parseConnectionString(
        ' postgresql://me:p%40ss@db.example.com/mydb?sslmode=require\n',
      ),
    ).toEqual({
      host: 'db.example.com',
      port: '5432',
      user: 'me',
      password: 'p@ss',
      database: 'mydb',
    })
  })

  it('defaults the database to the user, like libpq', () => {
    expect(parseConnectionString('postgres://me@host:6543')).toMatchObject({
      port: '6543',
      database: 'me',
      password: '',
    })
  })

  it.each([
    'secret',
    'https://me:secret@host/db',
    'postgres://:secret@host/db',
  ])('rejects %s without leaking the input', (input) => {
    expect(() => parseConnectionString(input)).toThrowError(/^(?!.*secret).*$/)
  })
})

describe('checkWebSocketUrl', () => {
  it('accepts ws:// and wss:// URLs', () => {
    expect(checkWebSocketUrl(' wss://example.com/v2 ')).toBe(
      'wss://example.com/v2',
    )
    expect(checkWebSocketUrl('ws://localhost:5433')).toBe(
      'ws://localhost:5433/',
    )
  })

  it.each(['', 'localhost:5433', 'https://example.com'])(
    'rejects "%s"',
    (input) => {
      expect(() => checkWebSocketUrl(input)).toThrowError(/ws:\/\//)
    },
  )
})
