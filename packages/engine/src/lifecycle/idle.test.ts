import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actor } from '../decisions/wire.ts'
import { beginTurn, shadowPaths, withShadow } from '@clef/workspace'
import { localHost } from '@clef/wire'
import { Driver, type Command } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { expect, it, vi } from 'vitest'
import { frames } from '../files/tools.ts'
import { openLedger } from '../ledger.ts'

async function fixture(root: string, gitCheckpointCleanup?: boolean) {
  const file = (name: string) => join(root, name)
  const configure = (idleSleep?: boolean) => writeFileSync(file('settings.json'), JSON.stringify({
    idleSleep, settingsVersion: 2, workspaceConflictPolicy: 'queue', providerPaths: { codex: file('codex'), agy: file('agy') },
  }))
  configure()
  const script = `#!${process.execPath}
const fs = require('node:fs')
const root = ${JSON.stringify(root)}
const send = value => console.log(JSON.stringify(value))
const log = value => fs.appendFileSync(root + '/writes', value + '\\n')
fs.appendFileSync(root + '/temps', process.env.TMPDIR + '\\n')
fs.appendFileSync(root + '/pids', process.pid + ' ' + process.ppid + ' ')
const mode = fs.readFileSync(root + '/mode', 'utf8')
const recording = mode === 'gateway' && JSON.parse(fs.readFileSync(root + '/recording'))
if (process.argv[2] === 'exec') {
  log('exec ' + fs.readFileSync(0, 'utf8'))
  send({ type: 'thread.started', thread_id: 'exec-thread' })
  send({ type: 'item.completed', item: { type: 'agent_message', id: 'm', text: 'done' } })
  send({ type: 'turn.completed' })
} else require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, params } = JSON.parse(line)
  if (method === 'initialize') {
    if (mode === 'silent-init') {
      console.error('waiting for initialize')
      return log('init')
    }
    log('init')
    if (recording) return send(recording.init)
    if (mode === 'auth') return send({ id, error: { code: -32000, message: 'Authentication required' } })
    if (mode === 'incompatible') return send({ id, error: { message: 'unavailable' } })
    send({ id, result: {} })
  }
  if (method === 'session/new') return send(recording.open)
  if (method === 'session/prompt') {
    recording.stderr.forEach(line => console.error(line))
    for (const frame of recording.frames) send(frame.result ? { ...frame, id } : frame)
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    log(method + ' ' + (params.threadId ?? 'new'))
    send({ id, result: { thread: { id: params.threadId ?? 'original' } } })
  }
  if (method === 'turn/start') {
    const prompt = params.input[0].text
    log('native ' + prompt)
    if (mode === 'lost') return process.exit(0)
    send({ method: 'turn/started', params: { turn: { id: 'native' } } })
    if (prompt === 'checkpoint-only') {
      fs.writeFileSync(root + '/workspace/changed.txt', 'changed')
      send({ method: 'item/completed', params: { item: { id: 'c', type: 'commandExecution', command: 'pnpm test', exitCode: 0, status: 'completed' } } })
    }
    if (prompt === 'hold') {
      const timer = setInterval(() => {
        if (fs.existsSync(root + '/quota')) {
          clearInterval(timer)
          send({ method:'account/rateLimits/updated',params:{rateLimits:{primary:{
            usedPercent:100,windowDurationMins:300,resetsAt:Number(fs.readFileSync(root + '/quota','utf8'))
          }}} })
          send({ method:'turn/completed', params:{turn:{id:'native',status:'failed',error:{message:'Quota',codexErrorInfo:'usageLimitExceeded'}}} })
          return
        }
        if (fs.existsSync(root + '/exit')) {
          fs.writeSync(2, 'worker failed')
          process.exit(17)
        }
      }, 10)
      return
    }
    if (prompt === 'wait') return send({ method: 'item/commandExecution/requestApproval', id: 0, params: { command: 'pwd' } })
  }
  if (id === 0) send({ method: 'serverRequest/resolved', params: { requestId: id } })
  if (method === 'turn/start' || id === 0) {
    send({ method: 'turn/completed', params: { turn: { id: 'native', status: 'completed' } } })
  }
})`
  for (const cli of ['codex', 'agy']) writeFileSync(file(cli), script, { mode: 0o700 })
  const timers = new Set<() => void>()
  const deadlines = new Map<() => void, number>()
  let now = Date.now()
  const clock = {
    now: () => now,
    schedule(ms: number, action: () => void) {
      if (ms === 3000 || ms === 60_000 || ms === 300_000) {
        deadlines.set(action, now + ms)
        return () => { deadlines.delete(action) }
      }
      if (ms === 30 * 60_000) {
        timers.add(action)
        return () => { timers.delete(action) }
      }
      const timer = setTimeout(action, ms)
      return () => clearTimeout(timer)
    },
  }
  const ledger = await openLedger(root, undefined, { clock, gitCheckpointCleanup })
  const command = async (body: Command['body']) => {
    const r = await ledger.serial(() => ledger.command({ type: 'command', body, operationId: randomUUID() }))
    if (r.type !== 'receipt' || r.result.status !== 'accepted') throw new Error('rejected')
    return r.result
  }
  const dispatch = (mode: string, prompt: string, parentAttemptId?: string) => {
    writeFileSync(file('mode'), mode)
    return command({ kind: 'dispatch', projectId: file('workspace'), taskId: randomUUID(), runId: 'run', prompt, parentAttemptId,
      taskIntent: 'analysis', execution: { routeId: mode === 'auth' ? 'agy' : 'codex' } })
  }
  const done = (id: string) => vi.waitFor(() => {
    const turn = ledger.desktopState().turns[id]
    expect(turn.endedAt).toBeDefined()
    expect(turn.checkpoint).not.toBe('pending')
  }, { timeout: 10_000 })
  mkdirSync(file('workspace'))
  const writer = (prompt: string) => {
    writeFileSync(file('mode'), prompt)
    return command({ kind: 'dispatch', projectId: file('workspace'), taskId: randomUUID(), runId: 'run', prompt,
      label: prompt, execution: { routeId: prompt === 'silent-init' || prompt === 'gateway' ? 'agy' : 'codex' } })
  }
  return {
    ledger, command, dispatch, done, timers, configure, writer, clock,
    advance(ms: number) {
      now += ms
      for (const [action, at] of deadlines) if (at <= now) {
        deadlines.delete(action)
        action()
      }
    },
    temps: () => readFileSync(file('temps'), 'utf8').trim().split('\n'),
    writes: () => readFileSync(file('writes'), 'utf8').trim().split('\n'),
    async [Symbol.asyncDispose]() {
      await ledger.close()
      const registry = new ProcessRegistry('resident')
      for (const pid of new Set(readFileSync(file('pids'), 'utf8').trim().split(/\s+/).map(Number))) registry.registerDetached(pid)
      expect(registry.sample()).toMatchObject({ residualProcesses: 0, unknown: [] })
    },
  }
}

