import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PGliteWorker } from '../src/worker/index'

class FakeWorker extends EventTarget {
  terminated = false
  postMessage(message: { type: string }) {
    if (message.type === 'init') {
      setTimeout(() => {
        this.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'ready', id: 'test-worker' },
          }),
        )
      }, 0)
    }
  }
  terminate() {
    this.terminated = true
  }
  announce() {
    this.dispatchEvent(new MessageEvent('message', { data: { type: 'here' } }))
  }
}

const flush = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))

describe('PGliteWorker close() during init (#1255)', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator',
  )
  const originalBroadcastChannel = globalThis.BroadcastChannel

  let heldLocks: Set<string>
  let openChannels: Set<string>
  let tabHerePosts: number
  let pendingLockGrant: (() => void) | null

  beforeEach(() => {
    heldLocks = new Set()
    openChannels = new Set()
    tabHerePosts = 0
    pendingLockGrant = null

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          request: (name: string, cb: () => Promise<unknown>) =>
            Promise.resolve().then(async () => {
              heldLocks.add(name)
              try {
                await cb()
              } finally {
                heldLocks.delete(name)
              }
            }),
        },
      },
    })

    const NativeBC = originalBroadcastChannel
    globalThis.BroadcastChannel = class TrackingBroadcastChannel extends (
      NativeBC
    ) {
      #isOpen = true
      #name: string
      constructor(name: string) {
        super(name)
        this.#name = name
        openChannels.add(name)
      }
      postMessage(message: unknown) {
        if (
          typeof message === 'object' &&
          message !== null &&
          (message as { type?: string }).type === 'tab-here'
        ) {
          tabHerePosts++
        }
        return super.postMessage(message)
      }
      close() {
        if (this.#isOpen) {
          this.#isOpen = false
          openChannels.delete(this.#name)
        }
        return super.close()
      }
    }
  })

  afterEach(() => {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator)
    } else {
      delete (globalThis as { navigator?: unknown }).navigator
    }
    globalThis.BroadcastChannel = originalBroadcastChannel
  })

  it('releases lock and avoids opening channels when closed on worker ready', async () => {
    const worker = new FakeWorker()
    const pg = new PGliteWorker(worker as unknown as Worker)
    worker.addEventListener('message', (event) => {
      if ((event as MessageEvent<{ type: string }>).data.type === 'ready') {
        void pg.close()
      }
    })
    worker.announce()

    await flush(100)

    expect(pg.closed).toBe(true)
    expect(heldLocks.size).toBe(0)
    expect(openChannels.size).toBe(0)
    expect(tabHerePosts).toBe(0)
    expect(worker.terminated).toBe(true)
  })

  it('releases lock immediately when close() runs while lock acquisition is pending', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          request: (name: string, cb: () => Promise<unknown>) =>
            new Promise<void>((resolve) => {
              pendingLockGrant = () => {
                heldLocks.add(name)
                Promise.resolve(cb()).finally(() => {
                  heldLocks.delete(name)
                  resolve()
                })
              }
            }),
        },
      },
    })

    const worker = new FakeWorker()
    const pg = new PGliteWorker(worker as unknown as Worker)
    worker.announce()

    // Wait until #init is blocked on acquireLock()
    await flush(30)
    expect(pendingLockGrant).not.toBeNull()

    await pg.close()
    pendingLockGrant!()
    await flush(100)

    expect(pg.closed).toBe(true)
    expect(heldLocks.size).toBe(0)
    expect(openChannels.size).toBe(0)
    expect(tabHerePosts).toBe(0)
  })

  it('exits cleanly when closed before worker sends here', async () => {
    let extClosed = 0
    const worker = new FakeWorker()
    const pg = new PGliteWorker(worker as unknown as Worker, {
      extensions: {
        dummy: {
          name: 'dummy',
          setup: async () => ({
            close: async () => {
              extClosed++
            },
          }),
        },
      },
    })

    await flush(10)
    await pg.close()
    worker.announce()
    await flush(50)

    expect(pg.closed).toBe(true)
    expect(heldLocks.size).toBe(0)
    expect(openChannels.size).toBe(0)
    expect(tabHerePosts).toBe(0)
    expect(extClosed).toBe(1)
  })
})
