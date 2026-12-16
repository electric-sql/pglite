#!/usr/bin/env node

import { WorkerPostmaster } from '@electric-sql/pglite/multiproc'
import type { DebugLevel } from '@electric-sql/pglite'
import { PGLiteSocketMultiServer, DEFAULT_MAX_CONNECTIONS } from '../index'
import { parseArgs } from 'node:util'
import { spawn, type ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'

const args = parseArgs({
  options: {
    db: { type: 'string', short: 'd', default: './pgdata' },
    port: { type: 'string', short: 'p', default: '5432' },
    host: { type: 'string', short: 'h', default: '127.0.0.1' },
    path: { type: 'string', short: 'u', default: undefined },
    debug: { type: 'string', short: 'v', default: '0' },
    'max-connections': {
      type: 'string',
      short: 'm',
      default: String(DEFAULT_MAX_CONNECTIONS),
    },
    set: { type: 'string', short: 'c', multiple: true, default: [] },
    mount: { type: 'string', multiple: true, default: [] },
    'runtime-dir': { type: 'string', default: undefined },
    run: { type: 'string', short: 'r', default: undefined },
    'include-database-url': { type: 'boolean', default: false },
    help: { type: 'boolean', short: '?', default: false },
  },
})

const help = `PGlite multi-process socket server
Every connection gets its own Postgres backend process, in a worker.

Usage: pglite-server-multi [options]

Options:
  -d, --db=PATH              Database directory, on disk (default: ./pgdata)
  -p, --port=PORT            Port to listen on (default: 5432)
  -h, --host=HOST            Host to bind to (default: 127.0.0.1)
  -u, --path=UNIX            Unix socket to bind to (default: none). Takes precedence over host:port
  -v, --debug=LEVEL          Debug level 0-5 (default: 0); 1 prints the log of
                             the server, 2 and more also the traffic
  -m, --max-connections=N    Connections accepted at once (default: ${DEFAULT_MAX_CONNECTIONS})
  -c, --set=NAME=VALUE       Postgres configuration parameter; can be repeated
  --mount=HOSTDIR[:PATH]     Make a directory of the host visible to the server,
                             at PATH (default: the same path); can be repeated
  --runtime-dir=PATH         Where the files of the installation are unpacked
                             (default: a directory under the temporary directory)
  -r, --run=COMMAND          Command to run after the server starts
  --include-database-url     Include DATABASE_URL in the environment of the command
`

async function main() {
  if (args.values.help) {
    console.log(help)
    process.exit(0)
  }
  const debug = parseInt(args.values.debug as string, 10) as DebugLevel
  const dataDir = args.values.db as string

  console.log(`Starting the postmaster on ${dataDir}...`)
  const hostMounts: Record<string, string> = {}
  for (const mount of args.values.mount as string[]) {
    const [hostDir, at] = mount.split(':')
    hostMounts[at ?? resolve(hostDir)] = resolve(hostDir)
  }
  const postmaster = await WorkerPostmaster.create(dataDir, {
    debug,
    startParams: (args.values.set as string[]).flatMap((s) => ['-c', s]),
    hostMounts,
    runtimeDir: args.values['runtime-dir'] as string | undefined,
  })

  const server = new PGLiteSocketMultiServer({
    postmaster,
    port: parseInt(args.values.port as string, 10),
    host: args.values.host as string,
    path: args.values.path as string | undefined,
    maxConnections: parseInt(args.values['max-connections'] as string, 10),
    inspect: debug > 1,
    debug: debug > 0,
  })
  server.addEventListener('connection', (event) => {
    const { clientAddress, clientPort, backendPid } = (event as CustomEvent)
      .detail
    console.log(
      `Client connected from ${clientAddress}:${clientPort}, backend pid ${backendPid}`,
    )
  })
  server.addEventListener('error', (event) => {
    console.error('Socket server error:', (event as CustomEvent).detail)
  })
  await server.start()
  console.log(
    `PGlite multi-process server listening on ${server.getServerConn()}`,
  )

  let child: ChildProcess | undefined
  let shuttingDown = false
  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log('\nShutting down...')
    child?.kill('SIGTERM')
    await server.stop()
    await postmaster.close()
    process.exit(exitCode)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())

  const command = args.values.run as string | undefined
  if (command) {
    const env = { ...process.env }
    if (args.values['include-database-url']) {
      env.DATABASE_URL = args.values.path
        ? `postgresql://postgres:postgres@/postgres?host=${args.values.path}`
        : `postgresql://postgres:postgres@${server.getServerConn()}/postgres?sslmode=disable`
    }
    child = spawn(command, { shell: true, stdio: 'inherit', env })
    child.on('exit', (code) => void shutdown(code ?? 0))
  }
}

main().catch((err) => {
  console.error('Failed to start the server:', err)
  process.exit(1)
})
