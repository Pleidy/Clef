import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LocalEngine } from '@clef/client-runtime/local'
import { ProcessLog } from '@clef/product/process'
import { connectUnix, versions } from '@clef/wire'
import { ShellMessage, type QuickNotice, FeatureProgress, ProjectList, SessionInfo, type Command } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { afterEach, expect, it, vi } from 'vitest'
import * as workspace from '@clef/workspace'
import * as projects from '../projects/index.ts'
import { exitNetwork, mockExit } from '../../test/trace.ts'
import { startEngine } from '../server.ts'

type Body = Command['body']
const read = (file: string) => readFileSync(file, 'utf8')
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const wait = { timeout: 10000, interval: 35 }
afterEach(() => vi.unstubAllEnvs())

async function fixture(root: string, queue = false, source: 'desktop' | 'cli' = 'cli') {
  vi.stubEnv('HOME', root)
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('PATH', [root, dirname(process.execPath), '/usr/bin', '/bin'].join(':'))
  const data = join(root, 'data')
  const cwd = join(root, 'repo')
  mkdirSync(data)
  mkdirSync(cwd)
  git(cwd, 'init', '-q', '-b', 'main')
  git(cwd, 'config', 'user.name', 'Test')
  git(cwd, 'config', 'user.email', 'test@localhost')
  writeFileSync(join(cwd, 'file'), 'initial\n')
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-qm', 'base')
  const driver = join(root, 'codex')
  const baseUrl = 'https://example.invalid/v1'
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ settingsVersion: 2, workspaceConflictPolicy: queue ? 'queue' : undefined,
    providers: { claude: { network: exitNetwork } }, providerPaths: { codex: driver, claude: join(root, 'claude') },
    customProviders: [{ id: 'responses', driver: 'codex', protocol: 'openai-responses', baseUrl },
      { id: 'messages', driver: 'claude', protocol: 'anthropic', baseUrl, network: exitNetwork }] }))
  const script = `#!/usr/bin/env node
const { appendFileSync, writeFileSync, existsSync } = require('node:fs')
const root = ${JSON.stringify(root)}
appendFileSync(root + '/pids', process.pid + ' ' + process.ppid + ' ')
const send = value => console.log(JSON.stringify(value))
const log = value => appendFileSync(root + '/log', JSON.stringify(value) + '\\n')
`
  writeFileSync(driver, script + `
if (process.env.CODEX_HOME.endsWith('/responses') &&
    (!process.env.OPENAI_API_KEY || !process.argv.some(v => v.includes('https://example.invalid/v1')))) process.exit(1)
let thread, turn
const notify = (method, data) => send({ method, params: { threadId: thread, turnId: turn, ...data } })
const finish = text => {
  notify('item/completed', { item: { type: 'agentMessage', id: 'output', text } })
  notify('turn/completed', { turn: { id: turn, status: 'completed' } })
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params: p } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { commands: [{ name: 'status' }] } })
  if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
    thread = method === 'thread/fork' ? 'fork-' + process.pid : p.threadId || 'thread-' + process.pid
    log({ method, thread, last: p.lastTurnId, excludeTurns: p.excludeTurns, cwd: process.cwd() })
    send({ id, result: { thread: { id: thread, turns: p.lastTurnId ? [{ id: p.lastTurnId }] : [] } } })
  }
  if (method === 'turn/start') {
    turn = 'native-' + p.clientUserMessageId
    const prompt = p.input[0].text
    log({ prompt, turn, thread, model: p.model, sandbox: p.sandboxPolicy.type })
    notify('turn/started', { turn: { id: turn } })
    if (prompt.startsWith('请根据')) return finish(prompt.includes('+commit') ? 'Add change' : 'Wrong patch')
    if (prompt === 'interrupt') return process.exit(0)
    if (prompt === 'quota') {
      notify('account/rateLimits/updated', {rateLimits:{primary:{usedPercent:100,resetsAt:Date.now()+60000}}})
      return notify('turn/completed', {turn:{id:turn,status:'failed',error:{message:'Quota',codexErrorInfo:'usageLimitExceeded'}}})
    }
    if (prompt.startsWith('hold')) {
      if (prompt === 'hold-quick') {
        const ask = (id, text) => notify('item/completed', { item: { type: 'agentMessage', id, text,
          questions: [{ title: 'Choice', options: ['A', 'B'] }] } })
        const timer = setInterval(() => {
          if (existsSync(root + '/finish')) { clearInterval(timer); return finish('done') }
          if (!existsSync(root + '/ask')) return
          require('node:fs').unlinkSync(root + '/ask')
          ask('one', 'First')
          ask('two', 'Second')
        }, 15)
      }
      if (prompt === 'hold-dirty') writeFileSync('dirty', 'preserved')
      return
    }
    if (!prompt.startsWith('/')) writeFileSync('file', prompt + '\\n')
    finish('done')
  }
  if (method === 'turn/steer') {
    if (p.input[0].text === 'reject-steer' || p.expectedTurnId !== turn || p.threadId !== thread) return send({ id, error: { message: 'wrong turn' } })
    send({ id, result: { turnId: turn } })
    if (p.input[0].text.startsWith('write ')) {
      const path = p.input[0].text.slice(6)
      writeFileSync(path, 'written by ' + thread)
      notify('item/completed', { item: { id: path, type: 'fileChange', status: 'completed',
        changes: [{ path: process.cwd() + '/' + path, kind: { type: 'add' } }] } })
    }
    if (p.input[0].text === 'release') finish('steered')
  }
  if (method === 'thread/compact/start') {
    turn = 'compact'
    send({ id, result: {} })
    notify('turn/started', { turn: { id: turn } })
    writeFileSync(root + '/compacting', '')
    const timer = setInterval(() => {
      if (!existsSync(root + '/finish-compact')) return
      clearInterval(timer)
      notify('item/completed', { item: { type: 'contextCompaction' } })
      notify('turn/completed', { turn: { id: turn, status: 'completed' } })
    }, 10)
  }
})`, { mode: 0o700 })
  writeFileSync(join(root, 'claude'), script + `
let first
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.request_id === 'initialize') send({ type: 'control_response', response: { subtype: 'success',
    request_id: 'initialize', response: { commands: [{ name: 'compact' }] } } })
  if (msg.type !== 'user') return
  if (process.env.CLAUDE_CONFIG_DIR?.endsWith('/messages')) {
    if (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_BASE_URL !== 'https://example.invalid') process.exit(1)
    log({ claude: msg.message.content[0].text, thread: msg.session_id })
    const fork = process.argv.includes('--fork-session')
    if (fork && process.argv.at(-1) !== 'answer') process.exit(2)
    const session_id = fork ? 'child' : msg.session_id || 'source'
    send({ type: 'system', subtype: 'init', session_id })
    if (msg.message.content[0].text === '/compact') {
      if (session_id !== 'child') process.exit(3)
      send({ type: 'system', subtype: 'compact_boundary', session_id })
    } else send({ type: 'assistant', uuid: 'answer', session_id, message: { id: 'm', content: [{ type: 'text', text: 'OK' }] } })
    return send({ type: 'result', subtype: 'success', session_id, result: 'OK' })
  }
  if (!first) {
    first = msg.uuid
    send({ type: 'system', subtype: 'init', session_id: 'a' })
    return
  }
  send({ type: 'result', uuid: 'result', subtype: 'success', user_message_uuids: [first, msg.uuid], result: 'coalesced' })
})`, { mode: 0o700 })
  writeFileSync(join(root, 'gh'), script + `
const args = process.argv.slice(2)
log({ gh: args })
if (args[0] === 'repo') console.log('main')
if (args[0] === 'pr') {
  if (!existsSync(root + '/retry')) process.exit(1)
  console.log('https://example.invalid/test/pull/42')
}`, { mode: 0o700 })

  const keys = { reference: (id: string) => ['messages', 'responses'].includes(id) ? id : undefined,
    resolveSecret: async () => 'test' }
  let engine = await startEngine(data, undefined, keys)
  const client = new LocalEngine(source === 'desktop' ? engine.desktopPath : engine.path, source)
  const signal = AbortSignal.timeout(25000)
  const request = async (body: Body, operationId: string = randomUUID()) =>
    (await client.request({ type: 'command', body, operationId }, signal)).result
  async function send(body: Body, operationId?: string) {
    const result = await request(body, operationId)
    if (result.status !== 'accepted') throw new Error(JSON.stringify(result))
    return result
  }
  async function item(ref: string) {
    let text = ''
    for (;;) {
      const page = await client.call('agent_view', { detail: 'item', ref, offset: Buffer.byteLength(text) }, signal)
      if (!page.item || !('text' in page.item)) throw new Error('missing item ' + ref)
      text += page.item.text
      if (!page.more) return text
    }
  }
  const info = async (sessionId: string) =>
    SessionInfo.parse(JSON.parse(await item((await send({ kind: 'sessionInfo', sessionId })).ref!)))
  async function progress(ref: string) {
    return vi.waitFor(async () => {
      const value = FeatureProgress.parse(JSON.parse(await item(ref)))
      expect(value.state).not.toBe('pending')
      return value
    }, wait)
  }
  const run = async (body: Body) => progress((await send(body)).ref!)
  const ready = async (turnId: string, merge?: string) => vi.waitFor(async () => {
    const value = JSON.parse(await item('changes/' + turnId))
    expect(value.checkpoint).toBe('committed')
    if (merge) expect(value.merge).toBe(merge)
    return value
  }, wait)
  const start = async (prompt: string, options: Partial<Extract<Body, { kind: 'dispatch' }>> = {}) => {
    const result = await send({ kind: 'dispatch', runId: 'r', taskId: randomUUID(), prompt,
      projectId: cwd, execution: { routeId: 'codex', model: 'unit-model' }, ...options })
    return { sessionId: result.sessionId!, attemptId: result.attemptId!, turnId: result.turnId!, state: result.state }
  }
  const running = (sessionId: string) => vi.waitFor(async () => {
    const session = await info(sessionId)
    expect(session.capabilities.steer).toBe(true)
    return session
  }, wait)
  const release = ({ sessionId, attemptId }: { sessionId: string; attemptId: string }) =>
    run({ kind: 'resume', sessionId, attemptId, mode: 'steer', prompt: 'release' })
  return {
    desktopPath: engine.desktopPath, cwd, client, send, request, start, ready, running, release, item, info, progress, run,
    async restart() {
      await engine.close()
      engine = await startEngine(data, undefined, keys)
    },
    async [Symbol.asyncDispose]() {
      await engine.close()
      if (!existsSync(join(root, 'pids'))) return
      const registry = new ProcessRegistry('features')
      for (const pid of new Set(read(join(root, 'pids')).trim().split(/\s+/).map(Number))) {
        if (pid !== process.pid) registry.registerDetached(pid)
      }
      const { residualProcesses, unknown } = registry.sample()
      expect({ residualProcesses, unknown }).toEqual({ residualProcesses: 0, unknown: [] })
    },
  }
}

