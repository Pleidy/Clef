// Measure the standalone renderer module, excluding the app's existing React runtime and the demo.
import { build } from 'vite'
import { gzipSync } from 'node:zlib'

const result = await build({
  logLevel: 'error',
  build: {
    write: false,
    cssCodeSplit: true,
    rolldownOptions: {
      input: 'src/index.ts',
      external: ['react', 'react/jsx-runtime'],
      preserveEntrySignatures: 'strict',
    },
  },
})
console.log('| Asset | Bytes | Gzip |\n| --- | ---: | ---: |')
for (const asset of result.output.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
  const source = asset.type === 'chunk' ? asset.code : asset.source
  console.log(`| ${asset.fileName} | ${Buffer.byteLength(source)} | ${gzipSync(source).byteLength} |`)
}
