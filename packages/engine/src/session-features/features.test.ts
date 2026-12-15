import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LocalEngine } from '@clef/client-runtime/local'
import { FeatureProgress, ProjectList, SessionInfo, type Command } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { afterEach, expect, it, vi } from 'vitest'
import * as projects from '../projects/index.ts'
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
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ workspaceConflictPolicy: queue ? 'queue' : undefined,
    providerPaths: { codex: driver, claude: join(root, 'claude') },
    customProviders: [{ id: 'responses', driver: 'codex', protocol: 'openai-responses', baseUrl },
      { id: 'messages', driver: 'claude', protocol: 'anthropic', baseUrl }] }))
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
    log({ method, thread, last: p.lastTurnId, cwd: process.cwd() })
    send({ id, result: { thread: { id: thread, turns: p.lastTurnId ? [{ id: p.lastTurnId }] : [] } } })
  }
  if (method === 'turn/start') {
    turn = 'native-' + p.clientUserMessageId
    const prompt = p.input[0].text
    log({ prompt, turn, thread, model: p.model, sandbox: p.sandboxPolicy.type })
    notify('turn/started', { turn: { id: turn } })
    if (prompt.startsWith('请根据')) return finish(prompt.includes('+commit') ? 'Add change' : 'Wrong patch')
    if (prompt === 'interrupt') return process.exit(0)
    if (prompt.startsWith('hold')) {
      if (prompt === 'hold-dirty') writeFileSync('dirty', 'preserved')
      return
    }
    if (!prompt.startsWith('/')) writeFileSync('file', prompt + '\\n')
    finish('done')
  }
  if (method === 'turn/steer') {
    if (p.input[0].text === 'reject-steer' || p.expectedTurnId !== turn || p.threadId !== thread) return send({ id, error: { message: 'wrong turn' } })
    send({ id, result: { turnId: turn } })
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
      projectId: cwd, execution: { routeId: 'codex', model: 'unit-model' }, isolation: queue ? 'auto' : 'shared', ...options })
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
    cwd, client, send, request, start, ready, running, release, item, info, progress, run,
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

it('resumes an interrupted turn past the old failure, including for a new consumer', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-resume-')
  await using f = await fixture(dir.path)
  const { sessionId, attemptId } = await f.start('interrupt')
  await vi.waitFor(async () => expect((await f.info(sessionId)).turns[0].status).toBe('interrupted'), wait)
  const receipt = await f.send({ kind: 'resume', sessionId, attemptId, prompt: 'again' })
  expect(receipt).toMatchObject({ runId: 'r', state: 'started', cursor: { stream: 'inbox', generation: 1, seq: 1 } })
  const events = f.client.subscribe({ consumer: 'new', run_id: receipt.runId, cursor: receipt.cursor }, AbortSignal.timeout(8000))
  try {
    expect((await events.next()).value?.delivery).toMatchObject({ kind: 'done', summary: 'done' })
  } finally {
    await events.return(undefined)
  }
  await f.ready(receipt.turnId!)
}, 15000)

it('keeps a concurrent rename when project creation commits', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-project-')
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

it('defaults reviews to read-only and checkpoints writable reviews before tightening', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-review-')
  await using f = await fixture(dir.path)
  const review = (prompt: string, options = {}) => f.client.call('agent_review', {
    operationId:randomUUID(), prompt, provider:'codex', cwd:f.cwd, ...options
  }, AbortSignal.timeout(8000))
  const writable = await review('write', { permission_mode:'full-access' })
  await f.ready(writable.turn!)
  expect(await review('cross', { session_id:writable.session, read_only:true, run_id:'other' })).toMatchObject({state:'rejected'})
  const tighter = await review('tighten', { session_id:writable.session, read_only:true })
  expect(tighter.session).toBe(writable.session)
  for (const result of [tighter, await review('default')]) {
    await vi.waitFor(async () => expect((await f.info(result.session!)).turns.at(-1)).toMatchObject({
      status:'ended', checkpoint:'none'
    }), wait)
  }
  expect(read(join(dir.path, 'log')).match(/"sandbox":"readOnly"/g)).toHaveLength(2)
}, 20000)

it('withdraws a queued message when the session stops', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-withdraw-')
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
  using dir = mkdtempDisposableSync('/tmp/cf-q-')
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
  const claude = await f.start('hold', { execution: { routeId: 'claude' } })
  await f.running(claude.sessionId)
  expect((await f.release(claude)).state).toBe('completed')
  await f.ready(claude.turnId)
  expect((await f.info(claude.sessionId)).turns[0].outcome?.summary).toBe('coalesced')
}, 30000)

it('previews a file-only undo and rewinds files plus context from the selected turn', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-r-')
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

it('forks at a native turn, advertises handshake commands, waits for compaction completion', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-f-')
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
  expect(JSON.parse(await f.item(compact.ref!))).toEqual({ state: 'pending' })
  writeFileSync(join(dir.path, 'finish-compact'), '')
  expect((await f.progress(compact.ref!)).state).toBe('completed')
  const continued = await f.send({ kind: 'continue', sessionId: child.sessionId, prompt: 'forked' })
  await f.ready(continued.turnId!)
  expect((await f.info(child.sessionId)).providerSessionId).toBe(child.providerSessionId)
}, 30000)

it('forks a Messages proxy at the assistant UUID and runs /compact on the child', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-messages-')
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
  using dir = mkdtempDisposableSync('/tmp/cf-lock-')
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
  using dir = mkdtempDisposableSync('/tmp/cf-i-')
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

it('orders dependent previews, preserves a conflict and only removes a discarded checkout explicitly', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-m-')
  await using f = await fixture(dir.path)
  const parent = await f.start('parent', { taskId: 'base', isolation: 'worktree' })
  await f.ready(parent.turnId, 'ready')
  const child = await f.start('child', { isolation: 'worktree', dependsOn: ['base'] })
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
  using dir = mkdtempDisposableSync('/tmp/cf-g-')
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
  using dir = mkdtempDisposableSync('/tmp/cf-p-')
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
  await f.send({ kind: 'projectRemove', projectId: path })
  expect(await list()).toEqual([])
  expect(existsSync(path)).toBe(true)
}, 30000)

it('switches a desktop chat on its next turn and isolates the new provider from the old thread', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-switch-')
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