it.each([
  ['withLog', 'failed', 'agy 网关请求失败（HTTP 500）'],
  ['invalidModel', 'failed', 'agy 未指定有效模型，无法启动执行器'],
  ['withoutLog', 'unknown', '结果待核对'],
])('checks the recorded agy result before trusting end_turn (%s)', async (mode, work, summary) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-agy-'))
  const tape = JSON.parse(readFileSync(new URL('../../../providers/test/fixtures/agy.gateway.json', import.meta.url), 'utf8'))
  writeFileSync(join(dir.path, 'recording'), JSON.stringify({ init: tape.init, ...tape[mode] }))
  await using f = await fixture(dir.path)
  const { turnId, sessionId } = await f.writer('gateway')
  await f.done(turnId!)
  expect(f.ledger.desktopState().turns[turnId!].outcome).toMatchObject({ work, summary })
  expect(f.ledger.desktop.sessionSummary(sessionId!)?.state).toBe(work)
}, 30_000)

it('reports unchecked authentication in diagnostics after Codex discovery without inspection', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-diagnostics-'))
  const codex = join(dir.path, 'codex')
  writeFileSync(codex, '#!/bin/sh\n[ "$1" = --version ] && echo codex-1.2.3\n', { mode: 0o700 })
  writeFileSync(join(dir.path, 'settings.json'), JSON.stringify({ providerPaths: { codex } }))
  const ledger = await openLedger(dir.path)
  try {
    await ledger.admin.request({ type: 'provider.admin', requestId: randomUUID(), command: { kind: 'catalog', routeId: 'codex' } })
    const destination = join(dir.path, 'diagnostics.zip')
    await ledger.files.handle({ type: 'command', operationId: randomUUID(),
      body: { kind: 'diagnostics.export', destination } }, actor('desktop'))
    const report = execFileSync('/usr/bin/unzip', ['-p', destination, 'diagnostics.json'], { encoding: 'utf8' })
    expect(JSON.parse(report).providers).toContainEqual(expect.objectContaining({ driver: 'codex', version: '1.2.3', status: '未检测' }))
  } finally { await ledger.close() }
})

