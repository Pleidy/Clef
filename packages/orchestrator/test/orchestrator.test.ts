import { describe, expect, it } from 'vitest'
import {
  decisionId, initialState, project, runStatus, taskStatus, transition,
  type Action, type Actor, type Command, type Dispatch, type Event, type Transition,
} from '../src/index.js'

function dispatch(id = '1', options: Partial<Dispatch> = {}): Dispatch {
  return {
    type: 'dispatch', runId: 'run', taskId: 'task' + id, workspaceId: 'w' + id,
    attemptId: 'a' + id, sessionId: 's' + id, turnId: 't' + id, name: '审查' + id,
    input: '检查变更', ...options,
  }
}

const ref = { attemptId: 'a1', turnId: 't1' }
const finish = { type: 'finish', ...ref, completed: true, checks: 'failed', summary: '发现问题' } as const
const key = { requestId: 'q', attemptId: 'a1', revision: 1 }
const request = { ...key, kind: 'approval', prompt: '是否保留分支？' } as const
const ask = { type: 'ask', ...ref, request } as const
const approve = {
  type: 'decide', key, by: { source: 'phone', name: '小林' }, response: { kind: 'approve' },
} as const
const retry = {
  type: 'retry', previousAttemptId: 'a1', attemptId: 'a2', turnId: 't2',
  sessionId: 's2', input: '重试',
} as const

// The clock only changes when the scenario advances.
function scenario() {
  let state = initialState()
  let sequence = 0
  const events: Event[] = []
  function send(action: Action, now = sequence + 1) {
    const result = transition(state, { ...action, operationId: 'op' + ++sequence }, now)
    state = result.state
    events.push(...result.events)
    return result
  }
  function confirm(result: Transition, index = 0, commit?: string) {
    const effectId = result.effects[index]!.effectId
    expect(send({ type: 'sent', effectId }).receipt.status).toBe('accepted')
    const ack = send({ type: 'confirmed', effectId, ...(commit && { commit }) })
    expect(ack.receipt.status).toBe('accepted')
    return ack
  }
  function start(task = dispatch()) {
    return confirm(send(task))
  }
  return { send, confirm, start, events, get state() { return state } }
}

describe('operation receipts', () => {
  it('reuses the original receipt across clock and JSON key order changes, and binds target and content', () => {
    const before = initialState()
    const command: Command = { operationId: 'send', ...dispatch() }
    const first = transition(before, command, 10)
    expect(before).toEqual(initialState())
    expect(first.effects).toHaveLength(1)
    const reordered = { ...dispatch(), operationId: 'send' }
    const repeated = transition(first.state, reordered, 99)
    expect(repeated.receipt).toEqual({ operationId: 'send', status: 'accepted', at: 10 })
    expect(repeated.events).toEqual([])
    expect(repeated.effects).toEqual([])
    expect(repeated.state).toBe(first.state)
    for (const patch of [{ input: '改动' }, { workspaceId: 'w2' }]) {
      const conflict = transition(first.state, { ...command, ...patch }, 100)
      expect(conflict.receipt.status).toBe('conflict')
      expect(conflict.effects).toEqual([])
      expect(conflict.state).toBe(first.state)
    }
  })
})

