import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { SNAPSHOT_PAGE_SIZE, WireFrame, type Cursor, type NativeAgent, type Subscription } from '@clef/contracts'
import { initialState, transition, type Action, type Event } from '@clef/orchestrator'
import { OutputStore } from '@clef/output'
import { cachePath, openStore } from '@clef/store'
import { connectUnix, localHost, localVersions, taskLabel, versions } from '@clef/wire'
import { expect, it } from 'vitest'
import { deliverable } from '../commands/queries.ts'
import { openLedger } from '../ledger.ts'
import { startEngine } from '../server.ts'
import { projectionKey } from '../session-features/state.ts'
import { displayTopic, projections } from './index.ts'
import { ProviderOutput } from './provider.ts'
import { ProjectionStream } from './stream.ts'

it('chooses a readable title without exposing upload paths or provider event identifiers', () => {
  for (const technical of [
    '附件 · /private/tmp/1.png', '/root/my-relay', '~/Library/Application Support/Clef',
    'call_34d3f5f55527438', 'DEBUG task 12', '913de66c-2514-4775-a207-dd20e7606011', '用户已在 Clef 中指定了子会话'
  ]) {
    expect(displayTopic(technical)).toBeUndefined()
    expect(displayTopic(technical + '\n  核对   会话界面  \n其他内容')).toBe('核对 会话界面')
  }
  expect(displayTopic('🎹'.repeat(54))).toBe('🎹'.repeat(48))
})

function subscription(stream: string, cursor?: Cursor): Subscription {
  return { subscriptionId: 'desktop', cursor: cursor ?? { stream, host: localHost, generation: 0, seq: 0 } }
}

it('pins pages at a watermark and resumes only after the last contiguous cursor', () => {
  const stream = new ProjectionStream()
  const frames: WireFrame[] = []
  const push = (frame: WireFrame) => frames.push(WireFrame.parse(frame))
  const publish = (n: number) => stream.publish('run/' + n, {
    kind: 'run', value: { runId: String(n), title: '任务', status: 'active' },
  })
  for (let i = 0; i <= SNAPSHOT_PAGE_SIZE; i++) publish(i)
  const watch = stream.watch(subscription('overview'), push)
  const first = frames[0]
  if (first.type !== 'snapshot' || !first.next) throw Error('Missing snapshot page')
  publish(0)
  expect(frames).toHaveLength(1)
  watch.next({ type: 'snapshot.next', subscriptionId: 'desktop', watermark: first.watermark, after: first.next })
  expect(frames[1]).toMatchObject({ type: 'snapshot', watermark: first.watermark, next: null })
  expect(frames[2]).toMatchObject({ type: 'event', cursor: { seq: first.watermark.seq + 1 } })
  watch.close()
  publish(1)
  expect(frames).toHaveLength(3)
  const resumed = stream.watch(subscription('overview', first.watermark), push)
  expect(frames.slice(3).map(frame => frame.type)).toEqual(['event', 'event'])
  resumed.close()
})

it('keeps subscription receipts on the connection and leaves SQLite unchanged', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-sub-'))
  const engine = await startEngine(root.path)
  const incoming = new PassThrough({ objectMode: true })
  const wire = await connectUnix(engine.desktopPath, { onMessage: item => { incoming.write(WireFrame.parse(item)) } })
  const stream = incoming[Symbol.asyncIterator]()
  const next = async () => (await stream.next()).value
  try {
    const impersonator = await connectUnix(engine.path, { onMessage() { throw Error('desktop accepted on CLI socket') } })
    impersonator.send({ type: 'hello', versions: localVersions, client: 'desktop' })
    await impersonator.closed
    const unsigned = await connectUnix(engine.desktopPath, { onMessage() { throw Error('relay before hello') } })
    unsigned.send({ type:'relay.watch' })
    await unsigned.closed
    wire.send({ type: 'hello', versions, client: 'desktop' })
    expect(await next()).toMatchObject({ type: 'welcome' })
    const sub = subscription('overview')
    wire.send({ type: 'command', operationId: 'sub', body: { kind: 'subscribe', ...sub } })
    const receipt = await next()
    expect(receipt).toMatchObject({ result: { status: 'accepted', subscriptionId: sub.subscriptionId } })
    expect(await next()).toMatchObject({ type: 'snapshot' })
    wire.send({ type: 'receipt.get', operationId: 'sub' })
    expect(await next()).toEqual(receipt)
    const body = { kind: 'unsubscribe', subscriptionId: sub.subscriptionId } as const
    wire.send({ type: 'command', operationId: 'sub', body })
    expect(await next()).toMatchObject({ type: 'receipt.error', code: 'conflict' })
    wire.send({ type: 'command', operationId: 'unsub', body })
    expect(await next()).toMatchObject({ result: { status: 'accepted' } })
  } finally {
    wire.close()
    await engine.close()
  }
  const store = await openStore(root.path)
  try {
    for (const id of ['sub', 'unsub']) expect(await store.receipt(JSON.stringify(['mac', 'desktop', id]))).toBeNull()
  } finally { await store.close() }
})

