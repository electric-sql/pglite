import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'tsup'
import { pglUtils } from '@electric-sql/pglite-utils'

const entryPoints = ['src/index.ts', 'src/pg_dump.ts']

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
    minify: minify,
    shims: true,
    format: ['esm', 'cjs'],
    onSuccess: async () => {
      // pg_dump is linked to import a shared memory, and runs in a plain one
      writeFileSync(
        resolve('dist/pg_dump.wasm'),
        pglUtils.setSharedMemoryImport(
          readFileSync(resolve('release/pg_dump.wasm')),
          false,
        ),
      )
    },
  },
])