describe('runs, tasks, attempts and turns', () => {
  it('allows skipping an archived dependency and starting a parallel writer during capture', () => {
    const s = scenario()
    s.start()
    s.send(dispatch('2', { dependsOn: ['task1'] }))
    s.send({ type: 'archive', sessionId: 's1' })
    expect(s.send({ type: 'skipDependency', attemptId: 'a2', turnId: 't2', dependencyAttemptId: 'a1' })
      .state.turns.t2!.status).toBe('starting')
    const writer = scenario()
    writer.start()
    const capture = writer.send(finish)
    expect(writer.send(dispatch('2', { workspaceId: 'w1' })).receipt.status).toBe('accepted')
    expect(writer.confirm(capture, 0, 'commit').effects).toEqual([])
  })
  it('holds a conflicting edit approval until the other writer ends', () => {
    const s = scenario()
    s.start()
    s.start(dispatch('2', { workspaceId: 'w1' }))
    const other = { turnId: 't2', attemptId: 'a2' }
    s.send({ type: 'filesWritten', ...other, paths: ['a.ts'] })
    const held = s.send({ ...ask, request: { ...request, writePaths: ['a.ts'],
      detail: { kind: 'approval', text: 'Edit', sessionApproval: true } } })
    expect(held.state.decisions[decisionId(key)]!.request.detail).toMatchObject({
      sessionApproval: false, conflicts: [{ path: 'a.ts', sessionId: 's2', title: '审查2' }],
    })
    expect(s.send(approve).receipt.status).toBe('rejected')
    const wait = s.send({ ...approve, response: { kind: 'approve', scope: 'once', conflict: 'wait' } })
    expect(wait.receipt.status).toBe('accepted')
    expect(wait.effects).toEqual([])
    const ended = s.send({ ...finish, ...other })
    expect(ended.effects[1]).toMatchObject({ turnId: 't1', intent: { kind: 'respond', key } })
    s.confirm(ended, 1)
    expect(s.state.turns.t1!.status).toBe('running')
  })
  it('only skips the failed predecessor explicitly selected for this queued turn', () => {
    const s = scenario()
    s.start()
    s.send(dispatch('2', { dependsOn: ['task1'] }))
    const skip = { type: 'skipDependency', attemptId: 'a2', turnId: 't2', dependencyAttemptId: 'a1' } as const
    expect(s.send(skip).receipt.status).toBe('rejected')
    expect(s.send({ ...finish, completed: false }).state.turns.t2!.status).toBe('queued')
    const skipped = s.send(skip)
    expect(skipped.state.turns.t2!.status).toBe('starting')
    expect(skipped.effects.filter(e => e.intent.kind === 'start')).toHaveLength(1)
    expect(s.send(skip).receipt.status).toBe('rejected')
  })
  it('releases dependencies on completion, keeps check failures and orders only workspace writers', () => {
    const s = scenario()
    const started = s.start()
    expect(started.state.sessions.s1!.access).toBe('full')
    const dependency = { dependsOn: ['task1'], includeUpstream: false }
    expect(s.send(dispatch('2', dependency)).receipt.status).toBe('queued')
    expect(s.send(dispatch('3', { ...dependency, workspaceId: 'w1', shared: false })).effects).toEqual([])
    const ended = s.send({ ...finish, artifacts: [{ kind: 'verification', ref: 'report' }] })
    expect(ended.state.turns.t1).toMatchObject({
      status: 'ended', startedAt: 3, endedAt: 6, checkpoint: 'pending', merge: 'unavailable',
      outcome: { work: 'succeeded', checks: 'failed' },
    })
    expect(ended.state.sessions.s1!.process).toBe('alive')
    expect(ended.effects.map(e => e.intent.kind)).toEqual(['checkpoint', 'start'])
    expect(ended.effects[1]).toMatchObject({ turnId: 't2' })
    expect(s.send({ type: 'mergeReady', ...ref }).receipt.status).toBe('rejected')
    const reader = s.send(dispatch('4', { workspaceId: 'w1', access: 'read-only' }))
    expect(reader.effects[0]).toMatchObject({ turnId: 't4' })
    const captured = s.confirm(ended, 0, 'commit1')
    expect(captured.state.turns.t1).toMatchObject({ endedAt: 6, checkpoint: 'committed', merge: 'unavailable' })
    expect(captured.effects[0]).toMatchObject({ turnId: 't3' })
    expect(s.state.attempts.a1!.artifacts.map(a => a.ref)).toEqual(['w1', 'report', 'commit1'])
    expect(s.send({ type: 'mergeReady', ...ref }).state.turns.t1!.merge).toBe('ready')
    expect(s.send({ type: 'merged', ...ref }).state.turns.t1!.merge).toBe('merged')
    const journal: Event[] = JSON.parse(JSON.stringify(s.events))
    expect(journal.reduce(project, initialState())).toEqual(s.state)
  })

  it('queues the next turn in the same session until checkpoint, with FIFO workspace order', () => {
    const s = scenario()
    s.start()
    const ended = s.send(finish)
    expect(runStatus(s.state, 'run')).toBe('succeeded')
    const next = s.send({
      type: 'nextTurn', attemptId: 'a1', previousTurnId: 't1', turnId: 'next', input: '修复',
    })
    expect(next.receipt.status).toBe('queued')
    expect(s.send(dispatch('2', { workspaceId: 'w1', shared: false })).receipt.status).toBe('queued')
    expect(s.state.queue).toEqual(['next', 't2'])
    const released = s.confirm(ended)
    expect(released.effects).toHaveLength(1)
    expect(released.effects[0]).toMatchObject({ sessionId: 's1', attemptId: 'a1', turnId: 'next' })
    s.confirm(released)
    expect(s.send(finish).receipt.status).toBe('rejected')
    expect(s.state.turns.next!.status).toBe('running')
    expect(s.state.queue).toEqual(['t2'])
  })

  it('retains incomplete work on retry, reuses the workspace and ignores a late completion', () => {
    const s = scenario()
    s.start()
    s.send(dispatch('3', { dependsOn: ['task1'] }))
    const failed = s.send({ ...finish, completed: false, checks: 'not-run' })
    expect(taskStatus(s.state, 'task1')).toBe('failed')
    expect(runStatus(s.state, 'run')).toBe('failed')
    expect(s.state.turns.t3!.status).toBe('queued')
    expect(s.send(retry).receipt.status).toBe('queued')
    const restarted = s.confirm(failed, 0, 'prior')
    expect(restarted.effects[0]).toMatchObject({ workspaceId: 'w1', attemptId: 'a2' })
    s.confirm(restarted)
    expect(s.send(finish).receipt.status).toBe('rejected')
    expect(s.state.attempts.a1!.archived).toBe(true)
    expect(s.state.attempts.a1!.artifacts.at(-1)).toMatchObject({ attemptId: 'a1', ref: 'prior' })
    expect(s.state.attempts.a2!.artifacts.map(a => a.ref)).toEqual(['w1'])
    expect(s.state.tasks.task1!.currentAttemptId).toBe('a2')
    expect(taskStatus(s.state, 'task1')).toBe('running')
    expect(s.state.deliveries).toHaveLength(1)
  })

  it('narrows permissions and routes named questions, escalations and completions to the parent', () => {
    const s = scenario()
    s.start(dispatch('0', { access: 'read-only' }))
    const child = s.send(dispatch('1', { parentSessionId: 's0', access: 'full' }))
    expect(child.effects[0]!.intent).toMatchObject({ access: 'read-only' })
    s.confirm(child)
    s.send(ask)
    s.send({ type: 'escalate', ...ref, message: '需要主会话介入' })
    s.confirm(s.send(approve))
    s.send(finish)
    expect(s.state.deliveries.map(d => d.kind)).toEqual(['question', 'escalation', 'completion'])
    for (const d of s.state.deliveries) {
      expect(d).toMatchObject({ name: '审查1', recipientSessionId: 's0', sessionId: 's1', ...ref })
    }
    expect(s.state.deliveries[0]).toMatchObject({ request })
    expect(s.state.deliveries[2]).toMatchObject({ outcome: { work: 'succeeded', checks: 'failed' } })
  })

  it('stops descendants, including waiting and queued turns, without stopping an unrelated session', () => {
    const s = scenario()
    s.start(dispatch('0'))
    s.start(dispatch('1', { parentSessionId: 's0' }))
    s.send(ask)
    s.send(dispatch('2', { parentSessionId: 's1', workspaceId: 'w1', shared: false }))
    s.start(dispatch('3'))
    const stopped = s.send({ type: 'stop', sessionId: 's0' })
    expect(['t0','t1','t2','t3'].map(id => s.state.turns[id]!.stoppedBy)).toEqual(['s0','s0','s0',undefined])
    expect(stopped.effects.map(e => e.intent.kind)).toEqual(['stop', 'stop'])
    expect(['t0', 't1', 't2', 't3'].map(id => s.state.turns[id]!.status))
      .toEqual(['stopped', 'stopped', 'stopped', 'running'])
    expect(s.state.queue).toEqual([])
    const terminals = s.state.deliveries.filter(d => d.kind === 'completion')
    expect(terminals.map(d => d.turnId)).toEqual(['t0', 't1', 't2'])
    expect(new Set(terminals.map(d => d.deliveryId)).size).toBe(3)
    expect(s.send(approve).receipt.reason).toBe('stopped')
    expect(s.send(ask).receipt.status).toBe('rejected')
    s.confirm(stopped, 0)
    s.confirm(stopped, 1)
    expect(s.send({ type: 'recover' }).effects).toEqual([])
  })

  it('leaves a session and its children in the new run when the old run stops', () => {
    const s = scenario()
    s.start(dispatch('1', { access: 'read-only' }))
    s.send(finish)
    // Cross-run continuation dispatches a new attempt with the same session ID.
    const next = transition({ ...s.state, sessions: {} }, {
      ...dispatch('2', { sessionId: 's1', runId: 'next' }), operationId: 'continue',
    }, 5)
    const child = transition(next.state, {
      ...dispatch('3', { parentSessionId: 's1', runId: 'next' }), operationId: 'child',
    }, 6)
    const stop = transition(child.state, { type: 'stopRun', runId: 'run', operationId: 'stop' }, 7)
    expect(stop.state.turns).toEqual(child.state.turns)
    expect(stop.state.sessions).toEqual(child.state.sessions)
    expect(stop.effects).toEqual([])
  })
})