it('projects the execution window in milliseconds and freezes it before checkpointing', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-projection-'))
  const store = await openStore(root.path)
  let state = initialState()
  const hub = projections(store, root.path, () => state)
  const frames: WireFrame[] = []
  const watch = await hub.watch(subscription('overview'), frame => frames.push(WireFrame.parse(frame)))
  const start = 1796876523863
  const events: Event[] = []
  function apply(action: Action, at: number) {
    const next = transition(state, { ...action, operationId: String(at) }, at)
    events.push(...next.events)
    state = next.state
    for (const event of next.events) hub.append(event, state)
    return next.effects[0]?.effectId
  }
  const ref = { attemptId: 'a', turnId: 't' }
  try {
    const effectId = apply({ ...ref, type: 'dispatch', runId: 'run', taskId: 'task', sessionId: 's',
      name: '回放', execution: { routeId: 'codex' }, workspaceId: root.path, input: 'go' }, start - 2)!
    apply({ type: 'sent', effectId }, start - 1)
    apply({ type: 'confirmed', effectId }, start)
    expect(frames.at(-1)).toMatchObject({ type: 'event', projection: { item: { kind: 'sessionSummary',
      value: { state: 'running', startedAt: start, providerEndedAt: undefined } } } })
    const effect = state.effects[effectId]
    const retry = '正在重试 3/10 · 服务器错误（HTTP 526）'
    hub.output.retry('t', retry)
    expect(hub.sessionSummary('s')?.activity).toBe(retry)
    await hub.output.message(effect, { ...ref, sessionId: 's', type: 'message.delta', messageId: 'm', blockId: 'b',
      version: 1, kind: 'text', text: 'ok' })
    expect(hub.sessionSummary('s')?.activity).not.toBe(retry)
    hub.output.retry('t', retry)
    await hub.output.command(effect, { method: 'item/started', params: { item: { type: 'commandExecution' } } })
    expect(frames.at(-1)).toMatchObject({ projection: { item: { value: { activity: 'commandExecution' } } } })
    await hub.output.command(effect, { method: 'item/completed', params: { item: {
      type: 'commandExecution', status: 'failed', exitCode: 1
    } } })
    expect(hub.sessionSummary('s')).toMatchObject({ state: 'running', activity: undefined, failure: undefined })
    hub.output.retry('t', retry)
    const checkpoint = apply({ ...ref, type: 'finish', completed: true, checks: 'failed', summary: 'ok' }, start + 37)!
    expect(hub.sessionSummary('s')?.activity).toBeUndefined()
    apply({ type: 'sent', effectId: checkpoint }, start + 40)
    apply({ type: 'confirmed', effectId: checkpoint }, start + 2000)
    expect(frames.at(-1)).toMatchObject({ type: 'event', projection: { item: { kind: 'sessionSummary',
      value: { state: 'completed', checks: 'failed', failure: undefined, updatedAt: start + 2000,
        checkpoint: 'committed', startedAt: start, providerEndedAt: start + 37 } } } })
    await store.commit({ operationId: 'save', target: 's', content: {},
      projections: events.map(state => ({ key: projectionKey(state), state })),
      events: events.map(payload => ({ runId: 'run', sessionId: 's', parentId: null, type: payload.type, payload })) })
  } finally {
    watch.close()
    await store.close()
  }
  const ledger = await openLedger(root.path)
  try {
    expect(ledger.desktop.sessionSummary('s')).toMatchObject({ state: 'completed', checks: 'failed', failure: undefined })
    expect(ledger.desktopState().turns.t.outcome?.summary).toBe('ok')
  } finally { await ledger.close() }
})

