import { defineConfig } from 'tsup'

// release/psql.wasm isn't copied: ../release/psql.wasm resolves from both src and dist
export default defineConfig({
  entry: ['src/index.ts'],
  sourcemap: true,
  dts: true,
  clean: true,
  minify: process.env.DEBUG !== 'true',
  format: ['esm'],
})
