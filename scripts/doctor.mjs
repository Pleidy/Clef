import { execFileSync, spawnSync } from 'node:child_process'
import manifest from '../package.json' with { type: 'json' }

function run(command, args, timeout) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', timeout }).trim()
  } catch {
    return null
  }
}

function check(name, ok, detail) {
  console.log(`[${ok ? '通过' : '失败'}] ${name}  ${detail}`)
  if (!ok) process.exitCode = 1
}

console.log('工具链')
const node = process.versions.node
const pnpm = run('pnpm', ['--version'])
const swift = run('swift', ['--version'])
check('node', node === manifest.engines.node, `${node}（要求 ${manifest.engines.node}）`)
check('pnpm', `pnpm@${pnpm}` === manifest.packageManager, `${pnpm ?? '不可用'}（要求 ${manifest.packageManager}）`)
check('swift', swift !== null, swift?.split('\n')[0] ?? '请安装 Xcode 命令行工具')
if (process.platform === 'darwin') {
  const identities = run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'])
  const count = identities?.match(/"Apple Development:/g)?.length ?? 0
  console.log(`[${count ? '通过' : '提示'}] Apple Development  ${identities === null ? '无法查询' : `${count} 个有效签名身份`}`)
}

console.log('\n版本一致性')
const result = spawnSync('pnpm', ['version:check'], { encoding: 'utf8' })
const error = result.error?.message ?? result.stderr.match(/^Error: .+/m)?.[0] ?? result.stderr.trim().split('\n')[0]
check('pnpm version:check', result.status === 0, result.status === 0 ? '版本一致' : error || '请单独运行该命令查看错误')

for (const [group, commands] of [['核心', ['codex', 'claude', 'agy', 'gemini']], ['可选', ['opencode', 'pi', 'dsh']]]) {
  console.log(`\n外部执行端 CLI（${group}）`)
  for (const command of commands) {
    const version = run(command, ['--version'], 5000)
    console.log(`[${version === null ? '提示' : '通过'}] ${command}  ${version?.split('\n')[0] ?? '未安装或版本查询失败'}`)
  }
}
