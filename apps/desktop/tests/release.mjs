// Run from apps/desktop against the signed .app. Only the fixture tree receives writes.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { LocalEngine } from '@clef/client-runtime/local'
import { ProcessRegistry } from '@clef/host/ownership'
import { dataDirectory, dataVariable, productVersion } from '@clef/product'
import { localSocketPath } from '@clef/wire'
import { chart } from '../../../packages/desktop-ui/preview/fixtures.ts'
import recording from '../../../packages/providers/test/fixtures/native-protocol/codex-0.173.0-ocgo.json' with { type: 'json' }
import { legacyServices } from '../../../scripts/switch-from-legacy.mjs'

const app = join(process.env.CLEF_RELEASE_DIR ?? '/private/tmp/clef-release', 'Clef.app/Contents')
const history = process.argv.includes('--history')
const bench = history || process.argv.includes('--chat-bench')
const res = app + '/Resources'
const node = res + '/node-runtime/bin/node'
const bin = res + '/clefd/'
using temp = mkdtempDisposableSync('/tmp/c2-')
const home = temp.path
const data = dataDirectory(home)
const docs = resolve(process.env.CLEF_TEST_SHOTS ?? '../../docs/design/release')
const cwd = join(home, 'Atlas')
const env = { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin:/usr/sbin', GIT_CONFIG_GLOBAL: '/dev/null', [dataVariable]: data }
const driver = join(home, 'codex')
const registry = new ProcessRegistry('release')
const start = (cmd, args) => {
  const child = spawn(cmd, args, { env, cwd, detached: true, stdio: 'pipe' })
  registry.registerGroup(child.pid)
  return child
}
const ps = columns => execFileSync('/bin/ps', ['-axww', '-o', columns], { encoding: 'utf8', maxBuffer: 8e6 })
const timestamp = v => v.split(':').reduce((sum, x) => sum * 60 + Number(x), 0)
function inspect(groups) {
  const records = ps('pid=,ppid=,rss=,time=,comm=').trim().split('\n').map(line => {
    const [pid, parent, rss, time, ...cmd] = line.trim().split(/\s+/)
    return { pid: Number(pid), parent: Number(parent), rss: Number(rss) / 1024, time: timestamp(time), cmd: cmd.join(' ') }
  })
  const result = {}
  for (const [name, roots] of Object.entries(groups)) {
    const pids = new Set(roots)
    if (name.startsWith('new')) {
      for (let i = 0; i < 4; i++) for (const r of records) if (pids.has(r.parent)) pids.add(r.pid)
    }
    const members = records.filter(r => pids.has(r.pid))
    result[name] = { pids: members.map(r => r.pid), rss: members.reduce((n, r) => n + r.rss, 0), time: members.reduce((n, r) => n + r.time, 0) }
  }
  return result
}
async function metrics(service, ui, debug) {
  const legacy = [...legacyServices(ps('uid=,pid=,lstart=,command='))]
  const oldApp = ps('pid=,comm=').split('\n').flatMap(line => {
    const pid = /^\s*(\d+)\s+\/Applications\/Clef\.app\/Contents\/MacOS\/Clef$/.exec(line)?.[1]
    return pid ? [Number(pid)] : []
  })
  const groups = { oldApp, oldMonitor: legacy.filter(([, id]) => id.endsWith('/monitor/server.mjs')).map(([pid]) => pid),
    oldMcp: legacy.filter(([, id]) => id.endsWith('/mcp/server.mjs')).map(([pid]) => pid),
    newApp: [ui.pid], newEngine: [service.pid] }
  const samples = [inspect(groups)]
  const then = performance.now()
  for (let i = 0; i < 10; i++) { await wait(1000); samples.push(inspect(groups)) }
  const seconds = (performance.now() - then) / 1000
  for (const [name, { pids, time }] of Object.entries(samples.at(-1))) {
    const ports = pids.length ? spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' }) : undefined
    if (ports) assert.ok([0, 1].includes(ports.status))
    const local = new Set([...(ports?.stdout ?? '').matchAll(/^n.*:(\d+)$/gm)].map(m => m[1]))
    if (name === 'newApp') local.delete(debug)
    console.log(name, JSON.stringify({ pids, rssMiB: samples.reduce((n, sample) => n + sample[name].rss, 0) / samples.length,
      cpu: (time - samples[0][name].time) * 100 / seconds, tcp: local.size, stable: samples.every(s => s[name].pids.join() === pids.join()) }))
  }
}

for (const directory of [cwd, data, docs]) mkdirSync(directory, { recursive: true })
const git = (...args) => execFileSync('/usr/bin/git', args, { env, cwd, stdio: 'pipe' })
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Test')
git('config', 'user.email', 'test@localhost')
// Replay the recorded intervals through the provider. The engine owns both timestamps.
const samples = {}
for (const [prompt, scenario] of [['核对项目图表', 'first'], ['复核图表标注', 'approval-allow'], ['整理图表变更说明', 'injection']]) {
  const frames = recording.frames.filter(f => f.scenario === scenario).map(f => f.frame)
  const { durationMs } = frames.find(f => f.method === 'turn/completed').params.turn
  const { tokenUsage } = frames.findLast(f => f.method === 'thread/tokenUsage/updated').params
  samples[prompt] = { durationMs, tokenUsage }
}
const titles = Array.from({ length: 30 }, (_, i) => '回放 ' + String(i + 1).padStart(2, '0'))
if (history) for (const title of titles) samples[title] = { ...samples['核对项目图表'], durationMs: 0, commands: 1 }
else if (bench) for (const title of titles) samples[title] = { ...samples['核对项目图表'], durationMs: 0, commands: 152 }
const replay = join(home, 'replay.json')
writeFileSync(replay, JSON.stringify(samples))
writeFileSync(driver, '#!/bin/sh\nexec "' + node + '" "' + resolve('tests/content-replay.cjs') + '" "' + home + '" "' + replay + '"\n', { mode: 0o700 })
writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboarded: true, providerPaths: { codex: driver }, project: cwd }))
let service, ui, browser, mcp
const cold = Date.now()
try {
  service = start(node, [bin + 'index.js'])
  const ready = once(service.stdout, 'data', { signal: AbortSignal.timeout(15000) })
  ui = start(app + '/MacOS/Clef', ['--user-data-dir=' + data, '--use-mock-keychain', '--remote-debugging-port=0'])
  const ws = Promise.withResolvers()
  const deadline = setTimeout(() => ws.reject(Error('Window startup timeout')), 20000)
  ui.stderr.on('data', buf => {
    const url = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf.toString())?.[1]
    if (url) { clearTimeout(deadline); ws.resolve(url) }
  })
  assert.equal(JSON.parse(String((await ready)[0])).path, localSocketPath(data))
  const engineMs = Date.now() - cold
  const url = await ws.promise
  browser = await chromium.connectOverCDP(url)
  const context = browser.contexts()[0]
  const page = context.pages().find(p => p.url().startsWith('file:')) ?? context.pages()[0] ?? await context.waitForEvent('page')
  page.setDefaultTimeout(12000)
  await page.getByText('本机引擎已连接').waitFor()
  await page.locator('.chat-start textarea').waitFor()
  await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0)
  const paint = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime)
  console.log('cold', { engineMs, firstPaintMs: Math.round(paint - cold), connectedMs: Date.now() - cold })
  assert.match(await page.title(), /Clef/)
  const cli = execFileSync(bin + 'clef', ['list-sessions', '--json'], { env, cwd, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(cli).sessions, [])
  console.log('clef list-sessions OK')
  mcp = start(node, [bin + 'mcp.js'])
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]()
  async function send(method, params, id) {
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n')
    if (id) return JSON.parse((await lines.next()).value).result
  }
  const info = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'release', version: '1' } }, 1)
  assert.deepEqual(info.serverInfo, { name: 'clef', version: productVersion })
  await send('notifications/initialized', {})
  const { tools } = await send('tools/list', {}, 2)
  assert.equal(tools.length, 16)
  const runtime = JSON.parse(execFileSync(node, [bin + 'index.js', '--verify-runtime'], { env, cwd, timeout: 8000 }))
  assert.equal(runtime.version, productVersion)
  console.log('Runtime', runtime)
  console.log('MCP', info.serverInfo, tools.length, Buffer.byteLength(JSON.stringify(tools)))
  mcp.stdin.end()
  await once(mcp, 'exit')
  if (!bench) {
    await wait(4000)
    await metrics(service, ui, new URL(url).port)
  }
  for (const [i, name] of ['趋势.png', '分布.png'].entries()) {
    const png = await page.evaluate(async src => {
      const pic = new Image()
      pic.src = src
      await pic.decode()
      const canvas = document.createElement('canvas')
      canvas.width = 400; canvas.height = 220
      canvas.getContext('2d').drawImage(pic, 0, 0, 400, 220)
      return canvas.toDataURL().split(',')[1]
    }, chart(i ? '#e7a45e' : '#56c9cf', i))
    writeFileSync(join(cwd, name), Buffer.from(png, 'base64'))
  }
  writeFileSync(join(cwd, 'chart.ts'), 'export const series = []\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  const local = new LocalEngine(localSocketPath(data), 'mcp')
  if (bench) {
    if (history) await measureHistory(page, local, cwd)
    else await measureChat(page, local, cwd)
  } else {
  const completed = []
  let chartTurn
  for (const [i, prompt] of [...Object.keys(samples), '汇总检查结果'].entries()) {
    const { result } = await local.request({ type: 'command', operationId: 'demo-' + i,
      body: { kind: 'dispatch', runId: i < 2 ? 'Atlas · 数据可视化' : '发布准备', taskId: 'task-' + i, label: prompt,
        execution: { routeId: 'codex', model: recording.model, permissionMode: i ? 'read-only' : 'ask' },
        isolation: 'shared', projectId: cwd, prompt } })
    assert.equal(result.status, 'accepted', result.reason)
    const row = page.locator('.session-row', { hasText: prompt })
    const sample = samples[prompt]
    if (!sample) break
    await row.locator('.completed').waitFor({ timeout: sample.durationMs + 12000 })
    const { usage } = await page.evaluate(id => window.clef.taskInfo(id), result.sessionId)
    const { durationMs } = usage.turns[0]
    if (i === 0) chartTurn = result.turnId
    assert.ok(durationMs >= 1000)
    const time = '00:' + String(Math.floor(durationMs / 1000)).padStart(2, '0')
    assert.equal(await row.locator('time').innerText(), time)
    completed.push(time)
    console.log(prompt, { durationMs, time })
  }
  const capture = async name => {
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await wait(400)
    await page.getByText('本机引擎已连接', { exact: true }).first().waitFor()
    await page.screenshot({ path: join(docs, name + '.png') })
  }
  const running = page.locator('.session-row:has(.running) time')
  await running.filter({ hasText: '00:01' }).waitFor()
  await running.filter({ hasText: '00:02' }).waitFor()
  const sort = page.getByLabel('排序', { exact: true })
  assert.equal(await sort.inputValue(), 'latest')
  assert.deepEqual(await page.locator('.session-row:has(.completed) time').allTextContents(), completed.toReversed())
  await sort.selectOption('oldest')
  assert.deepEqual(await page.locator('.session-row:has(.completed) time').allTextContents(), completed)
  await sort.selectOption('latest')
  const details = await page.locator('.session-row').evaluateAll(nodes => nodes.map(n => n.title))
  assert.equal(details.length, 4)
  for (const detail of details) assert.ok(detail.includes(cwd), detail)
  assert.equal(await page.locator('.session-row:has(.running)').count(), 1)
  assert.deepEqual(await page.locator('.side-row small').allTextContents(), ['4', '1', '0', '0', '3', '0', '0', '0', '2', '2'])
  console.log('Overview times', completed, await running.innerText())
  await capture('overview')
  await page.locator('.session-row', { hasText: '核对项目图表' }).click()
  await page.locator('.du-gallery button').first().waitFor()
  if (!await page.locator('.right-panel').count()) await page.getByRole('button', { name: '切换右栏' }).click()
  await page.locator('.right-panel .cf-tabs button', { hasText: '变更' }).click()
  await page.locator('.inspector').getByText('已提交', { exact: true }).waitFor()
  assert.equal(await page.locator('.inspector time').innerText(), completed[0])
  assert.equal(await page.locator('.inspector dt:has-text("模型") + dd').innerText(), recording.model)
  await page.locator('.inspector').getByText(cwd, { exact: true }).first().waitFor()
  const checkpoint = git('rev-parse', 'refs/clef/checkpoints/' + chartTurn).toString().trim()
  assert.equal(await page.locator('.inspector code').getAttribute('title'), checkpoint)
  const tokens = samples['核对项目图表'].tokenUsage.last.totalTokens.toLocaleString('zh-CN')
  await page.locator('.du-usage summary').click()
  await page.locator('.du-usage').getByText(tokens + ' tokens').waitFor()
  await capture('session')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '外观与项目' }).click()
  assert.equal(await page.locator('.settings .entry code').innerText(), cwd)
  assert.equal(await page.locator('.settings .entry input').inputValue(), 'Atlas')
  assert.deepEqual(await page.locator('.settings select').evaluateAll(nodes => nodes.map(n => n.value)), ['light dark', 'zh-CN'])
  await capture('settings')
  await page.getByRole('button', { name:'关闭设置' }).click()
  console.log('3 screens OK')
  }
} finally {
  await browser?.close()
  for (const child of [mcp, ui, service]) {
    if (!child || child.exitCode !== null || child.signalCode) continue
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
  for (let i = 0; i < 40 && registry.sample().residualProcesses; i++) await wait(250)
  const report = registry.sample()
  console.log(report)
  assert.deepEqual([report.residualProcesses, report.unknown], [0, []])
}

async function measureChat(page, local, projectId) {
  await page.screenshot({ path: join(docs, 'release-chat.png') })
  for (const prompt of titles) {
    const { result } = await local.request({ type: 'command', operationId: prompt,
      body: { kind: 'dispatch', runId: 'bench', taskId: 'task-' + prompt.slice(-2), label: prompt,
        execution: { routeId: 'codex', model: recording.model, permissionMode: 'read-only' }, isolation: 'shared', projectId, prompt } })
    assert.equal(result.status, 'accepted', result.reason)
    const deadline = Date.now() + 25000
    for (;;) {
      const info = await page.evaluate(id => window.clef.taskInfo(id), result.sessionId)
      const t = info?.info?.turns?.at(-1)
      if (t?.status === 'ended' || t?.status === 'completed' || t?.endedAt) break
      assert.ok(Date.now() < deadline, JSON.stringify(t)?.slice(0,280))
      await wait(100)
    }
  }
  await page.locator('.list-search[aria-expanded=false]').click()
  for (const phase of ['first', 'reopen']) {
    const times = []
    for (const title of titles) {
      await page.locator('.tree-scroll input[type=search]').fill(title)
      await page.locator('.rail-chat button:first-child').filter({ hasText: title }).first().waitFor()
      const sample = await page.evaluate(async name => {
        const button = [...document.querySelectorAll('.rail-chat button:first-child')].find(el => el.innerText.includes(name))
        const at = performance.now()
        button.click()
        const measured = {}
        for (;;) {
          await new Promise(requestAnimationFrame)
          const ms = Math.ceil(performance.now() - at)
          if (document.querySelector('.rail-chat[aria-current=true]')?.innerText.includes(name)) measured.selected ??= ms
          if (document.querySelector('.crumbs')?.innerText.includes(name)) {
            measured.header ??= ms
            if (document.querySelector('.timeline')?.innerText.includes('回放完成 ' + name)) measured.body ??= ms
            if (document.querySelector('.du-entry textarea:enabled')) measured.input ??= ms
          }
          if (Object.keys(measured).length === 4) return measured
          if (ms > 8000) throw Error(JSON.stringify(measured) + document.body.innerText.slice(-450))
        }
      }, title)
      times.push(sample)
    }
    const p95 = Object.fromEntries(Object.keys(times[0]).map(k => [k,times.map(t => t[k]).sort((a,b) => a-b)[Math.ceil(times.length*.95)-1]]))
    console.log(phase, JSON.stringify({ n:times.length, p95 }))
    writeFileSync(join(docs, phase + '.json'), JSON.stringify({ times, p95 }))
    await page.screenshot({ path: join(docs, 'release-' + phase + '.png') })
  }
}

async function measureHistory(page, local, projectId) {
  let sessionId, attemptId
  for (const [i, prompt] of titles.slice(0, 14).entries()) {
    const body = i === 0 ? { kind: 'dispatch', runId: 'history', taskId: 'history', label: '历史分页',
      execution: { routeId: 'codex', model: recording.model, permissionMode: 'read-only' }, isolation: 'shared', projectId, prompt }
      : { kind: 'resume', sessionId, attemptId, prompt }
    const { result } = await local.request({ type: 'command', operationId: 'history-' + i, body })
    assert.equal(result.status, 'accepted', result.reason)
    sessionId ??= result.sessionId
    attemptId ??= result.attemptId
    const deadline = Date.now() + 20000
    for (;;) {
      const info = await page.evaluate(id => window.clef.taskInfo(id), sessionId)
      const turn = info.info.turns.find(t => t.input === prompt)
      if (turn && (turn.status === 'ended' || turn.status === 'completed' || turn.endedAt)) break
      assert.ok(Date.now() < deadline, JSON.stringify(turn)?.slice(0, 280) ?? 'missing turn ' + i)
      await wait(100)
    }
  }
  if (!await page.locator('.tree-scroll input[type=search]').count()) await page.locator('.list-search').click()
  await page.locator('.tree-scroll input[type=search]').fill('历史分页')
  await page.locator('.rail-chat button:first-child').filter({ hasText: '历史分页' }).first().click()
  const timeline = page.locator('.timeline')
  await timeline.getByText('回放完成 回放 14', { exact: true }).first().waitFor()
  await timeline.evaluate(el => { el.scrollTop = 0 })
  const earlier = timeline.getByRole('button', { name: '加载更早的对话' })
  await earlier.waitFor()
  await timeline.getByText('回放 03', { exact: true }).first().waitFor()
  assert.equal(await timeline.getByText('回放 01', { exact: true }).count(), 0)
  await earlier.click()
  await timeline.getByText('回放完成 回放 01', { exact: true }).first().waitFor()
  assert.equal(await earlier.count(), 0)
  await page.screenshot({ path: join(docs, 'release-history.png') })
  await timeline.evaluate(el => { el.scrollTop = el.scrollHeight })
  await timeline.getByText('回放完成 回放 14', { exact: true }).first().waitFor()
  console.log('14 turns: opened 03–14, loaded 01–02 on request, returned to turn 14')
}