it('only projects a pending merge for a live worktree decision with an existing checkout', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-merge-'))
  const store = await openStore(root.path)
  const path = join(root.path, 'tree')
  mkdirSync(path)
  writeFileSync(join(path, '.git'), 'gitdir: project')
  let state = initialState()
  const hub = projections(store, root.path, () => state)
  const overview: WireFrame[] = []
  const detail: WireFrame[] = []
  let now = 0
  function apply(action: Action) {
    const next = transition(state, { ...action, operationId: String(++now) }, now)
    state = next.state
    for (const event of next.events) hub.append(event, state)
    return next.effects[0]?.effectId
  }
  try {
    const ref = { attemptId: 'a', turnId: 't' }
    const start = apply({ ...ref, type: 'dispatch', taskId: 'task', sessionId: 's', runId: 'r',
      name: 'child', execution: { routeId: 'codex' }, input: 'go', workspaceId: path,
      worktree: { path, project: root.path, branch: 'child' } })
    apply({ type: 'sent', effectId: start })
    apply({ type: 'confirmed', effectId: start })
    const checkpoint = apply({ ...ref, type: 'finish', completed: true, checks: 'passed', summary: 'done' })
    apply({ type: 'sent', effectId: checkpoint })
    apply({ type: 'confirmed', effectId: checkpoint, skipped: ['.env'] })
    const activityAt = hub.sessionSummary('s')!.updatedAt
    expect(activityAt).toBe(now)
    const summary = await hub.watch(subscription('overview'), frame => overview.push(frame))
    const session = await hub.watch(subscription('session/s'), frame => detail.push(frame))
    apply({ ...ref, type: 'mergeReady', preview: { artifactId: 't', branch: 'child', head: '1', targetBranch: 'main', targetHead: '2' } })
    const ready = state
    expect(Object.values(ready.decisions)[0].request.prompt).toContain('.env')
    const question = ready.deliveries.at(-1)!
    expect(deliverable(ready, question, undefined)).toBe(true)
    expect(overview.at(-1)).toMatchObject({ projection: { item: { value: { merge: 'ready', pending: 1 } } } })
    expect(hub.sessionSummary('s')?.updatedAt).toBe(activityAt)
    apply({ type: 'stop', sessionId: 's' })
    expect(state.turns.t.merge).toBe('ready')
    expect(deliverable(state, question, undefined)).toBe(false)
    expect(overview.at(-1)).toMatchObject({ projection: { item: { value: { merge: 'unavailable', pending: 0 } } } })
    expect(hub.sessionSummary('s')?.updatedAt).toBe(activityAt)
    expect(detail.at(-1)).toMatchObject({ projection: { item: { kind: 'sessionTurn', value: { merge: 'unavailable' } } } })
    summary.close()
    session.close()
    rmSync(path, { recursive: true })
    const restored = projections(store, root.path, () => ready)
    restored.restore(ready)
    expect(deliverable(ready, question, undefined)).toBe(false)
    const watch = await restored.watch(subscription('overview'), frame => overview.push(frame))
    expect(overview.at(-1)).toMatchObject({ items: [{ item: { value: { merge: 'unavailable', pending: 0 } } }] })
    watch.close()
  } finally { await store.close() }
})

