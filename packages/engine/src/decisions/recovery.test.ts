import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Decision, type DecisionKey } from '@clef/contracts'
import { decodeFrames, encodeFrame, startHost, type HostMessage } from '@clef/host'
import { ProcessRegistry } from '@clef/host/ownership'
import { initialState, transition, type Action } from '@clef/orchestrator'
import { openStore } from '@clef/store'
import { preview, type Worktree } from '@clef/workspace'
import { expect, it, vi } from 'vitest'
import { reconcile } from '../lifecycle/recovery.ts'
import { openLedger } from '../ledger.ts'
import { providerRequest } from './provider.ts'

it('settles queued dead sessions without starting them while reconciling', async () => {
  let state = initialState()
  for (const id of ['active', 'queued', 'next']) {
    state = transition(state, { type:'dispatch', operationId:id, sessionId:id, attemptId:id, turnId:id, taskId:id,
      runId:'run', name:id, input:id, workspaceId:'same' }, 1).state
  }
  state.sessions.queued.process = 'dead'
  await reconcile(state, async action => {
    const next = transition(state, { ...action, operationId:crypto.randomUUID() }, 2)
    expect(next.effects.filter(e => e.intent.kind === 'start')).toEqual([])
    state = next.state
    return true
  }, new Map(), new Map())
  expect(Object.values(state.turns).map(t => t.status)).toEqual(['interrupted', 'interrupted', 'interrupted'])
  expect(state.queue).toEqual([])
})

const ref = { attemptId: 'a', turnId: 'turn' }
const key: DecisionKey = { requestId: 'turn/0', attemptId: 'a', revision: 1 }
const question = { ...key, requestId: 'turn/"q1"' }
const childFrames = JSON.parse(readFileSync(new URL('../../../providers/test/fixtures/codex.json', import.meta.url),
  'utf8')).nativeSubagent.slice(4)

// Stop at the transaction boundary, before the previous engine has written the answer.
async function seed(root: string, host: string, mode: string, worktree?: Worktree) {
  const store = await openStore(root)
  let state = initialState()
  async function send(operationId: string, action: Action) {
    const next = transition(state, { ...action, operationId }, 100)
    state = next.state
    await store.commit({
      operationId, target: 's', content: action,
      events: next.events.map(event => ({ runId: 'r', sessionId: 's', parentId: null, type: event.type, payload: event })),
      outbox: next.effects.map(effect => ({ id: effect.effectId, payload: effect })),
      claimEffectId: action.type === 'sent' ? action.effectId : undefined,
      confirmEffectId: action.type === 'confirmed' ? action.effectId : undefined,
      deliveries: action.type === 'ask' ? [{ id: operationId, inbox: 'r', payload: {
        resultId: operationId, runId: 'r', seq: state.deliveries.length, ref: operationId, summary: action.request.prompt,
        payload: { kind: 'question', decision: operationId === 'approval' ? key : question },
      } }] : [],
    }, 'control')
    return next.effects[0]?.effectId
  }
  try {
    const routeId = mode === 'agy' || mode === 'pi' ? mode : 'codex'
    const start = await send('dispatch', {
      type: 'dispatch', ...ref, sessionId: 's', workspaceId: worktree?.path ?? root, worktree, name: 'provider', runId: 'r',
      taskId: 't', input: 'test', execution: { routeId },
    })
    await send('start', { type: 'sent', effectId: start })
    await send('running', { type: 'confirmed', effectId: start })
    if (worktree) {
      const snapshot = await preview(worktree, ref.turnId)
      const checkpoint = await send('finish', { type: 'finish', ...ref, checks: 'not-run', completed: true, summary: 'ok' })
      await send('capturing', { type: 'sent', effectId: checkpoint })
      await send('captured', { type: 'confirmed', effectId: checkpoint })
      await send('ready', { type: 'mergeReady', ...ref, preview: snapshot })
      if (mode === 'pending') return
      const merge = await send('merge', { type: 'decide', key: { ...key, requestId: 'worktree/turn' },
        by: { source: 'mac', name: 'cli' }, response: { kind: 'merge', preview: snapshot } })
      await send('applying', { type: 'sent', effectId: merge })
      if (mode === 'review') await send('lost', { type: 'unknown', effectId: merge })
      return
    }
    if (mode === 'running') return
    if (mode === 'stop') {
      const stop = await send('stop', { type: 'stop', sessionId: 's' })
      await send('stopping', { type: 'sent', effectId: stop })
      return
    }
    const event = { type: 'decision.requested', ...ref, turnId: 't1', revision: 1, sessionId: 's1' } as const
    if (mode === 'pi' || mode === 'agy') {
      const request = providerRequest(mode === 'pi'
        ? { ...event, kind: 'question', requestId: 'q1', method: 'confirm', questions: [{ id: 'q1', question: '继续？' }] }
        : { ...event, kind: 'approval', requestId: 0, tool: 'edit', input: {
          options: [{ kind: 'allow_once', optionId: 'original' }],
        } }, host, ref.turnId)
      await send(mode === 'pi' ? 'question' : 'approval', { type: 'ask', ...ref, request })
      return
    }
    await send('approval', { type: 'ask', ...ref, request: providerRequest({
      ...event, kind: 'approval', requestId: 0, tool: 'commandExecution', input: { command: 'echo hello' },
    }, host, ref.turnId) })
    const response = await send('choose', { type: 'decide', key,
      by: { source: 'main', name: 'mcp' }, response: { kind: 'approve', scope: 'once' } })
    if (mode === 'sent' || mode === 'written') await send('sending', { type: 'sent', effectId: response, inputSeq: 1 })
    await send('question', { type: 'ask', ...ref, request: providerRequest({
      ...event, kind: 'question', requestId: 'q1', questions: [{ id: 'color', question: '颜色' }],
    }, host, ref.turnId) })
  } finally {
    await store.close()
  }
}