it('exports provider evidence and the last failure without configuration keys, environment or proxy credentials', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-diagnostics-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  await vi.waitFor(() => expect(f.ledger.desktopState().turns[first.turnId!].status).toBe('running'), { timeout: 10_000 })
  writeFileSync(join(dir.path, 'exit'), '')
  await f.done(first.turnId!)
  const secret = randomUUID()
  writeFileSync(join(dir.path, 'settings.json'), JSON.stringify({ apiKey: secret }))
  await f.ledger.admin.recordOwnership('codex')
  const file = join(dir.path, 'providers/codex/capabilities.json')
  const caps = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...caps, file: process.env.HOME + '/bin/codex', account: secret,
    inspection: { installed: true, runnable: true, version: '1.2.3', authorized: true,
      reason: '非零退出（退出码 1） · ' + secret + ' Bearer private-token https://user:password@proxy.invalid ' + process.env.PATH },
    models: { ids: ['demo', secret], source: 'config.toml' } }))
  const destination = join(dir.path, 'diagnostics.zip')
  const response = await f.ledger.files.handle({ type: 'command', operationId: randomUUID(),
    body: { kind: 'diagnostics.export', destination } }, actor('desktop'))
  expect(response).toMatchObject({ result: { status: 'accepted' } })
  const unpack = (...files: string[]) => execFileSync('/usr/bin/unzip', ['-p', destination, ...files], { encoding: 'utf8' })
  const all = unpack()
  for (const value of [secret, 'private-token', 'password', process.env.PATH!, process.env.HOME!]) expect(all.includes(value)).toBe(false)
  const { providers } = JSON.parse(unpack('diagnostics.json'))
  expect(providers).toHaveLength(Driver.options.length)
  expect(providers).toContainEqual(expect.objectContaining({
    driver: 'codex', status: '已登录', version: '1.2.3', reason: expect.stringContaining('退出码 1'),
    capabilities: expect.objectContaining({ file: '~/bin/codex', ownership: expect.any(Object), fileChanges: expect.any(Object),
      models: { ids: ['demo', '[已隐藏]'], source: 'config.toml' } }),
    lastFailure: expect.objectContaining({ reason: expect.stringContaining('退出码 17') }),
  }))
}, 30_000)

it('refuses a live external writer and sends the edited queued message on exit before allowing takeover', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-native-'))
  const root = join(dir.path, '.codex')
  const locks = join(root, 'thread-writer-locks')
  mkdirSync(locks, { recursive: true })
  mkdirSync(join(root, 'sessions'))
  writeFileSync(join(root, 'sessions/thread.jsonl'), JSON.stringify({
    type: 'session_meta', payload: { id: 'original', cwd: dir.path, source: 'cli' },
  }) + '\n')
  vi.stubEnv('CODEX_HOME', root)
  await using f = await fixture(dir.path)
  const first = await f.dispatch('ok', 'first')
  await f.done(first.turnId!)
  const sessionId = first.sessionId!
  const takeover = async (mode?: 'queue') => (await f.ledger.admin.request({ type: 'provider.admin', requestId: randomUUID(),
    command: { kind: 'takeover', driver: 'codex', nativeId: 'original', runId: 'r', prompt: 'after', mode } })).result
  const external = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1], "w"); console.log("ready"); process.stdin.resume()',
    join(locks, 'original.lock')], { detached: true })
  const exit = once(external, 'exit')
  try {
    await once(external.stdout, 'data')
    const info = await f.command({ kind: 'sessionInfo', sessionId })
    expect(JSON.parse((await f.ledger.item(info.ref!))!)).toMatchObject({
      ownership: { holder: { kind: 'external', pid: external.pid }, fork: true },
    })
    expect(await f.ledger.serial(() => f.ledger.command({ type: 'command', operationId: randomUUID(),
      body: { kind: 'continue', sessionId, prompt: 'blocked' } }, actor('mcp'))))
      .toMatchObject({ result: { status: 'rejected', reason: 'native-busy' } })
    expect(await takeover()).toEqual({ kind: 'error', code: 'native-busy' })
    const queued = await takeover('queue')
    if (queued.kind !== 'takeover' || queued.receipt.type !== 'receipt' || queued.receipt.result.status !== 'accepted') throw Error('queue rejected')
    const result = queued.receipt.result
    expect(result.state).toBe('queued')
    await f.command({ kind: 'queueRemove', sessionId: result.sessionId!, messageId: result.turnId! })
    const waiting = await f.command({ kind: 'resume', sessionId, attemptId: first.attemptId!, prompt: 'wait', mode: 'queue' })
    expect(waiting.state).toBe('queued')
    await f.command({ kind: 'queueEdit', sessionId, messageId: waiting.turnId!, prompt: 'edited' })
    expect(f.writes()).toEqual(['init', 'thread/start new', 'native first'])
    external.stdin.end()
    await exit
    await vi.waitFor(() => expect(f.ledger.desktopState().turns[waiting.turnId!].outcome?.work).toBe('succeeded'), { timeout: 10_000 })
    expect(f.writes().at(-1)).toBe('native edited')
    expect(await takeover()).toMatchObject({ kind: 'takeover', receipt: { result: { status: 'accepted', state: 'started' } } })
    await vi.waitFor(() => expect(f.writes().at(-1)).toBe('native after'), { timeout: 10_000 })
  } finally {
    external.stdin.end()
    await exit
    vi.unstubAllEnvs()
  }
}, 30_000)

