import type { PostgresMod } from './postgresMod.js'
import { pglUtils } from '@electric-sql/pglite-utils'
import { extractTarball } from './fs/tarUtils.js'

export async function loadExtensionBundle(
  bundlePath: URL,
): Promise<Blob | null> {
  // Async load the extension bundle tar file
  // could be from a URL or a file
  if (pglUtils.IN_NODE) {
    const fs = await import('fs')
    const zlib = await import('zlib')
    const { Writable } = await import('stream')
    const { pipeline } = await import('stream/promises')

    if (!fs.existsSync(bundlePath)) {
      throw new Error(`Extension bundle not found: ${bundlePath}`)
    }

    const gunzip = zlib.createGunzip()
    const chunks: Uint8Array[] = []

    await pipeline(
      fs.createReadStream(bundlePath),
      gunzip,
      new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(chunk)
          callback()
        },
      }),
    )
    return new Blob(chunks)
  } else {
    const response = await fetch(bundlePath.toString())
    if (!response.ok || !response.body) {
      return null
    } else if (response.headers.get('Content-Encoding') === 'gzip') {
      // Although the bundle is manually compressed, some servers will recognize
      // that and add a content-encoding header. Fetch will then automatically
      // decompress the response.
      return response.blob()
    } else {
      const decompressionStream = new DecompressionStream('gzip')
      const decompressedStream = new Response(
        response.body.pipeThrough(decompressionStream),
      )
      return decompressedStream.blob()
    }
  }
}

export async function loadExtensions(
  mod: PostgresMod,
  log: (...args: any[]) => void,
): Promise<void> {
  for (const ext in mod.pg_extensions) {
    let blob
    try {
      blob = await mod.pg_extensions[ext]
    } catch (err) {
      console.error('Failed to fetch extension:', ext, err)
      continue
    }
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      await loadExtension(mod, ext, bytes, log)
    } else {
      console.error('Could not get binary data for extension:', ext)
    }
  }
}

let stagingDirCounter = 0

function loadExtension(
  mod: PostgresMod,
  _ext: string,
  bytes: Uint8Array,
  log: (...args: any[]) => void,
): Promise<void> {
  let soPreload = new Promise<void>((resolve) => resolve())
  // The bundle is unpacked into a staging directory first: shared libraries
  // are not just copied into place, they go through Emscripten's wasm preload
  // plugin, which wants their content.
  const stagingDir = `/tmp/pglite-ext-${stagingDirCounter++}`
  try {
    extractTarball(mod, bytes, stagingDir)
    const install = (relativeDir: string) => {
      // sort is a hack to make PostGIS work. we need to preload postgis-3.so BEFORE postgis_topology-3.so
      const entries = mod.FS.readdir(`${stagingDir}/${relativeDir}`)
        .filter((entry) => entry !== '.' && entry !== '..')
        .sort()
      for (const entry of entries) {
        if (relativeDir === '' && entry.startsWith('.')) {
          continue
        }
        const name = relativeDir + entry
        const stagedPath = `${stagingDir}/${name}`
        const filePath = `${mod.WASM_PREFIX}/${name}`
        if (mod.FS.isDir(mod.FS.lstat(stagedPath).mode)) {
          mod.FS.mkdirTree(filePath)
          install(`${name}/`)
          continue
        }
        const data = mod.FS.readFile(stagedPath, { encoding: 'binary' })
        mod.FS.unlink(stagedPath)
        if (entry.endsWith('.so')) {
          log(`pgfs:ext preloading ${filePath}`)
          const dirPath = dirname(filePath)
          // Wrap createPreloadedFile in a Promise so loadExtensions can await the
          // async WASM compilation done by Emscripten's wasm preload plugin.
          // The plugin calls extOk only after preloadedWasm[path] is set, so
          // awaiting this ensures dlopen finds the pre-compiled module.
          soPreload = soPreload.then(
            () =>
              new Promise<void>((resolve, _reject) => {
                const extOk = (...args: any[]) => {
                  log('pgfs:ext OK', filePath, args)
                  resolve()
                }
                const extFail = (...args: any[]) => {
                  log('pgfs:ext FAIL', filePath, args)
                  // hope for the best: it's not the end even if we were unable to preload a file
                  // emscripten will try again if/when needed and do a wasm.compile on the main thread
                  // but we still need to copy it to our filesystem
                  copyToFS(mod.FS, filePath, data)
                  resolve()
                  // _reject(new Error(`Failed to preload ${filePath}`))
                }
                // Keep the .so suffix so Emscripten's wasm preload plugin canHandle() matches,
                // triggering async WebAssembly.instantiate. The compiled module is stored in
                // preloadedWasm under the path with .so.
                mod.FS.createPreloadedFile(
                  dirPath,
                  entry, // e.g. 'postgis-3.so'
                  data as any, // There is a type error in Emscripten's FS.createPreloadedFile, this excepts a Uint8Array, but the type is defined as any
                  true,
                  true,
                  extOk,
                  extFail,
                  false,
                )
              }),
          )
        } else {
          copyToFS(mod.FS, filePath, data)
        }
      }
    }
    install('')
  } finally {
    pglUtils.rmdirRecursive(mod.FS, stagingDir)
  }
  return soPreload
}

export function copyToFS(
  fs: pglUtils.FS,
  filePath: string,
  data: Uint8Array,
  mode?: number,
) {
  try {
    const dirPath = filePath.substring(0, filePath.lastIndexOf('/'))
    fs.mkdirTree(dirPath)
    fs.writeFile(filePath, data)
    if (mode) {
      fs.chmod(filePath, mode)
    }
  } catch (e) {
    console.error(`Error writing file ${filePath}`, e)
    throw e
  }
}

function dirname(path: string) {
  const last = path.lastIndexOf('/')
  if (last > 0) {
    return path.slice(0, last)
  } else {
    return path
  }
}
