import { cpSync, promises as fsPromises } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'tsup'

// When built with `-pthread`, Emscripten appends a pthread worker bootstrap to
// release/pg_dump.js that uses a top-level await:
//   if (isNode) isPthread = (await import('node:worker_threads')).workerData === 'em-pthread';
//   isPthread && Module();
// Top-level await cannot be bundled to CJS at all (nor to ESM with our es2020 target),
// so rewrite it to the equivalent promise based form.
// The same patch is applied to pglite.js and initdb.js in packages/pglite/tsup.config.ts.
const pthreadBootstrapRegex =
  /if\s*\(isNode\)\s*isPthread\s*=\s*\(await\s*\(?import\((["'])node:worker_threads\1\)\)?\)\.workerData\s*===?\s*(["'])em-pthread\2;?\s*isPthread\s*&&\s*Module\(\);?/

const patchEmscriptenOutputPlugin = {
  name: 'patch-emscripten-output',
  setup(build: any) {
    build.onLoad({ filter: /release[\\/]pg_dump\.js$/ }, async (args: any) => {
      const contents = await fsPromises.readFile(args.path, 'utf8')
      return {
        contents: contents.replace(
          pthreadBootstrapRegex,
          'if(isNode)import("node:worker_threads").then((m)=>{m.workerData==="em-pthread"&&Module()});else isPthread&&Module();',
        ),
        loader: 'js',
      }
    })
  },
}

const entryPoints = [
  'src/index.ts',
  'src/pg_dump.ts',
]

const minify = process.env.DEBUG === 'true' ? false : true

export default defineConfig([
  {
    entry: entryPoints,
    sourcemap: true,
    dts: {
      entry: entryPoints,
      resolve: true,
    },
    clean: true,
    esbuildPlugins: [patchEmscriptenOutputPlugin],
    minify: minify,
    shims: true,
    format: ['esm', 'cjs'],
    onSuccess: async () => {
      cpSync(resolve('release/pg_dump.wasm'), resolve('dist/pg_dump.wasm'))
    }
  },
])