it('pushes quick questions to desktop and clears them on queue, steer, send-now and finish', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-quick-'))
  await using f = await fixture(dir.path)
  let quick: QuickNotice[] | undefined
  const link = await connectUnix(f.desktopPath, {
    onMessage(value, peer) {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'welcome') {
        peer.send({ type: 'desktop.shell', requestId: randomUUID(), action: { kind: 'notices', consumerId: 'test' } })
        return
      }
      const message = ShellMessage.parse(value)
      if (message.type === 'desktop.notices') quick = message.quickReplies
    },
  })
  link.send({ type: 'hello', client: 'desktop', versions })
  try {
    const cleared = () => vi.waitFor(() => expect(quick).toEqual([]), wait)
    await cleared()
    const { sessionId, attemptId, turnId } = await f.start('hold-quick')
    await f.running(sessionId)
    const ask = async () => {
      writeFileSync(join(dir.path, 'ask'), '')
      await vi.waitFor(() => expect(quick).toMatchObject(['First', 'Second'].map(body => ({
        sessionId, attemptId, turnId, runId: 'r', heading: 'Choice', body, options: ['A', 'B'],
      }))), wait)
    }
    await ask()
    const queued = await f.send({ kind: 'resume', sessionId, attemptId, prompt: 'later', mode: 'queue' })
    await cleared()
    await ask()
    const steer = { kind: 'resume', sessionId, attemptId, mode: 'steer' } as const
    using recorded = vi.spyOn(ProcessLog.prototype, 'steer')
    expect((await f.run({ ...steer, prompt: 'reject-steer' })).state).toBe('failed')
    expect(recorded).not.toHaveBeenCalled()
    expect(quick).toHaveLength(2)
    expect((await f.run({ ...steer, prompt: 'A' })).state).toBe('completed')
    await cleared()
    await ask()
    expect((await f.run({ kind: 'queueSendNow', sessionId, messageId: queued.ref! })).state).toBe('completed')
    const messages = (await f.info(sessionId)).turns[0].steers!
    expect(recorded.mock.calls).toEqual(messages.map(m => [m.messageId]))
    await cleared()
    await ask()
    writeFileSync(join(dir.path, 'finish'), '')
    await cleared()
    await f.ready(turnId)
  } finally { link.close() }
}, 30000)

