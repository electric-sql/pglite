import { defineConfig } from 'vitest/config'

// On Node.js (>= 24). The tests in browsers are in vitest.web.config.ts.
export default defineConfig({
  test: {
    name: 'pglite-multi',
    dir: './tests',
    watch: false,
    typecheck: { enabled: true },
    testTimeout: 30000,
    hookTimeout: 30000,
    include: ['**/*.test.ts'],
  },
})
