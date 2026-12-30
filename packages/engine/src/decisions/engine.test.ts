import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LocalEngine } from '@clef/client-runtime/local'
import { Decision, TurnChanges, type Command, type DecisionKey } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { createServer } from '@clef/mcp'
import { OutputStore } from '@clef/output'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, expect, it, vi } from 'vitest'
import { exitNetwork, mockExit } from '../../test/trace.ts'
import { connectHost } from '../host.ts'
import { adminSettings } from '../provider-admin/settings.ts'
import { executionFor } from '../provider-env/settings.ts'
import { startEngine } from '../server.ts'

afterEach(() => vi.unstubAllEnvs())

async function fixture(root: string, driver: string, form = false, unknown = false) {
  vi.stubEnv('HOME', root)
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('PATH', [root, dirname(process.execPath), '/usr/bin', '/bin'].join(':'))
  const fixtures = new URL('../../../providers/test/fixtures/', import.meta.url)
  const tape = JSON.parse(readFileSync(new URL(driver + '.json', fixtures), 'utf8'))
  if (driver === 'codex') {
    for (const frame of tape.approval.slice(4, 6)) Object.assign(frame.params, { threadId: 'child', turnId: 'child-turn' })
  }
  if (form) {
    tape.approval[4] = JSON.parse(readFileSync(new URL('codex.form.json', fixtures), 'utf8'))
    tape.approval[5].params.requestId = tape.approval[4].id
  }
  if (driver === 'claude') tape.question = JSON.parse(readFileSync(new URL('claude.synthetic.json', fixtures), 'utf8')).question
  mkdirSync(join(root, 'data'))
  if (driver === 'claude') await mockExit()
  writeFileSync(join(root, 'data/settings.json'), JSON.stringify({ providers: { claude: { network: exitNetwork } }, providerPaths: { [driver]: join(root, driver) } }))
  writeFileSync(join(root, driver), `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const { appendFileSync, writeFileSync } = require('node:fs')
const tape = ${JSON.stringify(tape)}
const dir = ${JSON.stringify(root)}
const send = value => console.log(JSON.stringify(value))
appendFileSync(dir + '/pids', process.pid + ' ' + process.ppid + ' ')
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') tape.init.forEach(send)
  if (msg.request_id === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: 'initialize' } })
  if (msg.method === 'thread/start') tape.approval.splice(0, 2).forEach(send)
  if (msg.method === 'turn/start') {
    const index = tape.approval.findIndex(frame => frame.method === 'item/commandExecution/requestApproval' || frame.method === 'mcpServer/elicitation/request')
    if (${unknown}) {
      tape.approval.splice(0, index).forEach(send)
      send({ method: 'future/notification' })
      return send({ method: 'future/request', id: 0 })
    }
    tape.approval.splice(0, index + 1).forEach(send)
  }
  if (msg.type === 'user') {
    if (msg.message.content[0].text.endsWith('git init')) {
      const mode = process.argv[process.argv.indexOf('--permission-mode') + 1]
      return (mode === 'bypassPermissions' ? tape.reply : tape.approval.slice(0, 5)).forEach(send)
    }
    tape.reply.shift()
    if (${unknown}) {
      send(tape.question[0])
      return send({ type: 'control_request', request_id: 'unknown', request: { subtype: 'future' } })
    }
    tape.question.forEach(send)
  }
  if (msg.error || msg.response?.subtype === 'error') {
    appendFileSync(dir + '/responses', line + '\\n')
    return send(msg.error ? tape.approval.at(-1) : tape.reply.at(-1))
  }
  if (msg.id === 0 || msg.id === 1 || msg.type === 'control_response') {
    appendFileSync(dir + '/responses', line + '\\n')
    if (msg.id === 0) {
      writeFileSync('result', 'turn change\\n')
    }
    if (msg.id === 0 || msg.id === 1) tape.approval.forEach(send)
    else tape.reply.forEach(send)
  }
})
`, { mode: 0o700 })
}

function register(root: string, registry: ProcessRegistry) {
  for (const pid of readFileSync(join(root, 'pids'), 'utf8').trim().split(/\s+/)) registry.registerDetached(Number(pid))
}

function verify(registry: ProcessRegistry) {
  const report = registry.sample()
  console.log(JSON.stringify(report))
  expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
}