it('moves an open session to a new run only after restart interrupts its active turn', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-run-'))
  await using f = await fixture(dir.path)
  const { sessionId, attemptId, turnId } = await f.start('hold')
  await f.running(sessionId)
  const resume = { kind: 'continue', sessionId, runId: 'next', prompt: 'again' } as const
  expect(await f.request(resume)).toMatchObject({ status: 'rejected', reason: 'inactive-turn' })
  await f.restart()
  expect((await f.info(sessionId)).turns).toMatchObject([{ turnId, status: 'interrupted' }])
  const next = await f.send(resume)
  expect(next).toMatchObject({ sessionId, runId: 'next', state: 'started' })
  expect(next.attemptId).not.toBe(attemptId)
  await f.ready(next.turnId!)
  expect((await f.info(sessionId)).turns).toMatchObject([
    { turnId, status: 'interrupted' },
    { turnId: next.turnId, status: 'ended', outcome: { work: 'succeeded' } },
  ])
}, 15000)

it('resumes past a provider exit without a terminal event, including for a new consumer', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-resume-'))
  await using f = await fixture(dir.path)
  const { sessionId, attemptId, turnId } = await f.start('interrupt')
  await f.ready(turnId)
  expect((await f.info(sessionId)).turns[0]).toMatchObject({
    status: 'ended', outcome: { work: 'failed', summary: expect.stringContaining('退出码 0') },
  })
  const receipt = await f.send({ kind: 'resume', sessionId, attemptId, prompt: 'again' })
  expect(receipt).toMatchObject({ runId: 'r', state: 'started', cursor: { stream: 'inbox/attempt/' + attemptId, generation: 1, seq: 1 } })
  const events = f.client.subscribe({ consumer: 'new', cursor: receipt.cursor }, AbortSignal.timeout(8000))
  try {
    expect((await events.next()).value?.delivery).toMatchObject({ kind: 'done', summary: 'done' })
  } finally {
    await events.return(undefined)
  }
  await f.ready(receipt.turnId!)
}, 15000)

it('keeps a concurrent rename when project creation commits', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-project-'))
  await using f = await fixture(dir.path)
  await f.run({ kind: 'projectAdd', path: f.cwd })
  const added = join(dir.path, 'added')
  const release = Promise.withResolvers<string>()
  const add = vi.spyOn(projects, 'addProject').mockReturnValueOnce(release.promise)
  try {
    const pending = await f.send({ kind: 'projectAdd', path: added })
    await f.send({ kind: 'projectRename', projectId: f.cwd, name: 'renamed' })
    release.resolve(added)
    await f.progress(pending.ref!)
    const list = await f.send({ kind: 'projectList' })
    expect(JSON.parse(await f.item(list.ref!))).toEqual([
      { projectId: f.cwd, name: 'renamed' }, { projectId: added, name: 'added' },
    ])
  } finally {
    release.resolve(added)
    add.mockRestore()
  }
})

it('inherits profile permissions for reviews and supports explicit read-only reviews and tightening', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-review-'))
  await using f = await fixture(dir.path)
  const review = (prompt: string, options = {}) => f.client.call('agent_review', {
    operationId:randomUUID(), prompt, provider:'codex', cwd:f.cwd, ...options
  }, AbortSignal.timeout(8000))
  const writable = await review('write')
  await f.ready(writable.turn!)
  expect(await review('cross', { session_id:writable.session, read_only:true, run_id:'other' })).toMatchObject({state:'rejected'})
  const tighter = await review('tighten', { session_id:writable.session, read_only:true })
  expect(tighter.session).toBe(writable.session)
  for (const result of [tighter, await review('inspect', {read_only:true})]) {
    await vi.waitFor(async () => expect((await f.info(result.session!)).turns.at(-1)).toMatchObject({
      status:'ended', checkpoint:'none'
    }), wait)
  }
  expect(read(join(dir.path, 'log')).match(/"sandbox":"readOnly"/g)).toHaveLength(2)
}, 20000)

it('withdraws a queued message when the session stops', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-drop-'))
  await using f = await fixture(dir.path)
  const { sessionId } = await f.start('hold')
  await f.running(sessionId)
  const queued = await f.send({ kind:'continue', sessionId, prompt:'queued' })
  const events = f.client.subscribe({ turn_id:queued.turnId, consumer:'wait' }, AbortSignal.timeout(5000))
  const result = events.next()
  await f.send({ kind:'stop', target:{sessionId} })
  expect((await result).value).toMatchObject({ expired:true, reason:'withdrawn' })
  await events.return(undefined)
}, 10000)

