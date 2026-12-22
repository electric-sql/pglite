import { defineConfig } from 'vitest/config'

// In browsers, with Playwright: `pnpm test:web`
export default defineConfig({
  test: {
    name: 'pglite-multi-web',
    dir: './tests',
    watch: false,
    typecheck: { enabled: true },
    testTimeout: 30000,
    hookTimeout: 30000,
    include: ['**/*.test.web.ts'],
  },
})