async function handoff(root: string, path: string, mode: string) {
  const socket = createConnection(path)
  const frozen = Promise.withResolvers<number>()
  let pid: number
  socket.on('error', frozen.reject)
  socket.on('data', decodeFrames<HostMessage>(message => {
    const { generation } = message
    if (message.type === 'offer') socket.write(encodeFrame({ type: 'confirm', generation }))
    if (message.type === 'drained') {
      socket.write(encodeFrame({ type: 'spawn', generation, id: 'turn', mode: 'pipe', file: process.execPath,
        cwd: root, env: { HOME: root }, args: ['-e', `
          const send = value => console.log(JSON.stringify(value))
          if (${mode === 'gap'}) process.stdout.write(Buffer.alloc(6 * 1024 * 1024), () =>
            require('node:fs').writeFileSync('burst', 'done'))
          require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
            require('node:fs').appendFileSync('responses', line + '\\n')
            const { id } = JSON.parse(line)
            if (${mode === 'agy'}) return send({ id: 'prompt:t1', result: { stopReason: 'end_turn' } })
            if (${mode === 'pi'}) return send({ type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } })
            if (${mode === 'exit'}) process.exit(0)
            send({ method: 'serverRequest/resolved', params: { requestId: id } })
            if (id === 'q1') ${JSON.stringify(childFrames)}.forEach(send)
          })
        `] }))
    }
    if (message.type === 'spawned') {
      pid = message.pid
      if (mode === 'written') socket.write(encodeFrame({
        type: 'input', generation, id: 'turn', inputSeq: 1,
        data: Buffer.from('{"id":0,"result":{"decision":"accept"}}\n').toString('base64'),
      }))
      socket.write(encodeFrame({ type: 'freeze', generation }))
    }
    if (message.type === 'frozen') {
      socket.end()
      frozen.resolve(pid)
    }
    if (message.type === 'error') frozen.reject(new Error(message.reason))
  }))
  socket.write(encodeFrame({ type: 'claim' }))
  return frozen.promise
}

it.each(['unclaimed', 'sent', 'written', 'exit'])('recovers a live host and reconciles %s without relaunching', async mode => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-recover-'))
  const root = dir.path
  const host = await startHost(root)
  const registry = new ProcessRegistry('decision-' + mode)
  const data = join(root, 'data')
  try {
    registry.registerDetached(await handoff(root, host.path, mode))
    await seed(data, host.path, mode)
    const ledger = await openLedger(data)
    const detail = (ref: string) => Decision.parse(JSON.parse(String(ledger.item(ref)))).state
    const guard = AbortSignal.timeout(7000)
    function until(ready: () => boolean) {
      return new Promise<void>((resolve, reject) => {
        guard.throwIfAborted()
        guard.addEventListener('abort', () => reject(guard.reason), { once: true })
        function update() {
          if (!ready()) return
          ledger.listeners.delete(update)
          resolve()
        }
        ledger.listeners.add(update)
        update()
      })
    }
    try {
      if (mode === 'exit') {
        await until(() => detail('approval').status === 'void')
        for (const ref of ['approval', 'question']) {
          expect(detail(ref)).toMatchObject({ status: 'void', reason: 'provider-exited' })
        }
        expect(ledger.counts().needsYou).toBe(0)
      } else {
        await until(() => detail('approval').status === 'delivered')
        expect(ledger.counts().needsYou).toBe(1)
        expect(detail('question')).toEqual({ status: 'pending' })
        const reply = await ledger.serial(() => ledger.command({
          type: 'command', operationId: 'reply', body: {
            kind: 'answer', decision: question, answer: { kind: 'reply', text: '绿' },
          },
        }))
        expect(reply).toMatchObject({ result: { status: 'accepted' } })
        await until(() => ledger.view('run/r', 2).length === 1)
        expect(ledger.item('report/turn')).toBe('parent')
        expect(ledger.desktopState().turns.turn).toMatchObject({ nativeId: 't1' })
        expect(detail('question').status).toBe('delivered')
        const lines = readFileSync(join(root, 'responses'), 'utf8').trim().split('\n')
        expect(lines.map(line => JSON.parse(line))).toEqual([
          { id: 0, result: { decision: 'accept' } },
          { id: 'q1', result: { answers: { color: { answers: ['绿'] } } } },
        ])
      }
    } finally {
      await ledger.close()
    }
  } finally {
    await host.close()
    const report = registry.sample()
    console.log(JSON.stringify(report))
    expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
  }
}, 10000)