it('releases a Clef native session after the holding process fails', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-held-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  await vi.waitFor(() => expect(f.ledger.desktopState().turns[first.turnId!].status).toBe('running'), { timeout: 10_000 })
  const other = { ...f.ledger.desktopState().sessions[first.sessionId!], sessionId: 'other' }
  f.advance(300_000)
  expect(await f.ledger.admin.sessionOwnership(other)).toMatchObject({
    holder: { kind: 'clef', sessionId: first.sessionId, stalled: true },
  })
  writeFileSync(join(dir.path, 'exit'), '')
  await f.done(first.turnId!)
  expect(f.ledger.desktopState().turns[first.turnId!].outcome?.work).toBe('failed')
  expect((await f.ledger.admin.sessionOwnership(other))?.holder).toBeUndefined()
}, 30_000)

it('fails a silent ACP initialize after 60 seconds and starts the queued writer', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-handshake-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('silent-init')
  await vi.waitFor(() => expect(f.writes()).toEqual(['init']), { timeout: 10_000 })
  const next = await f.writer('next')
  expect(next.state).toBe('queued')
  f.advance(59_999)
  expect(f.ledger.desktopState().turns[first.turnId!].status).toBe('starting')
  f.advance(1)
  await f.done(next.turnId!)
  expect(f.ledger.desktopState().turns[first.turnId!].outcome).toMatchObject({
    work: 'failed', summary: '执行端启动后 60 秒内未完成握手：waiting for initialize',
  })
  expect(f.writes()).toContain('native next')
}, 30_000)

it('fails a running process without a terminal event and releases its checkout', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-exit-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  await vi.waitFor(() => expect(f.ledger.desktopState().turns[first.turnId!].status).toBe('running'), { timeout: 10_000 })
  const next = await f.writer('next')
  expect(next.state).toBe('queued')
  writeFileSync(join(dir.path, 'exit'), '')
  await f.done(next.turnId!)
  expect(f.ledger.desktopState().turns[first.turnId!].outcome).toMatchObject({
    work: 'failed', summary: expect.stringMatching(/退出码 17.*worker failed/),
  })
  expect(f.writes()).toContain('native next')
}, 30_000)

it('warns on silence and repeated commands but not one long command', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-silent-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  const summary = () => f.ledger.desktop.sessionSummary(first.sessionId!)
  await vi.waitFor(() => expect(summary()?.state).toBe('running'), { timeout: 10_000 })
  const effect = Object.values(f.ledger.desktopState().effects).find(e => e.turnId === first.turnId)!
  f.advance(300000)
  expect(summary()?.stalled).toBe(true)
  f.ledger.desktop.received(first.turnId!)
  await f.ledger.desktop.output.command(effect, { method: 'item/started', params: {
    item: { id: 'c', type: 'commandExecution', startedAtMs: 100, command: "/bin/bash -lc 'A=1 pnpm test'" },
  } })
  f.advance(299_999)
  expect(summary()?.stalled).toBeUndefined()
  f.advance(1)
  expect(summary()?.stalled).toBeUndefined()
  f.ledger.desktop.received(first.turnId!)
  expect(summary()?.activity).toBe('commandExecution')
  for (let i=0;i<8;i++) await f.ledger.desktop.output.command(effect, {method:'item/completed',params:{
    item:{id:i ? 'c'+i : 'c',type:'commandExecution',command:'pnpm test',status:'completed'}
  }})
  expect(summary()?.stalled).toBe(true)
  const step = (method: string, item: object) => f.ledger.desktop.output.command(effect, { method, params: { item } })
  const ninth = { id:'ninth', type:'commandExecution', command:'pnpm test' }
  await step('item/started', ninth)
  expect(summary()).toMatchObject({stalled:true,repeatedCommand:{command:'pnpm test',times:8}})
  await step('item/completed', ninth)
  expect(summary()?.repeatedCommand?.times).toBe(9)
  await step('item/completed', {id:'edit', type:'fileChange', changes:[{path:'src/index.ts'}]})
  expect(summary()?.stalled).toBeUndefined()
}, 30_000)

it('uses checkpoint-only changes in the desktop, inbox and report even with successful commands', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-checkpoint-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('checkpoint-only')
  await f.done(first.turnId!)
  const [row] = await f.ledger.unread({ consumerId: 'test' })
  expect(row).toMatchObject({ impact: '检查点有改动，无法确认改动时间', payload: { checks: 'notRun' } })
  expect(await f.ledger.item(row.ref)).toContain('检查点有改动，无法确认改动时间')
  const info = await f.command({ kind: 'sessionInfo', sessionId: first.sessionId! })
  expect(JSON.parse((await f.ledger.item(info.ref!))!).artifacts).toContainEqual(expect.objectContaining({
    turnId: first.turnId, kind: 'verification', ref: 'changes/' + first.turnId,
  }))
}, 30_000)