describe('decisions', () => {
  it('accepts one explicit approval across all channels and distinguishes delivered from decided', () => {
    const s = scenario()
    s.start()
    s.send(ask)
    const plainYes = s.send({ ...approve, response: { kind: 'answer', text: '是' } })
    expect(plainYes.receipt.reason).toBe('response-kind-mismatch')
    expect(plainYes.effects).toEqual([])
    const winner = s.send(approve, 6)
    const resolution = { by: approve.by, response: approve.response, at: 6 }
    expect(winner.receipt.resolution).toEqual(resolution)
    expect(s.state.decisions[decisionId(key)]!.status).toBe('decided')
    expect(winner.effects).toHaveLength(1)
    const sources: Actor['source'][] = ['mac', 'notification', 'main']
    for (const source of sources) {
      const late = s.send({ ...approve, by: { source, name: source }, response: { kind: 'reject' } })
      expect(late.receipt).toMatchObject({ status: 'already-decided', resolution })
      expect(late.effects).toEqual([])
    }
    s.confirm(winner)
    expect(s.state.decisions[decisionId(key)]!.status).toBe('delivered')
    expect(s.state.turns.t1!.status).toBe('running')
    expect(s.send(approve).receipt).toMatchObject({ status: 'already-decided', resolution })
  })

  it('isolates request IDs and revisions and never treats a text answer as another approval', () => {
    const s = scenario()
    s.start()
    s.send(ask)
    const revised = { ...key, revision: 2 }
    s.send({ ...ask, request: { ...request, ...revised } })
    expect(s.send(approve).receipt.reason).toBe('superseded')
    expect(s.send(ask).receipt.status).toBe('rejected')
    const question = { ...key, requestId: 'which' }
    s.send({ ...ask, request: { ...question, prompt: '需要说明吗？', kind: 'question' } })
    const answer = s.send({ ...approve, key: question, response: { kind: 'answer', text: '是' } })
    expect(s.send({ type: 'recover' }).effects).toEqual([])
    s.confirm(answer)
    expect(s.state.decisions[decisionId(revised)]!.status).toBe('pending')
    expect(s.state.turns.t1!.status).toBe('waiting')
    s.confirm(s.send({ ...approve, key: revised, response: { kind: 'reject' } }))
    expect(s.state.turns.t1!.status).toBe('running')
  })

  it('preserves revocation and expiry at the injected deadline', () => {
    const s = scenario()
    s.start()
    s.send(ask)
    s.send({ type: 'revoke', key })
    expect(s.send(approve).receipt.reason).toBe('revoked')
    expect(s.send(ask).receipt.status).toBe('rejected')
    const timed = { ...key, requestId: 'timed' }
    const expiring = { ...ask, request: { ...request, ...timed, expiresAt: 10 } }
    s.send(expiring, 9)
    expect(s.send({ ...approve, key: timed }, 10).receipt.reason).toBe('expired')
    expect(s.send({ ...ask, request: { ...request, ...timed, expiresAt: 20 } }, 11).receipt.status).toBe('rejected')
    expect(s.send({ type: 'recover' }, 12).effects).toEqual([])
  })

  it('voids an old request when retrying and accepts the same provider request ID in the new attempt', () => {
    const s = scenario()
    s.start()
    s.send(ask)
    const retiring = s.send(retry)
    expect(retiring.effects[0]!.intent.kind).toBe('stop')
    const start = s.confirm(retiring)
    s.confirm(start)
    s.send({ ...ask, attemptId: 'a2', turnId: 't2', request: { ...request, attemptId: 'a2' } })
    expect(s.send(approve).receipt.reason).toBe('archived')
    expect(s.send({ ...approve, key: { ...key, attemptId: 'a2' } }).receipt.status).toBe('accepted')
  })
})