it('edits, retracts and steers on Wire, then drains the FIFO on the original thread after capture', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-q-'))
  await using f = await fixture(dir.path)
  const first = await f.start('hold')
  const { sessionId, attemptId } = first
  const original = await f.running(sessionId)
  const queue = (prompt: string) => f.send({ kind: 'resume', sessionId, attemptId, prompt, mode: 'queue' })
  const a = await queue('wrong')
  const b = await queue('drop')
  const c = await queue('last')
  await f.send({ kind: 'queueEdit', sessionId, messageId: a.ref!, prompt: 'edited' })
  await f.send({ kind: 'queueEdit', sessionId, messageId: b.ref!, prompt: 'reject-steer' })
  const immediate = { kind:'queueSendNow', sessionId, messageId:b.ref! } as const
  expect((await f.run(immediate)).state).toBe('failed')
  expect((await f.info(sessionId)).queue.map(m=>m.prompt)).toEqual(['edited','reject-steer','last'])
  await f.send({kind:'queueEdit',sessionId,messageId:b.ref!,prompt:'release'})
  expect((await f.run(immediate)).state).toBe('completed')
  await f.ready(first.turnId)
  await f.ready(c.ref!)
  const current = await f.info(sessionId)
  expect(current.turns.map(t => t.input)).toEqual(['hold', 'edited', 'last'])
  expect(current.turns[0].steers?.[0].prompt).toBe('release')
  expect(current.providerSessionId).toBe(original.providerSessionId)
  expect(await f.item('diff/' + c.ref)).toContain('-edited\n+last')
  await mockExit()
  const claude = await f.start('hold', { execution: { routeId: 'claude' } })
  await f.running(claude.sessionId)
  expect((await f.release(claude)).state).toBe('completed')
  await f.ready(claude.turnId)
  expect((await f.info(claude.sessionId)).turns[0].outcome?.summary).toBe('coalesced')
}, 30000)

it('starts a second writer immediately by default, records and undoes each turn independently', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-writes-'))
  await using f = await fixture(dir.path)
  const a = await f.start('hold')
  await f.running(a.sessionId)
  const b = await f.start('hold')
  expect(b.state).toBe('started')
  await f.running(b.sessionId)
  for (const [i, { sessionId, attemptId }] of [a, b].entries()) {
    await f.run({ kind: 'resume', sessionId, attemptId, mode: 'steer', prompt: 'write ' + i + '.txt' })
  }
  const kept = read(join(f.cwd, '1.txt'))
  await Promise.all([f.release(a), f.release(b)])
  for (const [i, target] of [a, b].entries()) {
    const { changes } = await f.ready(target.turnId)
    expect(changes.files).toEqual([{ path: i + '.txt', additions: 1, deletions: 0 }])
    const diff = await f.item(changes.diffRef)
    expect(diff).toContain('+' + read(join(f.cwd, i + '.txt')))
    expect(diff).not.toContain((1 - i) + '.txt')
  }
  const undo = { kind: 'undo', sessionId: a.sessionId, turnId: a.turnId } as const
  const preview = await f.send(undo)
  expect(await f.progress(preview.ref!)).toMatchObject({ files: ['0.txt'] })
  expect((await f.run({ ...undo, previewRef: preview.ref })).state).toBe('completed')
  expect(existsSync(join(f.cwd, '0.txt'))).toBe(false)
  expect(read(join(f.cwd, '1.txt'))).toBe(kept)
}, 20000)

it('shows both writers the same file conflict even when the first has already finished', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-clash-'))
  await using f = await fixture(dir.path)
  const a = await f.start('hold', { label: '甲' })
  const b = await f.start('hold', { label: '乙' })
  for (const { sessionId } of [a, b]) await f.running(sessionId)
  for (const { sessionId, attemptId } of [a, b]) {
    await f.run({ kind: 'resume', sessionId, attemptId, mode: 'steer', prompt: 'write file' })
    if (sessionId === a.sessionId) {
      await f.release(a)
      await f.ready(a.turnId)
    }
  }
  await vi.waitFor(async () => expect((await f.info(b.sessionId)).turns[0].fileConflicts).toHaveLength(1), wait)
  for (const [own, other, title] of [[a, b, '乙'], [b, a, '甲']] as const) {
    const expected = [{ path: 'file', sessionId: other.sessionId, turnId: other.turnId, runId: 'r', title }]
    expect((await f.info(own.sessionId)).turns[0].fileConflicts).toEqual(expected)
    expect(JSON.parse(await f.item('changes/' + own.turnId)).fileConflicts).toEqual(expected)
  }
  const original = read(join(f.cwd, 'file'))
  await f.send({ kind: 'isolate', sessionId: b.sessionId, attemptId: b.attemptId, turnId: b.turnId })
  const moved = await f.running(b.sessionId)
  expect(moved.worktree?.project).toBe(f.cwd)
  expect(moved.turns[0].canUndo).toBe(true)
  expect(read(join(f.cwd, 'file'))).toBe(original)
  await f.release(b)
  await f.ready(moved.turns.at(-1)!.turnId)
}, 20000)

it('waits for a Clef commit before starting a new write in the repository', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-glock-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('first')
  await f.ready(turnId)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const commit = workspace.commitTurn
  using _pending = vi.spyOn(workspace, 'commitTurn').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return commit(...args)
  })
  const job = await f.send({ kind: 'turnGit', sessionId, turnId, git: { action: 'submit', branch: 'main', message: 'first' } })
  await entered.promise
  const next = await f.start('second')
  try {
    expect((await f.info(next.sessionId)).turns[0].status).toBe('starting')
    expect(read(join(f.cwd, 'file'))).toBe('first\n')
  } finally { release.resolve() }
  expect((await f.progress(job.ref!)).state).toBe('completed')
  await f.ready(next.turnId)
  expect(git(f.cwd, 'show', 'HEAD:file')).toBe('first')
  expect(read(join(f.cwd, 'file'))).toBe('second\n')
}, 20000)

it('leaves unreported concurrent changes in place unless explicitly selected', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-mixed-'))
  await using f = await fixture(dir.path)
  const a = await f.start('hold')
  const b = await f.start('hold')
  for (const { sessionId } of [a, b]) await f.running(sessionId)
  writeFileSync(join(f.cwd, 'file'), 'shell')
  for (const target of [a, b]) {
    await f.release(target)
    expect((await f.ready(target.turnId)).changes.files).toMatchObject([{ path: 'file', possible: true }])
  }
  for (const { sessionId, turnId } of [a, b]) {
    const undo = { kind: 'undo', sessionId, turnId } as const
    const preview = await f.send(undo)
    expect(await f.progress(preview.ref!)).toMatchObject({ files: [], possibleFiles: ['file'] })
    const includePossible = sessionId === b.sessionId ? ['file'] : undefined
    expect((await f.run({ ...undo, previewRef: preview.ref, includePossible })).state).toBe('completed')
    expect(read(join(f.cwd, 'file'))).toBe(includePossible ? 'initial\n' : 'shell')
  }
}, 20000)