it('does not warn while waiting for a subagent', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-quiet-'))
  const home = realpathSync(dir.path)
  vi.stubEnv('HOME', home)
  try {
    await using f = await fixture(home)
    const first = await f.writer('hold')
    const summary = () => f.ledger.desktop.sessionSummary(first.sessionId!)
    await vi.waitFor(() => expect(summary()?.state).toBe('running'), { timeout: 10_000 })
    const effect = Object.values(f.ledger.desktopState().effects).find(e => e.turnId === first.turnId)!
    mkdirSync(join(home, '.gemini'))
    const log_uri = join(home, '.gemini', 'child')
    writeFileSync(log_uri, '')
    await f.ledger.desktop.output.command(effect, { event: 'step_update', step_update: {
      step_type: 'subagent', state: 'DONE', subagent_info: { subagents: [{ role: 'review', conversation_id: 'a', log_uri }] },
    } })
    expect(summary()).toMatchObject({ agentCount: 1, activity: 'waitingForAgents' })
    const step = (step_type: string, state: string) => f.ledger.desktop.output.command(effect, { event: 'step_update',
      step_update: { step_type, state, step_index: 2, tool_name: 'write_file', parameters: { Path: 'a.ts' } } })
    await step('tool', 'ACTIVE')
    expect(summary()?.activity).toBe('write_file')
    await step('tool', 'DONE')
    expect(summary()?.activity).toBe('waitingForAgents')
    await step('agent_response', 'ACTIVE')
    expect(summary()?.activity).toBe('agentMessage')
    await step('agent_response', 'DONE')
    expect(summary()?.activity).toBe('waitingForAgents')
    f.advance(300000)
    expect(summary()?.stalled).toBeUndefined()
    f.advance(300000)
    expect(summary()?.stalled).toBeUndefined()
  } finally { vi.unstubAllEnvs() }
}, 30_000)

it('reports the current workspace owner and its changing status to the queued session', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-owner-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  const next = await f.writer('next')
  const summary = () => f.ledger.desktop.sessionSummary(next.sessionId!)
  await vi.waitFor(() => expect(summary()?.workspaceOwner?.state).toBe('running'), { timeout: 10_000 })
  expect(summary()).toMatchObject({ state: 'queued', workspaceOwner: {
    session: first.sessionId, run: 'run', title: 'hold', provider: 'codex',
    startedAt: f.ledger.desktopState().turns[first.turnId!].startedAt,
  } })
  f.advance(300_000)
  expect(summary()?.workspaceOwner?.stalled).toBe(true)
  await f.command({ kind: 'stop', target: { sessionId: first.sessionId! } })
  await f.done(next.turnId!)
  expect(summary()?.workspaceOwner).toBeUndefined()
}, 30_000)

it('switches to exec only before delivery, and distinguishes agy login from exit before acknowledgement', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-switch-'))
  await using f = await fixture(dir.path)
  const before = await f.dispatch('incompatible', 'once')
  await f.done(before.turnId!)
  expect(f.ledger.item('report/' + before.turnId)).toBe('done')
  const after = await f.dispatch('lost', 'uncertain')
  await f.done(after.turnId!)
  expect(f.ledger.desktopState().turns[after.turnId!].outcome).toMatchObject({ work: 'failed', summary: expect.stringContaining('退出码 0') })
  const auth = await f.dispatch('auth', 'private')
  await f.done(auth.turnId!)
  expect(f.ledger.item('report/' + auth.turnId)).toMatch(/agy.*登录/)
  expect(f.writes()).toEqual(['init', 'exec once', 'init', 'thread/start new', 'native uncertain', 'init'])
}, 30_000)

it('reuses a live CLI, sleeps only after opt-in and inactivity, then resumes the same thread', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-idle-'))
  await using f = await fixture(dir.path)
  const parent = await f.dispatch('ok', 'parent')
  const sessionId = parent.sessionId!
  await f.done(parent.turnId!)
  const [temp] = f.temps()
  expect(temp).not.toBe(process.env.TMPDIR)
  expect(lstatSync(temp).mode & 0o777).toBe(0o700)
  const processState = () => f.ledger.desktopState().sessions[sessionId].process
  expect(processState()).toBe('alive')
  expect(f.timers.size).toBe(0)
  const next = await f.command({ kind: 'continue', sessionId, prompt: 'wait' })
  await vi.waitFor(() => expect(f.ledger.counts().needsYou).toBe(1), { timeout: 10_000 })
  const original = { attemptId: parent.attemptId!, requestId: next.turnId + '/0', revision: 1 }
  await f.command({ kind: 'answer', decision: original,
    answer: { kind: 'approve', scope: 'once' } })
  await f.done(next.turnId!)
  expect(f.writes()).toEqual(['init', 'thread/start new', 'native parent', 'native wait'])
  async function approvals(id: string) {
    let count = 0
    for await (const frame of frames(dir.path, id)) if (frame.method === 'item/commandExecution/requestApproval') count++
    return count
  }
  expect(await approvals(parent.turnId!)).toBe(0)
  expect(await approvals(next.turnId!)).toBe(1)
  f.configure(true)
  await vi.waitFor(() => expect(f.timers.size).toBe(1))
  const leave = f.ledger.watchSession(sessionId)
  expect(f.timers.size).toBe(0)
  const child = await f.dispatch('ok', 'wait', parent.attemptId)
  await vi.waitFor(() => expect(f.ledger.counts().needsYou).toBe(1), { timeout: 10_000 })
  leave()
  expect(f.timers.size).toBe(0)
  await f.command({ kind: 'answer', decision: { attemptId: child.attemptId!, requestId: child.turnId + '/0', revision: 1 },
    answer: { kind: 'approve', scope: 'once' } })
  await f.done(child.turnId!)
  expect(f.timers.size).toBe(2)
  for (const expire of f.timers) expire()
  await vi.waitFor(() => expect(processState()).toBe('dead'), { timeout: 10_000 })
  rmdirSync(temp)
  const after = await f.command({ kind: 'continue', sessionId, prompt: 'wait' })
  await vi.waitFor(() => expect(f.ledger.counts().needsYou).toBe(1), { timeout: 10_000 })
  const late = await f.ledger.serial(() => f.ledger.command({ type: 'command', operationId: 'late',
    body: { kind: 'answer', decision: original, answer: { kind: 'reject' } } }))
  expect(late).toMatchObject({ result: { status: 'alreadyDecided' } })
  await f.command({ kind: 'answer', decision: { ...original, requestId: after.turnId + '/0' },
    answer: { kind: 'approve', scope: 'once' } })
  await f.done(after.turnId!)
  expect(f.temps().at(-1)).toBe(temp)
  expect(existsSync(temp)).toBe(true)
  expect(f.writes().slice(-3)).toEqual(['init', 'thread/resume original', 'native wait'])
  f.configure(false)
  await vi.waitFor(() => expect(f.timers.size).toBe(0))
  expect(processState()).toBe('alive')
}, 30_000)

