import { execFileSync } from 'node:child_process'
import { globSync, mkdtempDisposableSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkVersion, generateVersion } from './product-version.ts'

const marker = 'clef-ci-relay-marker'

export function checkArtifacts(directory: string) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    if (readFileSync(file).includes(marker)) throw new Error(`构建产物包含中继标记 ${file}`)
  }
}

if (import.meta.main) {
  process.env.CLEF_RELAY_URL = `wss://relay.example.com/${marker}`
  using staging = mkdtempDisposableSync(join(tmpdir(), 'clef-build-'))
  const version = join(staging.path, 'version.json')
  generateVersion(version)
  execFileSync('pnpm', ['-r', '--workspace-concurrency=1', '--if-present', 'run', 'build'], {
    stdio: 'inherit',
  })
  checkVersion(version)
  checkArtifacts(staging.path)
  for (const dir of globSync(['dist', 'apps/*/dist', 'apps/*/out', 'packages/*/dist'])) {
    checkArtifacts(dir)
  }
  console.log('产品版本及产物中继标记检查通过')
}