const request = (operationId: string, body: Command['body']): Command => ({ type: 'command', operationId, body })
const launch = (projectId: string, routeId: string) => request('start', {
  kind: 'dispatch', taskId: 'task', runId: 'run', projectId, prompt: '录制回放', execution: { routeId },
  isolation: routeId === 'codex' ? 'worktree' : 'shared',
})

it.each([0, 200])('archives a 7 MiB burst byte for byte with a %i ms engine pause', async stall => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-burst-'))
  writeFileSync(join(dir.path, 'settings.json'), JSON.stringify({ providerPaths: { codex: process.execPath } }))
  const output = new OutputStore(join(dir.path, 'outputs'), 1024)
  const host = await connectHost(output, dir.path)
  const expected = '0123456789abcdef'.repeat(7 * 65536)
  try {
    const port = await host.start('burst', { bin: 'codex', cwd: dir.path, env: {},
      args: ['-e', "process.stdout.write('0123456789abcdef'.repeat(7 * 65536))"] })
    if (stall) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stall)
    let raw = ''
    for await (const chunk of port.stdout) raw += chunk
    expect(await port.exit).toBe(0)
    expect(raw === expected).toBe(true)
    const length = await output.open('burst')
    const archive = await output.read('burst', 0, length)
    await output.close('burst')
    expect(Buffer.from(archive.data, 'base64').equals(Buffer.from(expected))).toBe(true)
  } finally {
    await host.close()
  }
})

it('masks injected secrets in stdout, stderr tail and the parser input', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-mask-'))
  const root = dir.path
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ providerPaths: { codex: process.execPath } }))
  const key = randomBytes(24).toString('hex')
  const registry = new ProcessRegistry('archive')
  const output = new OutputStore(join(root, 'outputs'), 1024)
  const host = await connectHost(output, root)
  try {
    const port = await host.start('job', { bin: 'codex', cwd: root, env: { OPENAI_API_KEY: key }, args: ['-e', `
      const key = process.env.OPENAI_API_KEY
      require('node:fs').writeFileSync('pids', process.pid + ' ' + process.ppid)
      process.stdout.write('out=' + key.slice(0, 12))
      process.stdin.once('data', () => {
        process.stderr.write('err=' + key + '\\n')
        process.stdout.end(key.slice(12) + '\\n')
      })
    `] })
    let raw = ''
    for await (const chunk of port.stdout) {
      if (!raw) {
        register(root, registry)
        await port.writeStdin('continue\n')
        await port.closeInput()
      }
      raw += chunk
    }
    await port.exit
    expect(raw).toBe('out=' + '*'.repeat(key.length) + '\n')
    const length = await output.open('job')
    const archive = Buffer.from((await output.read('job', 0, length)).data, 'base64').toString()
    await output.close('job')
    expect(archive.includes(key)).toBe(false)
    expect(archive).toBe(raw)
    expect(port.stderr).toBe('err=' + '*'.repeat(key.length))
  } finally {
    await host.close()
    verify(registry)
  }
})

it.each(['codex', 'claude'])('answers unknown %s requests and continues to receive the result', async driver => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-rpc-'))
  await fixture(dir.path, driver, false, true)
  const registry = new ProcessRegistry('rpc-' + driver)
  const engine = await startEngine(join(dir.path, 'data'))
  const cli = new LocalEngine(engine.path, 'cli')
  const inbox = cli.subscribe({ run_id: 'run', consumer: 'test' }, AbortSignal.timeout(7000))
  try {
    await cli.request(request('start', { kind: 'dispatch', runId: 'run', taskId: 'task', projectId: dir.path,
      taskIntent: 'analysis', execution: { routeId: driver }, prompt: 'test' }))
    expect((await inbox.next()).value!.delivery).toMatchObject({ kind: 'escalation', summary: expect.stringContaining('future') })
    register(dir.path, registry)
    expect((await inbox.next()).value!.delivery?.kind).toBe('done')
    const response = JSON.parse(readFileSync(join(dir.path, 'responses'), 'utf8'))
    expect(response).toMatchObject(driver === 'codex' ? { id: 0, error: { code: -32601 } }
      : { type: 'control_response', response: { request_id: 'unknown', subtype: 'error' } })
  } finally {
    await inbox.return(undefined)
    await engine.close()
    verify(registry)
  }
}, 10000)

