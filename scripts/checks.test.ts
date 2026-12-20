import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import manifest from '../package.json' with { type: 'json' }
import pin from '../packages/node-runtime/node-runtime-pin.json' with { type: 'json' }
import { checkArtifacts } from './check-artifacts.ts'
import { boundaryViolations } from './check-boundaries.ts'
import { checkProtocol } from './check-protocol.ts'
import { checkVersion, generateVersion } from './product-version.ts'

it('根清单和各平台归档使用相同的固定 Node 版本', () => {
  expect(manifest.engines.node).toBe(pin.version)
  for (const [name, hash] of Object.entries(pin.sha256)) {
    expect(name.startsWith(`node-v${pin.version}-`)).toBe(true)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  }
})

it('产品元数据从根清单生成，拒绝过期版本', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-version-'))
  const file = join(dir.path, 'version.json')
  generateVersion(file)
  expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(manifest.version)
  checkVersion(file)
  writeFileSync(file, '{"version":"0.0.0"}')
  expect(() => checkVersion(file)).toThrow('产品版本')
})

it('能在嵌套产物的二进制内容中发现中继标记', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-artifacts-'))
  const assets = join(dir.path, 'assets')
  mkdirSync(assets)
  writeFileSync(join(assets, 'bundle'), Buffer.from('\0wss://relay.example.com/clef-ci-relay-marker\0'))
  expect(() => checkArtifacts(dir.path)).toThrow('bundle')
})

it('按进程检查模块、动态导入、转导出和跨目录引用', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-boundaries-'))
  const files = {
    'apps/desktop/src/main': "import 'electron'; import 'node:sqlite'; import '@clef/store'",
    'apps/desktop/src/renderer': "import 'react/jsx-runtime'; import('fs/promises'); import '../main/index'",
    'packages/orchestrator/src': "import '@clef/store'; export * from 'electron'",
    'packages/host/src': "import 'node:child_process'; require('@clef/orchestrator/tasks')",
  }
  for (const [root, code] of Object.entries(files)) {
    mkdirSync(join(dir.path, root), { recursive: true })
    writeFileSync(join(dir.path, root, 'index.ts'), code)
  }
  expect(boundaryViolations(dir.path)).toEqual([
    expect.stringContaining('main 禁止导入 @clef/store'),
    expect.stringContaining('renderer 禁止导入 fs/promises'),
    expect.stringContaining('renderer 禁止导入 ../main/index'),
    expect.stringContaining('engine 禁止导入 electron'),
    expect.stringContaining('host 禁止导入 @clef/orchestrator/tasks'),
  ])
})

it('协议首次加入可建立基线，后续修改必须提高版本号', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-protocol-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir.path, encoding: 'utf8' }).trim()
  git('init', '-q')
  const empty = git('write-tree')
  const src = join(dir.path, 'packages/contracts/src')
  mkdirSync(src, { recursive: true })
  const version = join(src, 'version.ts')
  writeFileSync(version, 'export const PROTOCOL_VERSION = 1')
  git('add', '.')
  checkProtocol(dir.path, empty)

  const base = git('write-tree')
  writeFileSync(join(src, 'message.ts'), 'export type Message = string')
  git('add', '.')
  expect(() => checkProtocol(dir.path, base)).toThrow('提升 PROTOCOL_VERSION')
  writeFileSync(version, 'export const PROTOCOL_VERSION = 1 as const')
  expect(() => checkProtocol(dir.path, base)).toThrow('必须高于 1')
  writeFileSync(version, 'export const PROTOCOL_VERSION = 2 as const')
  checkProtocol(dir.path, base)
})