it('keeps completed runs when a session is reused and replays native agents on their own stream', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-tree-'))
  const store = await openStore(root.path)
  let state = initialState()
  const hub = projections(store, root.path, () => state)
  let now = 0
  function apply(action: Action) {
    const next = transition(state, { ...action, operationId: String(++now) }, now)
    state = next.state
    for (const event of next.events) hub.append(event, state)
    return next.effects[0]?.effectId
  }
  const first = { attemptId: 'a', turnId: 't' }
  const task = { type: 'dispatch', sessionId: 's', execution: { routeId: 'codex' }, workspaceId: root.path,
    name: taskLabel({ title: '导出', master_session_id: 'm', master_source: 'CLI' })!, input: 'go' } as const
  try {
    const effectId = apply({ ...task, ...first, taskId: 'first', runId: 'r1', runTitle: '预览' })!
    apply({ type: 'sent', effectId })
    apply({ type: 'confirmed', effectId })
    await hub.output.agent('t', { ...first, sessionId: 's', type: 'subagent', id: 'native', title: '检查', status: 'started' })
    apply({ ...first, type: 'finish', completed: true, checks: 'passed', summary: 'ok' })
    state = { ...state, sessions: {} }
    apply({ ...task, taskId: 'second', runId: 'r2', runTitle: '修复', attemptId: 'b', turnId: 'next' })
    const frames: WireFrame[] = []
    const push = (frame: WireFrame) => frames.push(WireFrame.parse(frame))
    const overview = await hub.watch(subscription('overview'), push)
    expect(frames[0]).toMatchObject({ type: 'snapshot', items: [
      { item: { kind: 'orchestrationRun', value: { masterSessionId: 'm', source: 'CLI', run: 'r1', title: '预览', completed: 1, total: 1 } } },
      { item: { kind: 'sessionSummary', value: { run: 'r1', session: 's', reused: true, agentCount: 1 } } },
      { item: { kind: 'orchestrationRun', value: { run: 'r2', title: '修复', completed: 0, total: 1 } } },
      { item: { kind: 'sessionSummary', value: { run: 'r2', session: 's' } } },
    ] })
    overview.close()
    const restored = projections(store, root.path, () => state)
    restored.restore(state, (await store.recovery()).nativeAgents as NativeAgent[])
    const agents = await restored.watch(subscription('agents/t'), push)
    expect(frames[1]).toMatchObject({ type: 'snapshot', items: [
      { item: { kind: 'nativeAgent', value: { agentId: 'native', title: '检查', state: 'completed' } } },
    ] })
    agents.close()
  } finally { await store.close() }
})

it('replays committed blocks, workspace and command byte offsets from the isolated journal', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-projection-'))
  const store = await openStore(root.path)
  const sessionId = 'session'
  const runId = 'run'
  const dispatched = transition(initialState(), {
    type: 'dispatch', operationId: 'start', runId, sessionId, name: '回放', execution: { routeId: 'codex', model: 'gpt-5' },
    taskId: 'task', turnId: 'turn', attemptId: 'attempt', input: 'stream', workspaceId: root.path
  }, 100)
  const hub = projections(store, root.path, () => dispatched.state)
  const frames: WireFrame[] = []
  const push = (frame: WireFrame) => frames.push(WireFrame.parse(frame))
  const sub = subscription('session/' + sessionId)
  const effect = Object.values(dispatched.state.effects)[0]
  const stdout = execFileSync('/usr/bin/printf', ['你好，终端']).toString()
  try {
    await store.commit({ operationId: 'start', target: sessionId, content: {},
      projections: dispatched.events.map(state => ({ key: projectionKey(state), state })),
      events: dispatched.events.map(payload => ({ runId, sessionId, parentId: null, type: payload.type, payload })) }, 'control')
    for (const event of dispatched.events) hub.append(event, dispatched.state)
    const live = await hub.watch(sub, push)
    const message = { sessionId: 'native', turnId: 't1', attemptId: 'attempt', messageId: 'm1', blockId: 'b1',
      version: 1, text: '你好', kind: 'text' } as const
    await hub.output.message(effect, { ...message, type: 'message.delta' })
    expect(frames.at(-1)).toMatchObject({ type: 'block', block: { sessionId, turnId: 'turn', mode: 'delta' } })
    live.close()
    const resumed = await hub.watch(sub, push)
    expect(frames.at(-1)).toMatchObject({ type: 'block', block: { text: '你好', mode: 'replace' } })
    await hub.output.message(effect, { ...message, version: 2, type: 'message.final' })
    await hub.output.command(effect, { method: 'item/commandExecution/outputDelta',
      params: { itemId: 'cmd', delta: stdout.slice(0, 2) } })
    expect(frames.at(-1)).toMatchObject({ type: 'output', offset: 0, data: Buffer.from('你好').toString('base64') })
    resumed.close()
    const before = frames.length
    const completed = { method: 'item/completed',
      params: { item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: stdout } } }
    const raw = new OutputStore(join(root.path, 'outputs'), 1)
    await raw.open(effect.turnId)
    await raw.append(effect.turnId, Buffer.from(JSON.stringify(completed) + '\n'))
    await raw.close(effect.turnId)
    await hub.output.command(effect, completed)
    expect(frames).toHaveLength(before)
    const recovery = await store.recovery()
    expect(recovery.watermark).toBe(dispatched.events.length)
    expect(recovery.tail).toEqual([])
    expect(recovery.projections.filter(e => (e as { type: string }).type === 'turnChanged')).toHaveLength(1)
  } finally {
    await hub.output.finish(effect)
    await store.close()
  }
  const last = frames.at(-1)
  if (last?.type !== 'output') throw Error('Missing command output')
  const replay = cachePath(root.path, { kind: 'replay', id: 'command/' + last.commandId })
  expect(existsSync(replay)).toBe(true)
  const ledger = await openLedger(root.path)
  try {
    expect(existsSync(replay)).toBe(false)
    expect(ledger.desktop.owns(sessionId, last.commandId)).toBeFalsy()
    const overview = await ledger.desktop.watch(subscription('overview'), push)
    overview.close()
    expect(frames.at(-1)).toMatchObject({ type: 'snapshot', items: [{ item: { kind: 'sessionSummary',
      value: { run: runId, projectId: root.path, provider: 'codex', model: 'gpt-5', state: 'unknown' } } }] })
    for (const target of [{ runId }, { sessionId }, { attemptId: effect.attemptId }]) {
      const query = { kind: 'view', ...target } as const
      const page = await ledger.query({ type: 'agent.query', requestId: 'first', query })
      expect(page.events?.map(e => e.state)).toEqual(['queued', 'starting', 'interrupted', 'failed'])
      const next = await ledger.query({ type: 'agent.query', requestId: 'next', query: { ...query, cursor: page.cursor } })
      expect(next.events).toEqual([])
    }
    const detail = await ledger.desktop.watch(sub, push)
    detail.close()
    const frame = frames.at(-1)
    if (frame?.type !== 'snapshot') throw Error('Missing recovered snapshot')
    expect(frame.items.map(p => p.item.kind)).toEqual(['sessionTurn', 'block', 'artifact'])
    expect(ledger.desktop.owns(sessionId, last.commandId)).toBe(true)
    const page = await ledger.desktop.output.page({ type: 'output.get', requestId: 'read',
      commandId: last.commandId, offset: Buffer.byteLength('你好'), maxBytes: 1024 })
    expect(Buffer.from(page.data, 'base64').toString()).toBe('，终端')
    expect(page.nextOffset).toBeNull()
  } finally {
    await ledger.close()
  }
})