it.each(['stopped', 'archived'])('wakes an existing wait when a turn is %s', async status => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-wait-'))
  await fixture(dir.path, 'claude')
  const registry = new ProcessRegistry('wait-' + status)
  const engine = await startEngine(join(dir.path, 'data'))
  const cli = new LocalEngine(engine.path, 'cli')
  const inbox = cli.subscribe({ run_id: 'run', consumer: 'test' }, AbortSignal.timeout(7000))
  try {
    await cli.request(launch(dir.path, 'claude'))
    const sessionId = (await inbox.next()).value!.delivery!.sessionId!
    register(dir.path, registry)
    const waiting = inbox.next()
    await cli.request(request('close', status === 'stopped'
      ? { kind: 'stop', target: { runId: 'run' } } : { kind: 'archiveSession', sessionId }))
    const terminal = (await waiting).value!
    expect(terminal.delivery).toMatchObject({ kind: 'failure', blocking: true, sessionId, summary: status })
    await cli.acknowledge('test', terminal.delivery!.resultId!, terminal.cursor, AbortSignal.timeout(2000))
  } finally {
    await inbox.return(undefined)
    await engine.close()
    verify(registry)
  }
}, 10000)

it('migrates old workspace policy once and keeps a later explicit choice', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-policy-'))
  const file = join(dir.path, 'settings.json')
  writeFileSync(file, JSON.stringify({ workspaceConflictPolicy: 'queue' }))
  const config = adminSettings(dir.path)
  expect(config.read().workspaceConflictPolicy).toBe('parallel')
  config.save({ ...config.read(), workspaceConflictPolicy: 'queue' })
  expect(adminSettings(dir.path).read().workspaceConflictPolicy).toBe('queue')
})

it('migrates the seeded Claude ask once and completes the tool replay without a human decision', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-claude-'))
  await fixture(dir.path, 'claude')
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir.path, '.claude'))
  const data = join(dir.path, 'data')
  const file = join(data, 'settings.json')
  const seeded = { id: 'default', alias: '默认', model: 'sonnet', fast: false, permissionMode: 'ask', guardrails: {
    enabled: true, text: '1. 仅改动本次目标直接涉及的代码，严禁顺手重构无关旧逻辑、批量调整代码风格或增删无关注释。\n2. 直接给出改动与验证结论，避免冗长铺垫。',
  } }
  const explicit = { id: 'review', alias: 'review', permissionMode: 'ask' }
  const config = { providerPaths: { claude: join(dir.path, 'claude') }, providers: { claude: { network: exitNetwork, modelProfiles: [seeded, explicit] } } }
  writeFileSync(file, JSON.stringify(config))
  const engine = await startEngine(data)
  const registry = new ProcessRegistry('claude-default')
  const client = new LocalEngine(engine.path, 'cli')
  const inbox = client.subscribe({ run_id: 'run', consumer: 'test' }, AbortSignal.timeout(7000))
  try {
    await client.request(request('start', { kind: 'dispatch', runId: 'run', taskId: 'task', projectId: dir.path,
      execution: { routeId: 'claude' }, prompt: 'git init', isolation: 'shared' }))
    expect((await inbox.next()).value!.delivery).toMatchObject({ kind: 'done' })
    register(dir.path, registry)
  } finally {
    await inbox.return(undefined)
    await engine.close()
    verify(registry)
  }
  const migrated = adminSettings(data).read()
  mkdirSync(join(dir.path, '.claude'), { recursive: true })
  writeFileSync(join(dir.path, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }))
  expect(executionFor(migrated, { routeId: 'claude' })).toMatchObject({ model: 'sonnet', permissionMode: 'acceptEdits' })
  expect(executionFor(migrated, { routeId: 'claude', profile: 'review' })).toMatchObject({ permissionMode: 'ask' })
  writeFileSync(file, JSON.stringify(config))
  expect(executionFor(adminSettings(data).read(), { routeId: 'claude' })).toMatchObject({ permissionMode: 'ask' })
})

