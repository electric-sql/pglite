/** The worker of a Postgres process in a browser: see process.ts */
import { createCallStackCheck } from './callStack.js'
import { runProcess } from './process.js'
import type { LaunchDescriptor, WebWorkerMessage } from './shared.js'

// (the types of a worker are not among those the package is compiled with)
const worker = globalThis as unknown as {
  postMessage(message: WebWorkerMessage): void
  onmessage: (event: { data: unknown }) => void
  close(): void
}
const post = (message: WebWorkerMessage) => worker.postMessage(message)

worker.onmessage = async ({ data }) => {
  const { descriptor, lock } = data as {
    descriptor: LaunchDescriptor
    lock: string
  }
  // The main thread learns from this lock when the worker has ended: hold it
  // until then, and do nothing without it (see startWorker in web.ts).
  await new Promise<void>((resolve) => {
    void navigator.locks.request(lock, () => {
      resolve()
      return new Promise(() => {})
    })
  })
  post({ type: 'locked' })
  try {
    await runProcess(descriptor, {
      post,
      callStackLow: createCallStackCheck(),
    })
  } catch (e: any) {
    // a crash: the main thread records it when it sees the thread end
    const text = `process crashed: ${e?.stack ?? e}`
    post({ type: 'log', text, error: true })
  }
  // much faster than being terminated, and what was posted still arrives
  worker.close()
}