it('detects edits after the preview and requires a conflict choice before overwriting', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-write-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('change')
  await f.ready(turnId)
  const undo = { kind: 'undo', sessionId, turnId } as const
  const preview = await f.send(undo)
  expect(await f.progress(preview.ref!)).toMatchObject({ conflicts: [] })
  writeFileSync(join(f.cwd, 'file'), 'independent edit\nchange\n')
  const apply = { ...undo, previewRef: preview.ref }
  expect(await f.run(apply)).toMatchObject({ state: 'failed', reason: 'file-conflict', conflicts: ['file'] })
  expect(read(join(f.cwd, 'file'))).toBe('independent edit\nchange\n')
  expect((await f.run({ ...apply, conflicts: [{ path: 'file', action: 'overwrite' }] })).state).toBe('completed')
  expect(read(join(f.cwd, 'file'))).toBe('initial\n')
}, 20000)

it('previews a file-only undo and rewinds files plus context from the selected turn', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-r-'))
  await using f = await fixture(dir.path)
  const one = await f.start('one')
  const { sessionId } = one
  await f.ready(one.turnId)
  const next = async (prompt: string) => {
    const { turnId } = await f.send({ kind: 'continue', sessionId, prompt })
    await f.ready(turnId!)
    return turnId!
  }
  const two = await next('two')
  const three = await next('three')
  const undo = { kind: 'undo', sessionId, turnId: three } as const
  const preview = await f.send(undo)
  expect(await f.progress(preview.ref!)).toMatchObject({ files: ['file'] })
  expect(read(join(f.cwd, 'file'))).toBe('three\n')
  expect((await f.run({ ...undo, previewRef: preview.ref })).state).toBe('completed')
  expect(read(join(f.cwd, 'file'))).toBe('two\n')
  const rewind = { kind: 'rewind', sessionId, turnId: two } as const
  const plan = await f.send(rewind)
  expect(await f.progress(plan.ref!)).toMatchObject({ turnIds: [two, three] })
  expect((await f.run({ ...rewind, previewRef: plan.ref })).state).toBe('completed')
  expect(read(join(f.cwd, 'file'))).toBe('one\n')
  expect((await f.info(sessionId)).turns.map(t => t.turnId)).toEqual([one.turnId])
  await next('after')
  expect(read(join(dir.path, 'log'))).toContain('"last":"native-' + one.turnId + '"')
}, 30000)

it('binds previews to file policy and permits conversation-only rewind after a file conflict', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-clash-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('change')
  await f.ready(turnId)
  const rewind = { kind: 'rewind', sessionId, turnId } as const
  const preview = await f.send(rewind)
  expect(await f.progress(preview.ref!)).toMatchObject({ files: ['file'] })
  const chat = { ...rewind, revertFiles: false }
  expect(await f.request({ ...chat, previewRef: preview.ref })).toMatchObject({ status: 'rejected', reason: 'stale-preview' })
  writeFileSync(join(f.cwd, 'file'), 'local edit')
  expect(await f.run(rewind)).toMatchObject({ state: 'completed', conflicts: ['file'] })
  expect((await f.info(sessionId)).turns).toHaveLength(1)
  const plan = await f.send(chat)
  expect(await f.progress(plan.ref!)).toMatchObject({ files: [], turnIds: [turnId] })
  expect((await f.run({ ...chat, previewRef: plan.ref })).state).toBe('completed')
  expect(read(join(f.cwd, 'file'))).toBe('local edit')
  expect((await f.info(sessionId)).turns).toEqual([])
}, 20000)

it('rewinds a pure conversation without a checkpoint and keeps undo file-only', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-chat-'))
  await using f = await fixture(dir.path)
  const review = await f.client.call('agent_review', {
    operationId: randomUUID(), prompt: '/status', provider: 'codex', cwd: f.cwd, read_only:true,
  }, AbortSignal.timeout(8000))
  const target = { sessionId: review.session!, turnId: review.turn! }
  await vi.waitFor(async () => expect((await f.info(target.sessionId)).turns[0]).toMatchObject({
    status: 'ended', checkpoint: 'none',
  }), wait)
  expect(await f.request({ kind: 'undo', ...target })).toMatchObject({ reason: 'checkpoint-unavailable' })
  const preview = await f.send({ kind: 'rewind', ...target })
  expect(await f.progress(preview.ref!)).toMatchObject({ files: [] })
  expect((await f.run({ kind: 'rewind', ...target, previewRef: preview.ref })).state).toBe('completed')
  expect((await f.info(target.sessionId)).turns).toEqual([])
}, 20000)

it('reports a failed checkpoint and regenerates it from its retained base', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-failed-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('one')
  await f.ready(turnId)
  using failure = vi.spyOn(workspace, 'checkpoint').mockRejectedValueOnce(new Error('capture failed'))
  const next = await f.send({ kind: 'continue', sessionId, prompt: 'two' })
  await vi.waitFor(async () => expect(JSON.parse(await f.item('changes/' + next.turnId)).checkpoint).toBe('failed'), wait)
  expect(failure).toHaveBeenCalledOnce()
  expect((await f.info(sessionId)).turns.at(-1)).toMatchObject({ checkpointError: 'capture failed', canRetryCheckpoint: true })
  const rewind = { kind: 'rewind', sessionId, turnId } as const
  expect(await f.request(rewind)).toMatchObject({ status: 'rejected', reason: 'checkpoint-unavailable' })
  expect(await f.run({ ...rewind, revertFiles: false })).toMatchObject({ files: [], turnIds: [turnId, next.turnId] })
  expect(read(join(f.cwd, 'file'))).toBe('two\n')
  await f.send({ kind: 'retryCheckpoint', sessionId, turnId: next.turnId! })
  expect((await f.ready(next.turnId!)).changes.files).toMatchObject([{ path: 'file' }])
  expect((await f.info(sessionId)).turns.at(-1)?.checkpointError).toBeUndefined()
}, 20000)