async function mergeFixture(root: string, mode: string) {
  const data = join(root, 'data')
  const project = join(root, 'project')
  const path = join(root, 'tree')
  mkdirSync(project)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@localhost',
    ...args], { cwd: project, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('commit', '--allow-empty', '-qm', 'base')
  git('worktree', 'add', '-q', '-b', 'source', path)
  git('-C', path, 'commit', '--allow-empty', '-qm', 'source')
  git('commit', '--allow-empty', '-qm', 'target')
  await seed(data, '', mode, { project, path, branch: 'source' })
  return { data, git }
}

it('retires a pending request after an external merge while the engine stays open', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-live-'))
  const { data, git } = await mergeFixture(dir.path, 'pending')
  let tick: (() => void) | undefined
  const ledger = await openLedger(data, undefined, { clock: {
    now: Date.now,
    schedule(ms, action) {
      if (ms === 30000) {
        tick = action
        return () => { tick = undefined }
      }
      const timer = setTimeout(action, ms)
      return () => clearTimeout(timer)
    },
  } })
  try {
    await vi.waitFor(() => expect(tick).toBeDefined())
    expect(ledger.counts().needsYou).toBe(1)
    git('merge', '--no-edit', 'source')
    const head = git('rev-parse', 'HEAD')
    tick!()
    await vi.waitFor(() => expect(ledger.counts().needsYou).toBe(0))
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(Object.values(ledger.desktopState().decisions)[0]).toMatchObject({ status: 'void', reason: 'merged-externally' })
    const decision = { ...key, requestId: 'worktree/turn' }
    expect(await ledger.query({ type: 'agent.query', requestId: 'check', query: { kind: 'worktree', decision } }))
      .toMatchObject({ state: 'merged' })
  } finally {
    await ledger.close()
  }
})

it.each(['merged', 'review'])('checks Git before settling a claimed merge as %s', async mode => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-git-'))
  const { data, git } = await mergeFixture(dir.path, mode)
  if (mode === 'merged') git('merge', '--no-edit', 'source')
  const head = git('rev-parse', 'HEAD')
  const ledger = await openLedger(data)
  try {
    await vi.waitFor(() => expect(ledger.desktopState().effects['["merge",0]'].status).toBe('confirmed'))
    expect(git('rev-parse', 'HEAD')).toBe(head)
    const state = ledger.desktopState()
    expect(state.turns.turn.merge).toBe(mode === 'merged' ? 'merged' : 'ready')
    expect(ledger.counts().needsYou).toBe(mode === 'merged' ? 0 : 1)
    if (mode === 'review') expect(Object.values(state.decisions)[0]).toMatchObject({ status: 'void', reason: 'review' })
  } finally {
    await ledger.close()
  }
})

it.each(['running', 'stop', 'gap', 'agy', 'pi'])('reconciles %s on the original host before allowing new work', async mode => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-own-'))
  const root = dir.path
  const data = join(root, 'data')
  const directory = join(data, 'cn-test')
  mkdirSync(directory, { recursive: true })
  const host = await startHost(directory)
  const registry = new ProcessRegistry('recover-' + mode)
  try {
    registry.registerGroup(await handoff(root, host.path, mode))
    if (mode === 'gap') await vi.waitFor(() => expect(readFileSync(join(root, 'burst'), 'utf8')).toBe('done'))
    await seed(data, host.path, mode)
    const ledger = await openLedger(data)
    try {
      if (mode === 'agy' || mode === 'pi') {
        const answer = mode === 'agy' ? { kind: 'approve', scope: 'once' } as const : { kind: 'reply', text: '是' } as const
        await ledger.serial(() => ledger.command({ type: 'command', operationId: 'reply',
          body: { kind: 'answer', decision: mode === 'agy' ? key : question, answer } }))
        await vi.waitFor(() => expect(ledger.desktopState().turns.turn.outcome?.work).toBe(mode === 'agy' ? 'unknown' : 'succeeded'))
        const lines = readFileSync(join(root, 'responses'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
        expect(lines).toEqual(mode === 'agy'
          ? [{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'original' } } }]
          : [{ type: 'extension_ui_response', id: 'q1', confirmed: true }])
      } else {
        expect(registry.sample()).toMatchObject({ residualProcesses: 0, unknown: [] })
        if (mode === 'stop') {
          await vi.waitFor(() => expect(ledger.desktopState().effects['["stop",0]'].status).toBe('confirmed'))
          expect(ledger.desktopState().sessions.s.process).toBe('dead')
        } else {
          expect(ledger.desktopState().turns.turn).toMatchObject({ status: 'interrupted',
            interruptionReason: mode === 'gap' ? 'incomplete-provider-output' : 'review' })
          expect(ledger.counts().needsYou).toBe(0)
        }
      }
    } finally {
      await ledger.close()
    }
  } finally {
    await host.close()
    expect(await registry.cleanup()).toMatchObject({ residualProcesses: 0, unknown: [] })
  }
}, 10000)
