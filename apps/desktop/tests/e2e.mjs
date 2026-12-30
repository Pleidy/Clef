// Run against the production build with a temporary HOME and the real Wire v8 service.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, watch, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { LocalEngine } from '@clef/client-runtime/local'
import { desktopSocketPath, taskLabel } from '@clef/wire'
import { supervise } from '@clef/updater'

using home = mkdtempDisposableSync('/tmp/clef-ui-')
const root = home.path
const data = join(root, 'Library/Application Support/Clef')
const project = join(root, 'codex-replay')
const pids = join(root, 'pids')
const binary = join(root, 'codex')
mkdirSync(data, { recursive: true })
mkdirSync(project)
Object.assign(process.env, {
  HOME: root, TMPDIR: root, CLEF_DATA_DIR: data, PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
  GIT_CONFIG_GLOBAL: '/dev/null'
})
const git = (...args) => execFileSync('git', args, { cwd: project })
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Clef UI Test')
git('config', 'user.email', 'test@localhost')
git('commit', '--allow-empty', '-qm', 'fixture')
writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboarded: true, providerPaths: { codex: binary } }))
writeFileSync(binary, `#!/bin/sh
exec "${process.execPath}" "${resolve('tests/codex-replay.cjs')}" "${root}"
`, { mode: 0o700 })

const service = await supervise(data, resolve('node_modules/@clef/engine/dist/index.js'))
const engine = new LocalEngine(desktopSocketPath(data), 'desktop')
const shots = process.argv.includes('--screenshots')
const watcher = watch(root)
const empty = new Promise(resolve => watcher.on('change', (_, name) => {
  if (name === 'empty') resolve(true)
}))
const ui = spawn(electron, ['tests/window.mjs', ...(shots ? ['--screenshots'] : [])], {
  cwd: process.cwd(), stdio: 'inherit',
  env: { ...process.env, HOME: root, CLEF_DATA_DIR: data }
})
appendFileSync(pids, ui.pid + ' ')
const exit = once(ui, 'exit')
try {
  assert.equal(await Promise.race([empty, exit]), true)
  let parentAttemptId, masterId
  const scenarios = [
    ['stream', '检查流式回复'], ['approval', '生成审批记录'], ['reply', '核对普通回复'],
    ['interrupt', '检查中断状态'], ['error', '检查启动失败']
  ]
  for (const [i, [prompt, label]] of scenarios.entries()) {
    if (i === 3) parentAttemptId = undefined
    const { result } = await engine.request({ type: 'command', operationId: 'start-' + i,
      body: { kind: 'dispatch', runId: i < 3 ? 'Codex 会话回放' : '异常处理检查', taskId: 'task-' + i, parentAttemptId, label: parentAttemptId ? taskLabel({ title: label, master_session_id: masterId }) : label,
        execution: { routeId: 'codex', model: 'gpt-5', permissionMode: i >= 2 ? 'read-only' : 'ask' },
        isolation: i === 1 ? 'worktree' : 'shared', projectId: project, prompt } })
    assert.equal(result.status, 'accepted', result.reason)
    if (!parentAttemptId) masterId = result.sessionId
    parentAttemptId ??= result.attemptId
  }
  const [code] = await exit
  assert.equal(code, 0)
} finally {
  watcher.close()
  if (ui.exitCode === null && ui.signalCode === null) await exit
  await service.close()
  // A direct CLI probe records the test runner as its grandparent.
  const ids = [...new Set(readFileSync(pids, 'utf8').trim().split(/\s+/).map(Number))].filter(pid => pid !== process.pid)
  function alive(pid) {
    try { process.kill(pid, 0); return true } catch (e) { if (e.code !== 'ESRCH') throw e; return false }
  }
  for (let i = 0; i < 20 && ids.some(alive); i++) await delay(50)
  assert.deepEqual(ids.filter(alive), [])
  console.log('Isolated desktop, host and provider PIDs checked', ids, 'residualProcesses=0')
}
