// A thread of the stress test in shared-memfs.test.ts: does random things to
// the files in a SharedVolume until it is told to stop, or is killed.
import { parentPort, workerData } from 'node:worker_threads'
import { SharedVolume, VolumeError } from '../dist/fs/shared-memfs/index.js'

const { buffer, client, seed, stop, steps } = workerData
const volume = new SharedVolume({ buffer, client })
const stopped = new Int32Array(stop)
const FILE = 0o100600
const DIR = 0o040700

let state = seed
const random = (n) => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0
  return Math.floor((state / 2 ** 32) * n)
}

/** Every 4 bytes of a file are its inode number: blocks mixed up would show */
const content = (file, length) => {
  const bytes = new Uint8Array(length)
  new Uint32Array(bytes.buffer).fill(file.ino)
  return bytes
}

const dirs = ['a', 'b', 'c'].map((name) => volume.lookup(volume.root, name))
const open = []
const expected = new Set(['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EISDIR', 'ENOTDIR'])

parentPort.postMessage('started')
for (let i = 0; i < steps && !Atomics.load(stopped, 0); i++) {
  const dir = dirs[random(3)]
  const name = `f${random(12)}`
  try {
    switch (random(9)) {
      case 0:
        volume.create(dir, name, random(8) ? FILE : DIR)
        break
      case 1:
        volume.remove(dir, name, random(8) === 0)
        break
      case 2:
        volume.rename(dir, name, dirs[random(3)], `f${random(12)}`)
        break
      case 3: {
        const file = volume.lookup(dir, name)
        if (!file || (file.mode & 0o170000) !== 0o100000) break
        if (open.some((f) => f.ino === file.ino)) break
        volume.open(file)
        open.push(file)
        break
      }
      case 4:
        if (open.length > 4) {
          const [file] = open.splice(random(open.length), 1)
          volume.close(file)
        }
        break
      case 5:
        volume.list(dir)
        break
      default: {
        // (a truncated file must not be written to at the same time: each
        // thread only does that to files it made, unseen by the others)
        const file = volume.create(dir, `own-${client}-${i}`, FILE)
        volume.open(file)
        volume.remove(dir, `own-${client}-${i}`, false)
        const size = random(60) * 4096
        volume.write(file, content(file, size), 0, size, random(30) * 4096)
        volume.truncate(file, random(80) * 4096)
        volume.write(file, content(file, 8192), 0, 8192, random(40) * 4096)
        const back = new Uint8Array(volume.size(file))
        volume.read(file, back, 0, back.length, 0)
        for (const word of new Uint32Array(back.buffer)) {
          if (word !== 0 && word !== file.ino) {
            throw new Error(`inode ${file.ino} has data of ${word}`)
          }
        }
        volume.close(file)
      }
    }
  } catch (e) {
    if (!(e instanceof VolumeError) || !expected.has(e.code)) throw e
  }
}
parentPort.postMessage('done')
