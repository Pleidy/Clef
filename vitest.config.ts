import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve:{alias:{'../../../packages/engine/src/phone':import.meta.dirname+'/packages/engine/src/extensions/phone'}},
  test: {
    include: ['scripts/**/*.test.{ts,mjs}', 'packages/*/test/**/*.test.ts', 'packages/engine/src/**/*.test.ts', 'apps/desktop/tests/**/*.test.ts', 'apps/desktop/src/extensions/**/*.test.ts', 'apps/mobile/test/**/*.test.{ts,mjs}'],
    pool: 'threads',
    fileParallelism: false,
    maxWorkers: 1,
  },
})