it('deletes a waiting tree without draining its sibling and never recycles delivery cursors',async()=>{
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-delete-'))
  let seq = 0
  {
    await using f = await fixture(dir.path)
    const parent = await f.dispatch('ok','parent')
    await f.done(parent.turnId!)
    const sibling = await f.dispatch('ok','sibling')
    await f.done(sibling.turnId!)
    await f.dispatch('ok','wait',parent.attemptId)
    await vi.waitFor(()=>expect(f.ledger.counts().needsYou).toBe(1), { timeout: 10_000 })
    const noted = Object.keys(f.ledger.desktopState().decisions)
    f.ledger.prefs.apply({noted,chats:{[parent.sessionId!]:{pinned:true}}},false)
    expect(f.ledger.counts().needsYou).toBe(0)
    const snapshots: number[] = []
    const watch = await f.ledger.desktop.watch({subscriptionId:'desktop',cursor:{stream:'overview',host:localHost,generation:0,seq:0}},frame=>{
      if (frame.type==='snapshot') snapshots.push(frame.watermark.generation)
    })
    const search = (text:string) => f.ledger.files.handle({type:'files.query',requestId:randomUUID(),
      query:{kind:'search',text}}, actor('desktop'))
    expect(await search('parent')).toMatchObject({result:{kind:'search',hits:expect.arrayContaining([expect.objectContaining({sessionId:parent.sessionId})])}})
    const before = await f.ledger.unread({consumerId:'test'})
    const keep = before.find(d=>d.sessionId===sibling.sessionId)!
    const [parentTemp, siblingTemp, childTemp] = f.temps()
    rmdirSync(childTemp)
    symlinkSync(siblingTemp, childTemp)
    await f.command({kind:'deleteSession',sessionId:parent.sessionId!})
    expect(existsSync(parentTemp)).toBe(false)
    expect(existsSync(siblingTemp)).toBe(true)
    expect(lstatSync(childTemp).isSymbolicLink()).toBe(true)
    watch.close()
    expect(new Set(snapshots).size).toBe(2)
    expect(await search('parent')).toMatchObject({result:{kind:'search',hits:[]}})
    expect(await search('sibling')).toMatchObject({result:{kind:'search',hits:expect.arrayContaining([expect.objectContaining({sessionId:sibling.sessionId})])}})
    expect(Object.keys(f.ledger.desktopState().sessions)).toEqual([sibling.sessionId])
    expect(await f.ledger.unread({consumerId:'test'})).toEqual([keep])
    expect(f.ledger.prefs.read().noted).toEqual([])
    expect(f.ledger.prefs.read().chats).toEqual({})
    const replayed = f.ledger.prefs.apply({noted,order:[parent.sessionId!,sibling.sessionId!],
      chats:{[parent.sessionId!]:{pinned:true},[sibling.sessionId!]:{name:'old override',archived:true}}},true)
    expect(replayed).toMatchObject({noted:[],order:[sibling.sessionId!]})
    expect(replayed.chats).toEqual({[sibling.sessionId!]:{archived:true}})
    seq = f.ledger.desktopState().maxDeliverySeq!
    expect(seq).toBeGreaterThan(keep.seq)
  }
  const ledger = await openLedger(dir.path)
  await using _cleanup = { [Symbol.asyncDispose]: ledger.close }
  expect(ledger.desktopState().maxDeliverySeq).toBe(seq)
  const [survivor] = await ledger.unread({consumerId:'test'})
  expect(survivor.seq).toBeLessThan(seq)
  const body:Command['body'] = {kind:'continue',sessionId:survivor.sessionId!,prompt:'more'}
  await ledger.serial(()=>ledger.command({type:'command',operationId:'more',body}))
  await vi.waitFor(()=>expect(ledger.desktopState().maxDeliverySeq).toBe(seq+1), { timeout: 10_000 })
  await ledger.serial(()=>ledger.command({type:'command',operationId:'delete',body:{kind:'deleteSession',sessionId:survivor.sessionId!}}))
  expect(await ledger.lookup('more')).toMatchObject({result:{status:'rejected',reason:'session-deleted'}})
  expect(await ledger.unread({consumerId:'test'})).toEqual([])
}, 30_000)

