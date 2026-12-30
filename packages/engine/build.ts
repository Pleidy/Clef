import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION } from '@clef/contracts'
import { cliName } from '@clef/product'
import { build } from 'esbuild'
import product from '../../package.json' with { type: 'json' }

const host = fileURLToPath(import.meta.resolve('@clef/host/cli'))
const worker = fileURLToPath(import.meta.resolve('@clef/store/worker'))
const mcp = fileURLToPath(import.meta.resolve('@clef/mcp/main'))
const cli = fileURLToPath(import.meta.resolve('@clef/cli/main'))
await build({
  entryPoints: { index: 'src/index.ts', 'clef-host': host, worker, cli, mcp, search: 'src/search/worker.ts', status: 'src/provider-admin/status.ts',
    ...existsSync('src/extensions/connector/index.ts') ? { 'connector-http': fileURLToPath(import.meta.resolve('@clef/mcp/http')) } : {},
  },
  define: { __ORCHESTRATION_SKILL__: JSON.stringify(await readFile('../mcp/SKILL.md', 'utf8')) },
  outdir: 'dist', bundle: true, platform: 'node', format: 'esm', target: 'node24',
  // jsonc-parser's UMD entry delegates relative requires to the caller.
  mainFields: ['module', 'main'],
  external: ['node-pty'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
})
await writeFile('dist/package.json', JSON.stringify({ type: 'module', version: product.version, series: product.series, buildNumber: product.buildNumber, protocolVersion: PROTOCOL_VERSION }) + '\n')
await writeFile('dist/' + cliName, `#!/bin/sh
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case "$link" in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
here=$(CDPATH= cd -- "$(dirname "$self")" && pwd)
exec "$here/../node-runtime/bin/node" "$here/cli.js" "$@"
`, { mode: 0o755 })
const pty = dirname(createRequire(host).resolve('node-pty/package.json'))
const dest = 'dist/node_modules/node-pty'
await mkdir(dest, { recursive: true })
for (const file of ['package.json', 'lib', 'LICENSE', `prebuilds/${process.platform}-${process.arch}`]) {
  await cp(join(pty, file), join(dest, file), { recursive: true })
}
