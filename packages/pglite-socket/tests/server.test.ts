import { describe, it, expect, afterEach } from 'vitest'
import { spawn, ChildProcess, SpawnOptions } from 'node:child_process'
import { createConnection } from 'net'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const serverScript = path.resolve(__dirname, '../src/scripts/server.ts')
const require = createRequire(import.meta.url)
const tsxCli = require.resolve('tsx/cli')

function spawnServer(args: string[], options: SpawnOptions = {}): ChildProcess {
  return spawn(process.execPath, [tsxCli, serverScript, ...args], options)
}

// Helper to wait for a port to be available
async function waitForPort(port: number, timeout = 15000): Promise<boolean> {
  const start = Date.now()

  while (Date.now() - start < timeout) {
    try {
      const socket = createConnection({ port, host: '127.0.0.1' })
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', () => {
          socket.end()
          resolve()
        })
        socket.on('error', reject)
      })
      return true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  return false
}

describe('Server Script Tests', () => {
  const TEST_PORT_BASE = 15500
  let currentTestPort = TEST_PORT_BASE

  // Get a unique port for each test
  function getTestPort(): number {
    return ++currentTestPort
  }

  describe('Help and Basic Functionality', () => {
    it('should show help when --help flag is used', async () => {
      const serverProcess = spawnServer(['--help'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      let output = ''
      serverProcess.stdout?.on('data', (data) => {
        output += data.toString()
      })

      serverProcess.stderr?.on('data', (data) => {
        console.error(data.toString())
      })

      await new Promise<void>((resolve) => {
        serverProcess.on('exit', (code) => {
          expect(code).toBe(0)
          expect(output).toContain('PGlite Socket Server')
          expect(output).toContain('Usage:')
          expect(output).toContain('Options:')
          expect(output).toContain('--db')
          expect(output).toContain('--port')
          expect(output).toContain('--host')
          resolve()
        })
      })
    }, 10000)

    it('should accept and use debug level parameter', async () => {
      const testPort = getTestPort()
      const serverProcess = spawnServer(
        ['--port', testPort.toString(), '--debug', '2'],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )

      let output = ''
      serverProcess.stdout?.on('data', (data) => {
        output += data.toString()
      })

      serverProcess.stderr?.on('data', (data) => {
        console.error(data.toString())
      })

      // Wait for server to start
      await waitForPort(testPort)

      // Kill the server
      serverProcess.kill('SIGTERM')

      await new Promise<void>((resolve) => {
        serverProcess.on('exit', () => {
          expect(output).toContain('Debug level: 2')
          resolve()
        })
      })
    }, 10000)
  })

  describe('Server Startup and Connectivity', () => {
    let serverProcess: ChildProcess | null = null

    afterEach(async () => {
      if (serverProcess) {
        serverProcess.kill('SIGTERM')
        await new Promise<void>((resolve) => {
          if (serverProcess) {
            serverProcess.on('exit', () => resolve())
          } else {
            resolve()
          }
        })
        serverProcess = null
      }
    })

    it('should start server on TCP port and accept connections', async () => {
      const testPort = getTestPort()

      serverProcess = spawnServer(['--port', testPort.toString()], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      let output = ''
      serverProcess.stdout?.on('data', (data) => {
        output += data.toString()
      })

      serverProcess.stderr?.on('data', (data) => {
        console.error(data.toString())
      })

      // Wait for server to be ready
      const isReady = await waitForPort(testPort)
      expect(isReady).toBe(true)

      // Check that we can connect
      const socket = createConnection({ port: testPort, host: '127.0.0.1' })
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', resolve)
        socket.on('error', reject)
        setTimeout(() => reject(new Error('Connection timeout')), 3000)
      })
      socket.end()

      expect(output).toContain('PGlite database initialized')
      expect(output).toContain(`"port":${testPort}`)
    }, 10000)

    it('should pass the assigned TCP port to the child process', async () => {
      const server = spawnServer(
        [
          '--port=0',
          '--include-database-url',
          '--run',
          'node -p process.env.DATABASE_URL',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      )
      serverProcess = server

      let databaseUrl: string | undefined
      const output = createInterface({ input: server.stdout })
      for await (const line of output) {
        if (line.startsWith('postgresql://')) {
          databaseUrl = line
          break
        }
      }

      if (!databaseUrl)
        throw new Error('Child process did not print DATABASE_URL')
      expect(Number(new URL(databaseUrl).port)).toBeGreaterThan(0)

      const sql = postgres(databaseUrl, {
        connect_timeout: 3,
        fetch_types: false,
      })
      try {
        expect(await sql`select 1 as value`).toEqual([{ value: 1 }])
      } finally {
        await sql.end()
      }
    }, 10000)

    it('should work with memory database', async () => {
      const testPort = getTestPort()

      serverProcess = spawnServer(
        ['--port', testPort.toString(), '--db', 'memory://'],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )

      let output = ''
      serverProcess.stdout?.on('data', (data) => {
        output += data.toString()
      })

      serverProcess.stderr?.on('data', (data) => {
        console.error(data.toString())
      })

      const isReady = await waitForPort(testPort)
      expect(isReady).toBe(true)
      expect(output).toContain('Initializing PGLite with database: memory://')
    }, 10000)
  })

  describe('Configuration Options', () => {
    let serverProcess: ChildProcess | null = null

    afterEach(async () => {
      if (serverProcess) {
        serverProcess.kill('SIGTERM')
        await new Promise<void>((resolve) => {
          if (serverProcess) {
            serverProcess.on('exit', () => resolve())
          } else {
            resolve()
          }
        })
        serverProcess = null
      }
    })

    it('should handle different hosts', async () => {
      const testPort = getTestPort()

      serverProcess = spawnServer(
        ['--port', testPort.toString(), '--host', '0.0.0.0'],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )

      let output = ''
      serverProcess.stdout?.on('data', (data) => {
        output += data.toString()
      })

      serverProcess.stderr?.on('data', (data) => {
        console.error(data.toString())
      })

      const isReady = await waitForPort(testPort)
      expect(isReady).toBe(true)
      serverProcess.kill()
      await new Promise<void>((resolve) => {
        serverProcess.on('exit', () => {
          expect(output).toContain(`"host":"0.0.0.0"`)
          serverProcess = null
          resolve()
        })
      })
    }, 10000)
  })

  describe('Subprocess Execution (--run)', () => {
    let serverProcess: ChildProcess | null = null
    let tempDir: string | null = null

    afterEach(async () => {
      if (serverProcess) {
        if (
          serverProcess.exitCode === null &&
          serverProcess.signalCode === null
        ) {
          serverProcess.kill('SIGTERM')
          await new Promise<void>((resolve) => {
            serverProcess?.once('exit', () => resolve())
          })
        }
        serverProcess = null
      }
      if (tempDir) {
        fs.rmSync(tempDir, { recursive: true, force: true })
        tempDir = null
      }
    })

    function envWithPathPrefix(dir: string): NodeJS.ProcessEnv {
      const pathKey =
        Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ??
        'PATH'
      const currentPath = process.env[pathKey]
      return {
        ...process.env,
        [pathKey]: currentPath ? `${dir}${path.delimiter}${currentPath}` : dir,
      }
    }

    it('should execute PATH-resolved shim commands (.cmd on Windows)', async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-run-shim-'))
      const isWin = process.platform === 'win32'
      const shimName = 'pglite-test-shim'
      const shimPath = path.join(tempDir, isWin ? `${shimName}.cmd` : shimName)

      if (isWin) {
        fs.writeFileSync(
          shimPath,
          ['@echo off', 'echo SHIM_RAN=%~1:%DATABASE_URL%'].join('\r\n'),
        )
      } else {
        fs.writeFileSync(
          shimPath,
          ['#!/bin/sh', 'echo "SHIM_RAN=$1:$DATABASE_URL"'].join('\n'),
          { mode: 0o755 },
        )
      }

      const server = spawnServer(
        [
          '--port=0',
          '--include-database-url',
          '--run',
          `${shimName} hello-shim`,
        ],
        {
          env: envWithPathPrefix(tempDir),
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      serverProcess = server

      let stderr = ''
      server.stderr?.on('data', (data) => {
        stderr += data.toString()
      })

      let shimLine: string | undefined
      if (server.stdout) {
        for await (const line of createInterface({ input: server.stdout })) {
          if (line.startsWith('SHIM_RAN=')) {
            shimLine = line
            break
          }
        }
      }

      expect(stderr).not.toContain('DEP0190')
      expect(shimLine).toMatch(
        /^SHIM_RAN=hello-shim:postgresql:\/\/postgres:postgres@127\.0\.0\.1:\d+\/postgres$/,
      )
    }, 10000)

    it.runIf(process.platform === 'win32')(
      'should execute batch files in paths with spaces and quoted args on Windows',
      async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pglite space test-'))
        const batchPath = path.join(tempDir, 'run check.cmd')
        fs.writeFileSync(
          batchPath,
          ['@echo off', 'echo BATCH_ARG=%~1'].join('\r\n'),
        )

        const server = spawnServer(
          ['--port=0', '--run', `"${batchPath}" "hello world"`],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        )
        serverProcess = server

        let stderr = ''
        server.stderr?.on('data', (data) => {
          stderr += data.toString()
        })

        let batchLine: string | undefined
        if (server.stdout) {
          for await (const line of createInterface({ input: server.stdout })) {
            if (line.startsWith('BATCH_ARG=')) {
              batchLine = line
              break
            }
          }
        }

        expect(stderr).not.toContain('DEP0190')
        expect(batchLine).toBe('BATCH_ARG=hello world')
      },
      10000,
    )
  })
})
