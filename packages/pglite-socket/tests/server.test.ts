import { describe, it, expect, afterEach } from 'vitest'
import { spawn, ChildProcess } from 'node:child_process'
import { createConnection } from 'net'
import { createInterface } from 'node:readline'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const serverScript = path.resolve(__dirname, '../src/scripts/server.ts')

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
      const serverProcess = spawn('tsx', [serverScript, '--help'], {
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
      const serverProcess = spawn(
        'tsx',
        [serverScript, '--port', testPort.toString(), '--debug', '2'],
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

      serverProcess = spawn(
        'tsx',
        [serverScript, '--port', testPort.toString()],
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
      const server = spawn(
        'tsx',
        [
          serverScript,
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

      serverProcess = spawn(
        'tsx',
        [serverScript, '--port', testPort.toString(), '--db', 'memory://'],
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

      serverProcess = spawn(
        'tsx',
        [serverScript, '--port', testPort.toString(), '--host', '0.0.0.0'],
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

  describe('Running a command', () => {
    async function runServer(
      args: string[],
    ): Promise<{ code: number | null; stdout: string[] }> {
      const server = spawn('tsx', [serverScript, '--port=0', ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const stdout: string[] = []
      createInterface({ input: server.stdout }).on('line', (line) =>
        stdout.push(line),
      )
      const code = await new Promise<number | null>((resolve) =>
        server.on('exit', resolve),
      )
      return { code, stdout }
    }

    it.skipIf(
      !Object.values(networkInterfaces())
        .flat()
        .some((i) => i?.address === '::1'),
    )(
      'passes a valid IPv6 DATABASE_URL to the child process',
      async () => {
        const { code, stdout } = await runServer([
          '--host=::1',
          '--include-database-url',
          '--exit-after-run',
          '--run',
          'node -p process.env.DATABASE_URL',
        ])
        expect(code).toBe(0)
        const url = new URL(
          stdout.find((line) => line.startsWith('postgresql://'))!,
        )
        expect(url.hostname).toBe('[::1]')
        expect(Number(url.port)).toBeGreaterThan(0)
      },
      10000,
    )

    it('should run the command through a shell and exit with it when --exit-after-run is set', async () => {
      const { code, stdout } = await runServer([
        '--include-database-url',
        '--exit-after-run',
        '--run',
        'echo first && node -p process.env.DATABASE_URL',
      ])

      expect(code).toBe(0)
      expect(stdout).toContain('first')
      expect(stdout.some((line) => line.startsWith('postgresql://'))).toBe(true)
    }, 10000)

    it("should exit with the command's exit code when --exit-after-run is set", async () => {
      const { code } = await runServer(['--exit-after-run', '--run', 'exit 3'])
      expect(code).toBe(3)
    }, 10000)
  })
})
