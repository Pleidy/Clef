import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import root from '../../package.json' with { type: 'json' }
import { productName } from './src/resources'

const usage=existsSync('src/extensions/usage')
export default defineConfig({
  main: { build: { externalizeDeps: false, minify: true,
    rolldownOptions: { input: { index: 'src/main/index.ts', ...(usage && { 'metrics-worker': 'src/extensions/usage/metrics-worker.ts' }) } }
  } },
  // Sandboxed preloads run as a single CommonJS script even in an ESM app.
  preload: {
    build: { minify: true, rolldownOptions: { input: {index:'src/preload/index.ts',...(usage && {gauge:'src/extensions/usage/gauge-preload.ts'})}, output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    build: {
      minify: true,
      manifest: true,
      // Electron Builder ships these production dependencies. Use their prebuilt
      // browser ESM directly when the terminal opens, without a second bundled copy.
      rolldownOptions: {
        input: { index:resolve('src/renderer/index.html'), ...(usage && { gauge:resolve('src/renderer/gauge.html') }) },
        external: ['@xterm/xterm', '@xterm/addon-webgl'],
        output: {
          paths: {
            '@xterm/xterm': '../../../node_modules/@xterm/xterm/lib/xterm.mjs',
            '@xterm/addon-webgl': '../../../node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs'
          }
        }
      }
    },
    define: {
      __PRODUCT_NAME__: JSON.stringify(productName),
      __PRODUCT_VERSION__: JSON.stringify(root.version)
    }
  }
})
