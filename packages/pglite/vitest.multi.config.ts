import { defineConfig } from 'vitest/config'

// Tests of multi-process PGlite (Node.js >= 24). They need the separate
// WASM build (`pnpm wasm:build:multi` at the root), so they are not part of
// `pnpm test`: run them with `pnpm test:multi`.
export default defineConfig({
  test: {
    name: 'pglite-multi',
    dir: './tests',
    watch: false,
    typecheck: { enabled: true },
    testTimeout: 30000,
    hookTimeout: 30000,
    include: ['**/*.test.multi.{js,ts}'],
  },
})
