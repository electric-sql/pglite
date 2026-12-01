import { describe, it, expect, vi, afterEach } from 'vitest'
import { PGliteWorker } from '../src/worker/index.js'

// Node has no navigator.locks, so grant each lock on the next microtask
// and keep track of the ones that are held
const held = new Set<string>()
const locks = {
  request: (name: string, callback: () => Promise<void>) =>
    Promise.resolve().then(async () => {
      held.add(name)
      try {
        await callback()
      } finally {
        held.delete(name)
      }
    }),
}

let openChannels = 0
class CountingBroadcastChannel extends BroadcastChannel {
  #open = true
  constructor(name: string) {
    super(name)
    openChannels++
  }
  close() {
    if (this.#open) {
      this.#open = false
      openChannels--
    }
    super.close()
  }
}

class FakeWorker extends EventTarget {
  postMessage(message: { type: string }) {
    if (message.type === 'init') {
      setTimeout(() => this.#send({ type: 'ready', id: 'fake-worker' }))
    }
  }

  terminate() {}

  announce() {
    this.#send({ type: 'here' })
  }

  #send(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

describe('PGliteWorker close during init', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    held.clear()
    openChannels = 0
  })

  it('releases the tab close lock when closed before it is granted', async () => {
    vi.stubGlobal('navigator', { locks })
    vi.stubGlobal('BroadcastChannel', CountingBroadcastChannel)
    const worker = new FakeWorker()
    const pg = new PGliteWorker(worker as unknown as Worker)
    // Close in the same task that delivers `ready`, so `#init` is still
    // waiting for the tab close lock when `close()` runs
    worker.addEventListener('message', (event) => {
      if ((event as MessageEvent).data.type === 'ready') pg.close()
    })
    worker.announce()
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(pg.closed).toBe(true)
    expect([...held]).toEqual([])
    expect(openChannels).toBe(0)
  })
})