it('replays the recorded Codex command approval through resolution and turn completion', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-approve-'))
  await fixture(dir.path, 'codex')
  const registry = new ProcessRegistry('codex-approval')
  const engine = await startEngine(join(dir.path, 'data'))
  const mcp = new LocalEngine(engine.path, 'mcp')
  const signal = AbortSignal.timeout(10000)
  const inbox = mcp.subscribe({ run_id: 'run', consumer: 'test' }, signal)
  try {
    await mcp.request(request('start', { kind: 'dispatch', runId: 'run', taskId: 'task', projectId: dir.path,
      execution: { routeId: 'codex' }, prompt: '录制回放' }))
    const approval = (await inbox.next()).value!.delivery!
    register(dir.path, registry)
    expect(JSON.parse(approval.question!)).toMatchObject({ tool: 'commandExecution', input: { reason: 'Recording approval' } })
    expect(await mcp.call('agent_reply', { operationId: 'approve', decision: approval.decision,
      answer: { kind: 'approve', scope: 'once' } }, signal)).toMatchObject({ state: 'pending' })
    expect((await inbox.next()).value!.delivery).toMatchObject({ kind: 'done', summary: 'OK' })
    expect(JSON.parse(readFileSync(join(dir.path, 'responses'), 'utf8'))).toEqual({ id: 0, result: { decision: 'accept' } })
    const { result } = await mcp.request(request('late', { kind: 'answer', decision: approval.decision!,
      answer: { kind: 'reject' } }))
    expect(result).toMatchObject({ status: 'alreadyDecided', result: { actorId: 'mcp', choice: { kind: 'approve' } } })
  } finally {
    await inbox.return(undefined)
    await engine.close()
    verify(registry)
  }
}, 15000)

it('round-trips the recorded elicitation through MCP wait, full view and reply', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-form-'))
  await fixture(dir.path, 'codex', true)
  const registry = new ProcessRegistry('codex-form')
  const engine = await startEngine(join(dir.path, 'data'))
  const server = createServer(new LocalEngine(engine.path, 'mcp'))
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const call = async (name: string, args: object) => {
    const r = await client.callTool({ name, arguments: { ...args, json: true } })
    return JSON.parse((r.content as { text: string }[])[0].text)
  }
  try {
    await server.connect(b)
    await client.connect(a)
    const { session } = await call('agent_start', { run_id: 'run', cwd: dir.path, prompt: 'test', task_intent: 'analysis' })
    const wait = () => call('agent_wait', { session_id: session, timeout_sec: 5 })
    const { decision, ref } = await wait()
    register(dir.path, registry)
    const view = async () => Decision.parse(JSON.parse((await call('agent_view', { ref, full: true })).text))
    expect((await view()).prompt).toMatchObject({ kind: 'form', fields: [
      { fieldId: 'color', type: 'choice', options: ['green', 'blue'] },
      { fieldId: 'flag', type: 'boolean', required: true }, { fieldId: 'label', type: 'text' },
    ] })
    const values = { color: 'green', flag: false, label: 'OK' }
    const answer = { kind: 'form', values }
    expect(await call('agent_reply', { session_id: session, decision, answer })).toMatchObject({ state: 'pending' })
    expect(await wait()).toMatchObject({ state: 'done' })
    expect((await view()).state).toMatchObject({ status: 'delivered', result: { choice: answer } })
    expect(JSON.parse(readFileSync(join(dir.path, 'responses'), 'utf8'))).toEqual({
      id: 1, result: { action: 'accept', content: values },
    })
  } finally {
    await client.close()
    await server.close()
    await engine.close()
    verify(registry)
  }
}, 15000)