describe('effect recovery', () => {
  it('counts automatic continuations of unclaimed work only and honors the configured limit', () => {
    const s = scenario()
    const first = s.send(dispatch())
    const recovered = s.send({ type: 'recover', maxRecoveries: 1 })
    expect(recovered.effects[0]).toMatchObject({ effectId: first.effects[0]!.effectId, recoveries: 1 })
    expect(s.send({ type: 'recover', maxRecoveries: 1 }).effects).toEqual([])
    const unrestricted = scenario()
    unrestricted.send(dispatch())
    unrestricted.send({ type: 'recover' })
    expect(unrestricted.send({ type: 'recover' }).effects[0]).toMatchObject({ recoveries: 2 })
  })

  it('queries sent and unknown writes, including after a JSON restart, without replaying them', () => {
    const s = scenario()
    const original = s.send(dispatch())
    const effectId = original.effects[0]!.effectId
    s.send({ type: 'sent', effectId })
    const query = [{ intent: { kind: 'query' }, effectId }]
    expect(s.send({ type: 'recover' }).effects).toEqual(query)
    const unknown = s.send({ type: 'unknown', effectId })
    expect(unknown.receipt.status).toBe('pending-reconciliation')
    expect(s.state.effects[effectId]!.status).toBe('pending-reconciliation')
    const restored = JSON.parse(JSON.stringify(s.state))
    const repeated = transition(restored, { ...dispatch(), operationId: 'op1' }, 5)
    expect(repeated.receipt).toEqual(original.receipt)
    expect(repeated.effects).toEqual([])
    expect(transition(restored, { type: 'recover', operationId: 'again' }, 6).effects).toEqual(query)
    expect(s.send({ type: 'sent', effectId }).receipt.status).toBe('rejected')
    s.send({ type: 'confirmed', effectId })
    expect(s.state.turns.t1!.status).toBe('running')
    expect(s.send({ type: 'recover' }).effects).toEqual([])
  })

  it('voids in-flight interactions for a dead process and keeps the reason on late confirmation', () => {
    const s = scenario()
    s.start()
    s.send(ask)
    const effectId = s.send(approve).effects[0]!.effectId
    s.send({ type: 'sent', effectId })
    const reason = '宿主确认进程退出'
    s.send({ type: 'processDied', sessionId: 's1', reason })
    expect(s.state.effects[effectId]).toMatchObject({ status: 'void', reason })
    expect(s.state.decisions[decisionId(key)]).toMatchObject({ status: 'void', reason })
    expect(s.send({ type: 'confirmed', effectId }).receipt.status).toBe('rejected')
    expect(s.state.turns.t1!.status).toBe('interrupted')
    expect(s.send({ type: 'recover' }).effects).toEqual([])
  })

  it('never continues a waiting turn or a stopped or archived unclaimed start', () => {
    const s = scenario()
    s.start()
    s.send(ask)
    s.send(dispatch('2'))
    s.send(dispatch('3'))
    s.send({ type: 'stop', sessionId: 's2' })
    s.send({ type: 'archive', sessionId: 's3' })
    expect(s.send({ type: 'recover' }).effects).toEqual([])
    expect(['t1', 't2', 't3'].map(id => s.state.turns[id]!.status)).toEqual(['waiting', 'stopped', 'archived'])
  })
})

it('holds unclaimed starts for the exhausted provider and releases them together', () => {
  const s = scenario()
  const execution = {routeId:'one'}
  s.start(dispatch('1',{execution}))
  const pending = s.send(dispatch('2',{execution}))
  s.send(dispatch('3',{execution:{routeId:'other'}}))
  s.send({...finish, completed:false, quotaPause:{resetsAt:1000, auto:false}})
  expect(s.state.turns.t2!.status).toBe('queued')
  expect(s.state.turns.t3!.status).toBe('starting')
  expect(s.send({type:'sent',effectId:pending.effects[0]!.effectId}).receipt.status).toBe('rejected')
  const resumed = s.send({type:'quotaQueue',sessionId:'s1',action:'resume'})
  expect(resumed.effects).toMatchObject([{turnId:'t2'}])
})

it('includes upstream results by default and waits for the change list', () => {
  const s = scenario()
  s.start()
  s.send(dispatch('2',{dependsOn:['task1']}))
  const ended = s.send(finish)
  expect(ended.state.turns.t2).toMatchObject({includeUpstream:true,status:'queued'})
  expect(s.confirm(ended).effects[0]).toMatchObject({turnId:'t2'})
})