it('forks at a native turn, advertises handshake commands, waits for compaction completion', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-f-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('first', { execution: { routeId: 'responses', model: 'test' } })
  await f.ready(turnId)
  const second = await f.send({ kind: 'sessionCommand', sessionId, command: 'status', args: 'ok' })
  await f.ready(second.turnId!)
  expect((await f.info(sessionId)).capabilities.commands).toEqual(['status', 'compact'])
  expect(await f.request({ kind: 'sessionCommand', sessionId, command: 'absent' })).toMatchObject({ reason: 'unsupported-command' })
  const fork = await f.run({ kind: 'fork', sessionId, turnId })
  const child = await f.info(fork.sessionId!)
  expect(child.turns.map(t => t.input)).toEqual(['first'])
  expect(child.providerSessionId).not.toBe((await f.info(sessionId)).providerSessionId)
  const compact = await f.send({ kind: 'compact', sessionId: child.sessionId })
  await vi.waitFor(() => expect(existsSync(join(dir.path, 'compacting'))).toBe(true), wait)
  const requests = read(join(dir.path, 'log')).trim().split('\n').map(line => JSON.parse(line))
  expect(requests.find(r => r.method === 'thread/fork')).not.toHaveProperty('excludeTurns')
  expect(requests.find(r => r.method === 'thread/resume' && r.thread === child.providerSessionId)).toMatchObject({ excludeTurns: true })
  expect(JSON.parse(await f.item(compact.ref!))).toEqual({ state: 'pending' })
  writeFileSync(join(dir.path, 'finish-compact'), '')
  expect((await f.progress(compact.ref!)).state).toBe('completed')
  const continued = await f.send({ kind: 'continue', sessionId: child.sessionId, prompt: 'forked' })
  await f.ready(continued.turnId!)
  expect((await f.info(child.sessionId)).providerSessionId).toBe(child.providerSessionId)
}, 30000)

it('forks a Messages proxy at the assistant UUID and runs /compact on the child', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-msg-'))
  await mockExit()
  await using f = await fixture(dir.path)
  const source = await f.start('first', { execution: { routeId: 'messages', model: 'test' } })
  await f.ready(source.turnId)
  const { sessionId } = await f.run({ kind: 'fork', sessionId: source.sessionId, turnId: source.turnId })
  const first = await f.send({ kind: 'continue', sessionId: sessionId!, prompt: 'forked' })
  await f.ready(first.turnId!)
  expect((await f.info(sessionId!)).providerSessionId).toBe('child')
  expect((await f.info(source.sessionId)).providerSessionId).toBe('source')
  expect((await f.run({ kind: 'sessionCommand', sessionId: sessionId!, command: '/compact' })).state).toBe('completed')
}, 30000)

it('serializes a Git root, subdirectory and symlink without changing the execution directory', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-lock-'))
  await using f = await fixture(dir.path, true)
  const sub = join(f.cwd, 'sub')
  const link = join(dir.path, 'link')
  mkdirSync(sub)
  symlinkSync(sub, link)
  const first = await f.start('hold')
  await f.running(first.sessionId)
  const second = await f.start('sub', { projectId: sub })
  const third = await f.start('link', { projectId: link })
  expect([second.state, third.state]).toEqual(['queued', 'queued'])
  await f.release(first)
  await f.ready(third.turnId)
  expect(read(join(sub, 'file'))).toBe('link\n')
  expect((await f.info(third.sessionId)).workspaceId).toBe(link)
}, 15000)

it('serializes queued writers, isolates a queued writer and reuses its dirty checkout for retry', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-i-'))
  await using f = await fixture(dir.path, true)
  const first = await f.start('hold')
  await f.running(first.sessionId)
  const second = await f.start('second')
  const third = await f.start('third')
  const { sessionId, attemptId, state } = await f.start('hold-dirty')
  expect([second.state, third.state, state]).toEqual(['queued', 'queued', 'queued'])
  await f.send({ kind: 'isolate', sessionId, attemptId })
  const { workspaceId } = await f.running(sessionId)
  expect(workspaceId).not.toBe(f.cwd)
  await vi.waitFor(() => expect(read(join(workspaceId, 'dirty'))).toBe('preserved'), wait)
  const retry = await f.send({ kind: 'retry', attemptId })
  expect((await f.running(retry.sessionId!)).workspaceId).toBe(workspaceId)
  expect(read(join(workspaceId, 'dirty'))).toBe('preserved')
  await f.release({ sessionId: retry.sessionId!, attemptId: retry.attemptId! })
  expect((await f.ready(retry.turnId!, 'ready')).changes.files).toEqual([])
  await f.release(first)
  await f.ready(third.turnId)
  expect(await f.item('diff/' + third.turnId)).toContain('-second\n+third')
}, 30000)

it('sends the completed upstream result and changed files to the dependent task by default', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-up-'))
  await using f = await fixture(dir.path)
  const parent = await f.start('parent', { taskId: 'base', label: '准备' })
  await f.ready(parent.turnId)
  const child = await f.start('child', { dependsOn: ['base'] })
  await f.ready(child.turnId)
  expect(read(join(f.cwd, 'file'))).toBe('上游任务 · 准备 · base\ndone\n改动文件：file\n\nchild\n')
}, 30000)

it('reconciles a cherry-picked worktree on startup without a preview or checkout removal', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-merge-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('reapplied', { isolation: 'worktree' })
  await f.ready(turnId, 'ready')
  const tree = (await f.info(sessionId)).worktree!
  git(f.cwd, 'commit', '--allow-empty', '-qm', 'advance target')
  git(f.cwd, 'cherry-pick', tree.branch)
  git(f.cwd, 'switch', '-qc', 'other')
  writeFileSync(join(tree.path, 'local'), 'keep')
  await f.restart()
  await f.ready(turnId, 'merged')
  expect(read(join(tree.path, 'local'))).toBe('keep')
  expect(git(f.cwd, 'branch', '--show-current')).toBe('other')
}, 20000)