it('batches ordinary output projections in the same 16 ms window', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-output-'))
  const store = await openStore(root.path)
  const { state } = transition(initialState(), {
    type: 'dispatch', operationId: 'start', runId: 'r', sessionId: 's', name: 'batch',
    taskId: 'task', turnId: 'turn', attemptId: 'attempt', input: 'stream', workspaceId: root.path,
  }, 100)
  const hub = projections(store, root.path, () => state)
  const effect = Object.values(state.effects)[0]
  try {
    const writes = ['one', 'two'].map(blockId => hub.output.message(effect, {
      sessionId: 's', turnId: 'turn', attemptId: 'attempt', messageId: 'm', blockId,
      version: 1, text: blockId, kind: 'text', type: 'message.final',
    }))
    expect(store.metrics().queueLength).toBe(2)
    await Promise.all(writes)
    expect(store.metrics().transactions).toBe(1)
  } finally { await store.close() }
})

it('opens recent turns first, expands by stable turn IDs and preserves the complete subscription for other readers', () => {
  const stream = new ProjectionStream()
  const add = (i: number) => {
    const turnId = 't' + i
    stream.publish('turn/' + turnId, { kind: 'sessionTurn', value: { sessionId: 's', attemptId: 'a',
      turnId, progress: ['completed'], checkpoint: 'none', merge: 'unavailable' } })
    stream.publish('body/' + turnId, { kind: 'block', value: { turnId, sessionId: 's', messageId: 'm',
      blockId: 'b', version: 1, kind: 'text', mode: 'final', text: 'reply ' + turnId } })
    stream.publish('out/' + turnId, { kind: 'artifact', value: { turnId, attemptId: 'a', artifactId: 'o' + i,
      kind: 'output', ref: 'log-' + i } })
  }
  for (let i = 1; i <= 26; i++) add(i)
  const read = (history?: { from?: string }) => {
    const frames: WireFrame[] = []
    stream.watch({ ...subscription('session/s'), history }, frame => frames.push(WireFrame.parse(frame))).close()
    const first = frames[0]
    if (first.type !== 'snapshot') throw Error('expected snapshot')
    return { earlier: first.earlier, size: first.items.length,
      first: first.items.find(p => p.item.kind === 'sessionTurn')?.item.value,
      last: first.items.findLast(p => p.item.kind === 'sessionTurn')?.item.value }
  }
  const latest = read({})
  expect(latest).toMatchObject({ earlier: 't3', first: { turnId: 't15' }, last: { turnId: 't26' }, size: 36 })
  add(27)
  const older = read({ from: latest.earlier })
  expect(older).toMatchObject({ earlier: 't1', first: { turnId: 't3' }, last: { turnId: 't27' }, size: 75 })
  expect(read({ from: older.earlier })).toEqual(read())
  expect(read({ from: 't6' })).toMatchObject({ first: { turnId: 't6' }, last: { turnId: 't27' } })
  expect(read({ from: 'foreign' })).toEqual(read({}))
})