it('keeps queued messages on quota failure and resumes only after opting in', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-quota-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  const sessionId = first.sessionId!
  const attemptId = first.attemptId!
  const summary = () => f.ledger.desktop.sessionSummary(sessionId)
  await vi.waitFor(() => expect(summary()?.state).toBe('running'), { timeout: 10_000 })
  const queued = await f.command({kind:'resume',attemptId,sessionId,prompt:'next',mode:'queue'})
  const reset = f.clock.now() + 60000
  writeFileSync(join(dir.path,'quota'),String(reset))
  await f.done(first.turnId!)
  expect(summary()?.quotaPause).toEqual({auto:false,resetsAt:reset})
  expect(f.writes()).not.toContain('native next')
  await f.command({kind:'quotaQueue',sessionId,action:'auto'})
  f.advance(60000)
  await vi.waitFor(() => expect(f.writes()).toContain('native next'), { timeout: 10_000 })
  await f.done(queued.turnId!)
  expect(summary()?.quotaPause).toBeUndefined()
}, 30_000)

it.each(['known','unknown'])('sends new input before the paused queue when reset is %s', async reset => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-send-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  const sessionId = first.sessionId!
  const send = (prompt: string) => f.command({kind:'resume',sessionId,attemptId:first.attemptId!,prompt})
  await vi.waitFor(() => expect(f.ledger.desktop.sessionSummary(sessionId)?.state).toBe('running'), { timeout: 10_000 })
  const queued = await send('first queued')
  writeFileSync(join(dir.path,'quota'), reset === 'known' ? String(f.clock.now() + 60000) : '')
  await f.done(first.turnId!)
  expect(f.ledger.desktop.sessionSummary(sessionId)?.quotaPause).toBeDefined()
  if (reset === 'known') {
    expect((await send('second queued')).state).toBe('queued')
    f.advance(60000)
  }
  expect((await send('new')).state).toBe('started')
  expect(f.ledger.desktop.sessionSummary(sessionId)?.quotaPause).toBeUndefined()
  await f.done(queued.turnId!)
  await vi.waitFor(() => expect(f.writes().filter(s => s.startsWith('native '))).toEqual([
    'native hold', 'native new', 'native first queued', ...(reset === 'known' ? ['native second queued'] : []),
  ]), { timeout: 10_000 })
}, 30_000)

it('reschedules a session paused before its first turn could start', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-queued-quota-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('hold')
  await vi.waitFor(() => expect(f.ledger.desktop.sessionSummary(first.sessionId!)?.state).toBe('running'), { timeout: 10_000 })
  const second = await f.writer('pending')
  writeFileSync(join(dir.path,'quota'), '')
  await f.done(first.turnId!)
  expect(f.ledger.desktop.sessionSummary(second.sessionId!)?.quotaPause).toBeDefined()
  const input = await f.command({kind:'resume',sessionId:second.sessionId!,attemptId:second.attemptId!,prompt:'follow-up'})
  await f.done(input.turnId!)
  expect(f.writes()).toContain('native pending')
  expect(f.ledger.desktop.sessionSummary(first.sessionId!)?.quotaPause).toBeDefined()
}, 30_000)

it('releases the ledger writer before removing the deleted session’s shadow refs', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-ref-'))
  await using f = await fixture(dir.path)
  const first = await f.writer('checkpoint-only')
  await f.done(first.turnId!)
  const second = await f.writer('second')
  await f.done(second.turnId!)
  const [shadow] = await shadowPaths(dir.path)
  const refs = () => execFileSync('git', ['show-ref'], { cwd: shadow, encoding: 'utf8' })
  await withShadow(shadow, async () => {
    await f.command({ kind: 'deleteSession', sessionId: first.sessionId! })
    await f.ledger.serial(async () => expect(f.ledger.desktopState().turns[first.turnId!]).toBeUndefined())
    expect(refs()).toContain(first.turnId)
  })
  await withShadow(shadow, async () => {
    expect(refs()).not.toContain(first.turnId)
    expect(refs()).toContain(second.turnId)
  })
}, 20000)