it('orders dependent previews, preserves a conflict and only removes a discarded checkout explicitly', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-m-'))
  await using f = await fixture(dir.path)
  const parent = await f.start('parent', { taskId: 'base', isolation: 'worktree' })
  await f.ready(parent.turnId, 'ready')
  const child = await f.start('child', { isolation: 'worktree', dependsOn: ['base'], includeUpstream: false })
  await f.ready(child.turnId, 'ready')
  const plan = await f.send({ kind: 'mergePlan', sessionId: child.sessionId })
  expect(JSON.parse(await f.item(plan.ref!)).map((row: SessionInfo) => row.sessionId)).toEqual([parent.sessionId, child.sessionId])
  const inspect = (sessionId: string, action: 'merge' | 'discard') =>
    ({ kind: 'worktree', action, sessionId, confirm: false } as const)
  expect(await f.request(inspect(child.sessionId, 'merge'))).toMatchObject({ reason: 'merge-dependency' })
  const decide = async (sessionId: string, action: 'merge' | 'discard') => {
    const body = inspect(sessionId, action)
    const { preview } = await f.send(body)
    const confirm = { ...body, preview, confirm: true }
    const result = await f.request(confirm, 'choose-' + sessionId)
    expect(result.status).toBe('pending')
    expect(await f.request(confirm, 'choose-' + sessionId)).toEqual(result)
    return ['merge-review', preview!.artifactId, preview!.targetHead, preview!.head].join('/')
  }
  await decide(parent.sessionId, 'merge')
  await f.ready(parent.turnId, 'merged')
  const conflict = await decide(child.sessionId, 'merge')
  await f.ready(child.turnId, 'conflict')
  expect(JSON.parse(await f.item(conflict)).conflicts).toEqual([{ path: 'file', patch: expect.stringContaining('-parent\n+child') }])
  expect(read(join(f.cwd, 'file'))).toContain('<<<<<<<')
  const tree = (await f.info(child.sessionId)).worktree!
  expect(git(f.cwd, 'rev-parse', 'MERGE_HEAD')).toBe(git(f.cwd, 'rev-parse', tree.branch))
  const other = await f.start('discard', { isolation: 'worktree' })
  await f.ready(other.turnId, 'ready')
  const extra = await f.send({ kind: 'continue', sessionId: other.sessionId, prompt: '/status' })
  expect((await f.ready(extra.turnId!, 'ready')).changes.files).toEqual([])
  const { preview } = await f.send(inspect(other.sessionId, 'merge'))
  expect(preview?.files).toEqual([{ path: 'file', additions: 1, deletions: 1 }])
  expect(JSON.parse(await f.item(['merge-review', preview!.artifactId, preview!.targetHead, preview!.head].join('/'))).patch).toContain('+discard')
  await decide(other.sessionId, 'discard')
  await f.ready(extra.turnId!, 'discarded')
  const worktree = (await f.info(other.sessionId)).worktree!
  const branchHead = git(f.cwd, 'rev-parse', worktree.branch)
  await f.send({ kind: 'archiveSession', sessionId: other.sessionId })
  expect(existsSync(worktree.path)).toBe(true)
  expect((await f.run({ kind: 'cleanupWorktree', sessionId: other.sessionId })).state).toBe('completed')
  expect(existsSync(worktree.path)).toBe(false)
  expect(git(f.cwd, 'rev-parse', worktree.branch)).toBe(branchHead)
  expect(await f.item('diff/' + other.turnId)).toContain('+discard')
  expect(read(join(f.cwd, 'file'))).toContain('<<<<<<<')
}, 30000)

it('generates on a fresh provider turn, commits only the captured patch and resumes a failed gh step after restart', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-g-'))
  await using f = await fixture(dir.path)
  const remote = join(dir.path, 'origin.git')
  git(f.cwd, 'init', '--bare', '-q', remote)
  git(f.cwd, 'remote', 'add', 'origin', remote)
  writeFileSync(join(f.cwd, 'staged'), 'pre-existing')
  git(f.cwd, 'add', 'staged')
  const { sessionId, turnId } = await f.start('commit')
  await f.ready(turnId)
  writeFileSync(join(f.cwd, 'file'), 'later\n')
  const target = { kind: 'turnGit', sessionId, turnId } as const
  expect(await f.run({ ...target, git: { action: 'prepare' } })).toMatchObject({
    branch: 'main', identityMissing: false, hasGh: true,
  })
  const message = await f.run({ ...target, git: { action: 'generate' } })
  expect(message.message).toBe('Add change')
  const log = read(join(dir.path, 'log'))
  expect(log.match(/"thread\/start"/g)).toHaveLength(2)
  expect(log).toContain('"model":"unit-model","sandbox":"readOnly"')
  const body = { ...target, git: { action: 'submit', branch: 'change', message: message.message!, pr: true } } as const
  const receipt = await f.send(body, 'submit')
  const failed = await f.progress(receipt.ref!)
  expect(failed).toMatchObject({ state: 'failed', failedStep: 'pr', pushed: true, branch: 'change' })
  expect(git(remote, 'rev-parse', 'refs/heads/change')).toBe(failed.hash)
  expect(git(f.cwd, 'show', 'HEAD:file')).toBe('commit')
  expect(read(join(f.cwd, 'file'))).toBe('later\n')
  expect(git(f.cwd, 'diff', '--cached', '--name-only')).toBe('staged')
  await f.restart()
  expect(await f.send(body, 'submit')).toEqual(receipt)
  writeFileSync(join(dir.path, 'retry'), '')
  const result = await f.run({ ...target, git: { action: 'retry' } })
  expect(result).toMatchObject({ state: 'completed', hash: failed.hash, prUrl: 'https://example.invalid/test/pull/42' })
  expect((await f.info(sessionId)).artifacts).toContainEqual(expect.objectContaining({ kind: 'pr', ref: result.prUrl }))
  expect(git(f.cwd, 'rev-list', '--count', 'main..change')).toBe('1')
}, 30000)

