import { defineConfig } from 'tsup'

const minify = process.env.DEBUG === 'true' ? false : true

const common = {
  sourcemap: true,
  minify,
  shims: true, // Convert import.meta.url to a shim for CJS
  // tsup's ESM shim imports `node:path` and `node:url`. If tsup strips the
  // prefix, esbuild keeps those imports in the output even though they are
  // unused, and the bundle no longer loads in browsers.
  removeNodeProtocol: false,
  format: ['esm', 'cjs'] as ('esm' | 'cjs')[],
}

// index.ts is what the application loads; @electric-sql/pglite stays an import
// there. worker.ts and worker-web.ts are what each Postgres process loads, in
// its worker: they must not import a package by its name, as a worker of a
// page cannot find it (import maps do not apply there).
export default defineConfig({
  ...common,
  entry: ['src/index.ts', 'src/node.ts', 'src/worker.ts', 'src/worker-web.ts'],
  dts: { entry: ['src/index.ts'], resolve: true },
  clean: true,
})