it('measures orphan checkpoints outside the store worker and refreshes usage after explicit reclamation', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-size-'))
  const ledger = await openLedger(dir.path)
  await using _cleanup = { [Symbol.asyncDispose]: ledger.close }
  const cwd = join(dir.path, 'workspace')
  mkdirSync(cwd)
  const { shadow } = await beginTurn(cwd, 'orphan', dir.path)
  using usage = vi.spyOn(ledger.store, 'usage')
  using reclaim = vi.spyOn(ledger.store, 'reclaim')
  let measuring!: ReturnType<typeof ledger.files.storage>
  await withShadow(shadow!, async () => {
    measuring = ledger.files.storage(false)
    await ledger.store.commit({ operationId: 'available', content: {}, target: 'test', events: [] }, 'control')
    expect(await ledger.store.receipt('available')).toBeTruthy()
  })
  const before = await measuring
  expect(usage).toHaveBeenCalledWith({ includeCheckpoints: false })
  expect(before.checkpoints).toBeGreaterThan(0)
  expect(before.reclaimable).toBeGreaterThan(0)
  expect(await ledger.files.storage(true)).toMatchObject({ checkpoints: 0 })
  expect(reclaim).toHaveBeenCalledWith({ includeCheckpoints: false })
  expect(existsSync(shadow!)).toBe(false)
  expect((await ledger.files.storage(false)).checkpoints).toBe(0)
})

it('keeps Git checkpoints by default during scheduled maintenance, capture, storage reclaim and deletion', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-git-off-'))
  await using f = await fixture(dir.path)
  const cwd = join(dir.path, 'workspace')
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q')
  const old = await f.writer('checkpoint-only')
  await f.done(old.turnId!)
  const refs = () => git('for-each-ref', 'refs/clef')
  const before = refs()
  expect(before).toContain('checkpoints/' + old.turnId)
  const turn = f.ledger.desktopState().turns[old.turnId!]
  expect(turn.checkpoint).toBe('committed')
  using maintain = vi.spyOn(f.ledger.files, 'maintain')
  f.advance(7 * 86400000 + 1)
  await maintain.mock.results[0].value
  expect(refs()).toBe(before)
  const usage = await f.ledger.files.storage(false)
  expect(usage.checkpoints).toBeGreaterThan(0)
  expect(usage.reclaimable).toBe((await f.ledger.store.usage({ includeCheckpoints: false })).reclaimable)
  await f.ledger.files.storage(true)
  expect(refs()).toBe(before)
  const next = await f.writer('next')
  await f.done(next.turnId!)
  const both = refs()
  await f.command({ kind: 'deleteSession', sessionId: next.sessionId! })
  expect(refs()).toBe(both)
  expect(refs()).toContain('bases/' + old.turnId)
  expect(f.ledger.desktopState().turns[old.turnId!]).toEqual(turn)
  expect(await f.ledger.store.cleanup()).toEqual([])
}, 20000)

it('skips locked and missing repositories, expires Git diffs and removes only the deleted session’s refs', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-git-expire-'))
  await using f = await fixture(dir.path, true)
  const cwd = join(dir.path, 'workspace')
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q')
  const old = await f.writer('checkpoint-only')
  await f.done(old.turnId!)
  const refs = () => git('for-each-ref', '--format=%(refname)', 'refs/clef')
  expect(refs()).toContain('checkpoints/' + old.turnId)
  const lock = join(cwd, '.git/index.lock')
  writeFileSync(lock, '')
  using maintain = vi.spyOn(f.ledger.files, 'maintain')
  f.advance(7 * 86400000 + 1)
  await maintain.mock.results[0].value
  expect(refs()).toContain('bases/' + old.turnId)
  rmSync(lock)
  await f.ledger.store.commit({ operationId: 'missing', content: {}, target: 'projects', events: [],
    projections: [{ key: 'projects', state: { [join(dir.path, 'missing')]: 'missing' } }] }, 'control')
  const usage = await f.ledger.files.storage(false)
  expect(usage.checkpoints).toBeGreaterThan(0)
  expect(usage.reclaimable).toBeGreaterThanOrEqual(usage.checkpoints)
  await f.ledger.files.maintain()
  expect(refs()).toBe('')
  expect(await f.ledger.item('diff/' + old.turnId)).toBe('检查点超过 7 天，已清理')
  expect(JSON.parse((await f.ledger.item('changes/' + old.turnId))!)).toMatchObject({
    checkpoint: 'failed', checkpointError: '检查点超过 7 天，已清理',
  })
  expect(await f.ledger.serial(() => f.ledger.command({ type: 'command', operationId: randomUUID(),
    body: { kind: 'undo', turnId: old.turnId!, sessionId: old.sessionId! } })))
    .toMatchObject({ result: { reason: 'checkpoint-unavailable' } })
  const first = await f.writer('first')
  await f.done(first.turnId!)
  const second = await f.writer('second')
  await f.done(second.turnId!)
  await f.command({ kind: 'deleteSession', sessionId: first.sessionId! })
  expect(refs().trim().split('\n')).toEqual(['refs/clef/bases/' + second.turnId, 'refs/clef/checkpoints/' + second.turnId])
}, 20000)