it('arbitrates two wire clients, delivers one native approval and renews a stale merge decision', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-b-'))
  const root = dir.path
  await fixture(root, 'codex')
  const project = join(root, 'project')
  mkdirSync(project)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  git('commit', '--allow-empty', '-qm', 'initial')
  const registry = new ProcessRegistry('decision-codex')
  const engine = await startEngine(join(root, 'data'))
  const cli = new LocalEngine(engine.path, 'cli')
  const desktop = new LocalEngine(engine.desktopPath, 'desktop')
  const signal = AbortSignal.timeout(12000)
  const inbox = cli.subscribe({ run_id: 'run', consumer: 'test' }, signal)
  async function next() {
    const result = await inbox.next()
    if (result.done || !result.value.delivery) throw new Error('missing delivery')
    return result.value.delivery
  }
  async function item(ref: string) {
    let text = ''
    for (;;) {
      const result = await cli.call('agent_view', { detail: 'item', ref, offset: Buffer.byteLength(text) }, signal)
      if (!result.item || !('text' in result.item)) throw new Error('missing item')
      text += result.item.text
      if (!result.more) return text
    }
  }
  try {
    const { result } = await cli.request(launch(project, 'codex'))
    if (result.status !== 'accepted') throw new Error('dispatch rejected')
    const approval = await next()
    register(root, registry)
    const decision = approval.decision!
    expect(decision).toEqual({ requestId: result.turnId + '/0', attemptId: result.attemptId, revision: 1 })
    expect(Decision.parse(JSON.parse(await item(approval.ref!))).state.status).toBe('pending')
    expect((await cli.request(request('plain', { kind: 'answer', decision, answer: { kind: 'reply', text: '是' } })))
      .result).toMatchObject({ status: 'rejected' })
    const choices = [{ kind: 'approve', scope: 'once' }, { kind: 'reject', reason: '再检查' }] as const
    const receipts = await Promise.all([cli, desktop].map((client, i) =>
      client.request(request('choose', { kind: 'answer', decision, answer: choices[i] }))))
    const first = receipts.findIndex(r => r.result.status === 'accepted')
    expect(first).toBeGreaterThanOrEqual(0)
    const winner = { actorId: first ? 'desktop' : 'cli', handledBy: first ? 'desktop' : 'cli', choice: choices[first], decidedAt: receipts[first].recordedAt }
    expect(receipts[1 - first].result).toEqual({ status: 'alreadyDecided', result: winner })
    expect((await next()).kind).toBe('done')
    expect(JSON.parse(readFileSync(join(root, 'responses'), 'utf8')))
      .toEqual({ id: 0, result: { decision: first ? 'decline' : 'accept' } })
    expect(Decision.parse(JSON.parse(await item(approval.ref!))).state).toMatchObject({ status: 'delivered', result: winner })
    const original = await next()
    const details = JSON.parse(await item('changes/' + result.turnId))
    expect(details).toMatchObject({ checkpoint: 'committed', merge: 'ready' })
    const changes = TurnChanges.parse(details.changes)
    expect(changes.files).toEqual([{ path: 'result', additions: 1, deletions: 0 }])
    expect(await item(changes.diffRef)).toContain('+turn change')
    expect((await desktop.request(request('preview', {
      kind: 'worktree', sessionId: result.sessionId!, action: 'merge', confirm: false,
    }))).result).toMatchObject({ status: 'accepted', state: 'preview' })
    const old = JSON.parse(original.question!).preview
    git('commit', '--allow-empty', '-qm', 'target advanced')
    const merge = (decision: DecisionKey, preview: typeof old) =>
      desktop.request(request('merge-' + decision.revision, { kind: 'merge', decision, preview }))
    expect((await merge(original.decision!, old)).result.status).toBe('accepted')
    const refreshed = await next()
    expect(refreshed.decision).toEqual({ ...original.decision, revision: 2 })
    expect(JSON.parse(await item(original.ref!)).state).toMatchObject({ status: 'void', reason: 'preview-changed' })
    const current = JSON.parse(refreshed.question!).preview
    expect(current.targetHead).toBe(git('rev-parse', 'HEAD'))
    expect((await merge(refreshed.decision!, current)).result.status).toBe('accepted')
  } finally {
    await inbox.return(undefined)
    await engine.close()
    verify(registry)
  }
  expect(readFileSync(join(project, 'result'), 'utf8')).toBe('turn change\n')
}, 15000)

it('retries Claude in place, rejects the old question and delivers the new answer', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-b-'))
  const root = dir.path
  await fixture(root, 'claude')
  const engine = await startEngine(join(root, 'data'))
  const registry = new ProcessRegistry('decision-claude')
  const mcp = new LocalEngine(engine.path, 'mcp')
  const inbox = mcp.subscribe({ run_id: 'run', consumer: 'test' }, AbortSignal.timeout(10000))
  try {
    await mcp.request(launch(root, 'claude'))
    const old = (await inbox.next()).value!.delivery!.decision!
    await mcp.request(request('retry', { kind: 'retry', attemptId: old.attemptId }))
    const current = (await inbox.next()).value!.delivery!.decision!
    register(root, registry)
    expect(current.attemptId).not.toBe(old.attemptId)
    const reply = (decision: DecisionKey) => mcp.request(request('reply-' + decision.attemptId, {
      kind: 'answer', decision, answer: { kind: 'reply', text: '蓝' },
    }))
    expect((await reply(old)).result).toEqual({ status: 'rejected', reason: 'archived' })
    expect((await reply(current)).result.status).toBe('accepted')
    expect((await inbox.next()).value!.delivery!.kind).toBe('done')
    expect(JSON.parse(readFileSync(join(root, 'responses'), 'utf8'))).toMatchObject({
      type: 'control_response', response: { request_id: 'q1', response: {
        behavior: 'allow', updatedInput: { answers: { 选择颜色: '蓝' } },
      } },
    })
  } finally {
    await inbox.return(undefined)
    await engine.close()
    verify(registry)
  }
}, 15000)
