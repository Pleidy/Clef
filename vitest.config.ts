import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['scripts/**/*.test.{ts,mjs}', 'packages/*/test/**/*.test.ts', 'packages/engine/src/**/*.test.ts', 'apps/desktop/tests/**/*.test.ts', 'apps/desktop/src/extensions/**/*.test.ts', 'apps/mobile/test/**/*.test.{ts,mjs}'],
    globalSetup: ['./scripts/test-setup.ts'],
    pool: 'threads',
    fileParallelism: false,
    maxWorkers: 1,
  },
})