it('replaces only the completed message questions and drops them on finish or forget', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'cf-quick-output-'))
  const store = await openStore(root.path)
  const output = new ProviderOutput(root.path, store, () => undefined, async () => {}, () => {}, async () => {})
  const effect = { turnId: 'turn', sessionId: 'session', attemptId: 'attempt' } as Parameters<typeof output.command>[0]
  const ask = (id: string, options: string[], method = 'item/completed') =>
    output.command(effect, { method, params: { item: { id, type: 'agentMessage', text: id,
      questions: options.map(option => ({ options: [option] })) } } })
  try {
    await ask('m', ['A'], 'item/started')
    expect(output.activeQuick()).toEqual([])
    await ask('m', ['A', 'B'])
    await ask('other', ['C'])
    await ask('m', ['D'])
    expect(output.activeQuick()).toMatchObject([
      { id: JSON.stringify(['turn', 'other', 0]), options: ['C'] },
      { id: JSON.stringify(['turn', 'm', 0]), options: ['D'] },
    ])
    await output.finish(effect)
    expect(output.activeQuick()).toEqual([])
    await ask('m', ['E'])
    output.forget(['session'], ['turn'])
    expect(output.activeQuick()).toEqual([])
  } finally { await store.close() }
})

it('evicts the least recently closed session, replays its output and keeps subscribed streams and agents', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-lru-'))
  const store = await openStore(root.path)
  let state = initialState()
  const hub = projections(store, root.path, () => state)
  let at = 0
  function apply(action: Action) {
    const next = transition(state, { ...action, operationId: String(++at) }, at)
    state = next.state
    for (const event of next.events) hub.append(event, state)
    return next.effects[0]?.effectId
  }
  const ref = { attemptId: 'a', turnId: 't' }
  const frames: WireFrame[] = []
  const open = (id: string) => hub.watch(subscription('session/' + id), frame => frames.push(frame))
  try {
    const effectId = apply({ ...ref, type: 'dispatch', runId: 'r', sessionId: 's', taskId: 'task',
      execution: { routeId: 'agy' }, workspaceId: root.path, name: 'test', input: 'go' })!
    apply({ type: 'sent', effectId })
    apply({ type: 'confirmed', effectId })
    await hub.output.agent('t', { ...ref, sessionId: 's', type: 'subagent', id: 'agy:child', title: 'review', status: 'started' })
    apply({ ...ref, type: 'finish', completed: true, checks: 'passed', summary: 'ok' })
    await store.commit({ operationId: 'projection/log', ephemeral: true, target: 's', content: null,
      events: ['one', 'two'].map(artifactId => ({ sessionId: 's', runId: 'r', parentId: null, type: 'desktopOutput',
        payload: { kind: 'artifact', value: { ...ref, artifactId, kind: 'output', ref: artifactId } } })) }, 'control')
    const pinned = await open('s')
    const original = frames[0]
    for (let i = 0; i < 17; i++) (await open(String(i))).close()
    expect(hub.owns('s', 'one')).toBe(true)
    pinned.close()
    for (let i = 0; i < 15; i++) (await open(String(i))).close()
    expect(hub.owns('s', 'one')).toBe(true)
    const extra = await open('extra')
    extra.close()
    expect(hub.owns('s', 'one')).toBeFalsy()
    expect(hub.agyAgents('t')).toEqual([{ nativeId: 'child', role: 'review' }])
    expect(hub.sessionSummary('s')?.agentCount).toBe(1)
    const restored = await open('s')
    expect(hub.owns('s', 'two')).toBe(true)
    expect(original.type).toBe('snapshot')
    if (original.type === 'snapshot') expect(frames.at(-1)).toMatchObject({ items: original.items })
    restored.close()
  } finally {
    hub.close()
    await store.close()
  }
})