it('moves a projectless session, preserves its non-Git checkpoint and continues in the converted project', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-p-'))
  await using f = await fixture(dir.path)
  const { sessionId, turnId } = await f.start('scratch', { projectId: undefined })
  await f.ready(turnId)
  const before = await f.info(sessionId)
  expect(before.projectId).toBeUndefined()
  const path = join(dir.path, 'moved')
  const convert = { kind: 'convertProject', sessionId, name: '测试项目', path, initGit: true } as const
  const original = await f.send(convert, 'move')
  expect(await f.progress(original.ref!)).toMatchObject({ state: 'completed', projectId: path })
  expect(existsSync(before.workspaceId)).toBe(false)
  expect(read(join(path, 'file'))).toBe('scratch\n')
  await f.restart()
  expect(await f.send(convert, 'move')).toEqual(original)
  const after = await f.info(sessionId)
  expect(after).toMatchObject({ projectId: path, workspaceId: path, turns: before.turns })
  expect(await f.item('diff/' + turnId)).toContain('+scratch')
  await f.send({ kind: 'projectRename', projectId: path, name: '改名' })
  const list = async () => ProjectList.parse(JSON.parse(await f.item((await f.send({ kind: 'projectList' })).ref!)))
  expect(await list()).toContainEqual({ name: '改名', projectId: path })
  const continued = await f.send({ kind: 'continue', sessionId, prompt: 'moved' })
  await f.ready(continued.turnId!)
  expect(read(join(path, 'file'))).toBe('moved\n')
  expect(await f.run({ kind: 'rewind', sessionId, turnId })).toMatchObject({ state: 'completed', files: ['file'] })
  await f.send({ kind: 'projectRemove', projectId: path })
  expect(await list()).toEqual([])
  expect(existsSync(path)).toBe(true)
}, 30000)

it('switches a desktop chat on its next turn and isolates the new provider from the old thread', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-switch-'))
  await mockExit()
  await using f = await fixture(dir.path, false, 'desktop')
  const taskId = 'existing-chat'
  const first = await f.start('hold', {taskId})
  const { sessionId, attemptId } = first
  const previous = await f.running(sessionId)
  const dispatch = {kind:'dispatch', runId:'r', taskId, sessionId} as const
  const queued = await f.send({...dispatch, prompt:'same thread', execution:{routeId:'codex', model:'another-model'}})
  expect(queued.state).toBe('queued')
  expect((await f.info(sessionId)).queue).toEqual([{messageId: queued.turnId, prompt:'same thread'}])
  expect((await f.info(sessionId)).providerSessionId).toBe(previous.providerSessionId)
  expect(await f.request({kind:'queueSendNow', sessionId, messageId:queued.turnId!})).toMatchObject({status:'rejected'})
  await f.release(first)
  await f.ready(queued.turnId!)
  expect((await f.info(sessionId)).providerSessionId).toBe(previous.providerSessionId)
  expect(read(join(dir.path, 'log'))).toContain('"model":"another-model"')
  const switched = await f.send({...dispatch, prompt:'approved only', execution:{routeId:'messages',model:'unit-model'}})
  expect(switched).toMatchObject({sessionId, attemptId})
  await f.ready(switched.turnId!)
  const info = await f.info(sessionId)
  expect(info.turns.map(turn => turn.input)).toEqual(['hold','same thread','approved only'])
  expect(info.providerSessionId).toBe('source')
  const record = read(join(dir.path,'log')).split('\n').find(line => line.includes('"claude":'))!
  expect(JSON.parse(record).claude).toBe('approved only')
  expect(record).not.toContain(previous.providerSessionId!)
}, 25000)

it('switching providers clears only the selected chat’s quota pause', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-qs-'))
  await using f = await fixture(dir.path, false, 'desktop')
  const first = await f.start('quota', {taskId:'one'})
  await f.ready(first.turnId)
  const other = await f.start('quota')
  await f.ready(other.turnId)
  const task = {kind:'dispatch',runId:'r',taskId:'one',sessionId:first.sessionId} as const
  const queued = await f.send({kind:'resume',sessionId:first.sessionId,attemptId:first.attemptId,prompt:'queued'})
  expect(queued.state).toBe('queued')
  const switched = await f.send({...task, execution:{routeId:'responses',model:'unit-model'},prompt:'switch'})
  expect(switched.state).toBe('started')
  await f.ready(queued.turnId!)
  expect((await f.info(first.sessionId)).turns.map(t => t.input)).toEqual(['quota','switch','queued'])
  const peer = await f.send({kind:'resume',sessionId:other.sessionId,attemptId:other.attemptId,prompt:'later'})
  expect(peer.state).toBe('queued')
}, 15000)

it('persists capacity eviction after capture and permits conversation-only rewind after restart', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-evict-'))
  await using f = await fixture(dir.path)
  const started = await f.start('hold-dirty', { projectId: undefined })
  const { sessionId, turnId } = started
  await f.running(sessionId)
  const [shadow] = await workspace.shadowPaths(join(dir.path, 'data'))
  const legacy = join(shadow, 'legacy')
  writeFileSync(legacy, '')
  truncateSync(legacy, 513 * 1024 * 1024)
  await f.release(started)
  const failed = { checkpoint: 'failed', checkpointError: '检查点已按容量策略清理', canUndo: false, canRetryCheckpoint: false }
  await vi.waitFor(async () => expect((await f.info(sessionId)).turns[0]).toMatchObject(failed), wait)
  expect(existsSync(shadow)).toBe(false)
  await f.restart()
  expect((await f.info(sessionId)).turns[0]).toMatchObject(failed)
  expect(JSON.parse(await f.item('changes/' + turnId)).changes).toBeUndefined()
  for (const kind of ['undo', 'rewind'] as const) {
    expect(await f.request({ kind, sessionId, turnId })).toMatchObject({ reason: 'checkpoint-unavailable' })
  }
  const chat = { kind: 'rewind', sessionId, turnId, revertFiles: false } as const
  const preview = await f.send(chat)
  await f.progress(preview.ref!)
  expect(await f.run({ ...chat, previewRef: preview.ref })).toMatchObject({ state: 'completed', files: [] })
  expect((await f.info(sessionId)).turns).toEqual([])
}, 30000)
