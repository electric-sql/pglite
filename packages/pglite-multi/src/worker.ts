/** The worker of a Postgres process on Node.js: see process.ts */
import * as wt from 'node:worker_threads'
import * as fs from 'node:fs'
import { runProcess } from './process.js'
import type { LaunchDescriptor, WorkerRequest } from './shared.js'

const port = wt.parentPort!
const post = (request: WorkerRequest) => port.postMessage(request)
const log = (text: string) => post({ type: 'log', text, error: true })

/**
 * fsync() or fdatasync() of a descriptor of this process. The ones of the
 * glue do nothing for files of the host: without this, "fsync = on" would
 * mean nothing.
 * @returns false if the host reported an error
 */
function syncToDisk(mod: any, fd: number, dataOnly: boolean): boolean {
  const stream = mod?.FS.getStream(fd)
  if (!stream) return true
  try {
    if (typeof stream.nfd === 'number') {
      if (dataOnly) fs.fdatasyncSync(stream.nfd)
      else fs.fsyncSync(stream.nfd)
    } else if (stream.node?.mount?.type === mod.NODEFS) {
      // a directory: the glue keeps no descriptor of the host for it
      const hostFd = fs.openSync(mod.NODEFS.realPath(stream.node), 'r')
      try {
        fs.fsyncSync(hostFd)
      } finally {
        fs.closeSync(hostFd)
      }
    }
    return true
  } catch (e: any) {
    log(`fsync of descriptor ${fd} failed: ${e?.message ?? e}`)
    return false
  }
}

runProcess(wt.workerData as LaunchDescriptor, { post, sync: syncToDisk }).then(
  (status) => post({ type: 'exit', status }),
  (e) => {
    // a crash: the main thread records it when it sees the thread end
    log(`process crashed: ${e?.stack ?? e}`)
    post({ type: 'crash' })
  },
)
// The thread must not end by itself: what it posted last (the end of its log)
// could be lost. The main thread terminates it.
setInterval(() => {}, 1 << 30)
