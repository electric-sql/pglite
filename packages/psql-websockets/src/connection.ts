export interface ConnectionParams {
  host: string
  port: string
  user: string
  password: string
  database: string
}

/**
 * Parses a `postgresql://user:password@host[:port]/database` URL.
 * Error messages never include the input, because it contains the password.
 */
export function parseConnectionString(input: string): ConnectionParams {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error(
      'Invalid connection string, expected postgresql://user:password@host/database',
    )
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(
      'The connection string must start with postgres:// or postgresql://',
    )
  }
  const user = decodeURIComponent(url.username)
  if (!url.hostname || !user) {
    throw new Error('The connection string must contain a host and a user')
  }
  return {
    host: url.hostname,
    port: url.port || '5432',
    user,
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)) || user,
  }
}

/** Throws if the URL can't be used for a WebSocket, returns it otherwise. */
export function checkWebSocketUrl(input: string): string {
  let url: URL | undefined
  try {
    url = new URL(input.trim())
  } catch {
    // handled below
  }
  if (url?.protocol !== 'ws:' && url?.protocol !== 'wss:') {
    throw new Error('The WebSocket URL must start with ws:// or wss://')
  }
  return url.href
}
