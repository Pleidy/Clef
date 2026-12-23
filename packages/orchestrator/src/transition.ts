import { createHash } from 'node:crypto'
import { mergeRequest, validResponse } from './decisions.ts'
import type {
  Command, DeliveryBody, Effect, Intent, Outcome, Receipt, Request, Todo, TurnRef,
} from './ports.ts'
import {
  checkout, decisionId, project, taskStatus,
  type Attempt, type Change, type Decision, type Event, type Session, type State, type Turn,
} from './state.ts'

export interface Transition {
  state: State
  events: Event[]
  effects: Todo[]
  receipt: Receipt
}

export function digest(command: unknown): string {
  const canonical = JSON.stringify(command, (_, value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
  return createHash('sha256').update(canonical).digest('hex')
}

function currentTurn(state: State, ref: TurnRef): Turn | undefined {
  const attempt = state.attempts[ref.attemptId]
  if (!attempt || attempt.archived || attempt.currentTurnId !== ref.turnId ||
    state.sessions[attempt.sessionId]?.attemptId !== ref.attemptId) return
  return state.turns[ref.turnId]
}

function inFlight(effect: Effect) {
  return effect.status === 'sent' || effect.status === 'pending-reconciliation'
}

function occupiesWorkspace(state: State, turn: Turn) {
  const session = state.sessions[turn.sessionId]!
  if (session.access === 'read-only' || session.analysis) return false
  return turn.checkpoint === 'pending' || ['starting', 'running', 'waiting', 'responding'].includes(turn.status)
}

type Result = Omit<Receipt, 'operationId' | 'at'>
const accepted = { status: 'accepted' } as const
const reject = (reason: string): Result => ({ status: 'rejected', reason })

// The caller commits projection, journal, receipt and outbox atomically before running any effects.
export function transition(previous: State, command: Command, now: number): Transition {
  const { operationId } = command
  const hash = digest(command)
  const prior = previous.operations[operationId]
  if (prior) {
    const receipt: Receipt = prior.digest === hash
      ? prior.receipt
      : { operationId, status: 'conflict', at: now }
    return { state: previous, events: [], effects: [], receipt }
  }

  let state = previous
  const events: Event[] = []
  const effects: Todo[] = []
  function emit(change: Change) {
    const event = { ...change, operationId, at: now }
    events.push(event)
    state = project(state, event)
  }
  const putTurn = (turn: Turn) => emit({ type: 'turnChanged', turn })
  const putAttempt = (attempt: Attempt) => emit({ type: 'attemptChanged', attempt })
  const putSession = (session: Session) => emit({ type: 'sessionChanged', session })
  const putDecision = (decision: Decision) => emit({ type: 'decisionChanged', decision })
  const putEffect = (effect: Effect) => emit({ type: 'effectChanged', effect })

  function enqueue(turn: Turn, intent: Intent) {
    const { sessionId, workspaceId, attemptId, turnId } = turn
    const effect: Effect = {
      effectId: JSON.stringify([operationId, effects.length]),
      sessionId, workspaceId, attemptId, turnId, intent, status: 'unclaimed', recoveries: 0,
    }
    putEffect(effect)
    effects.push(effect)
  }

  function deliver(turn: Turn, payload: DeliveryBody, deliveryId = operationId) {
    const { sessionId, attemptId, turnId } = turn
    const session = state.sessions[sessionId]!
    const task = state.tasks[state.attempts[attemptId]!.taskId]!
    emit({
      type: 'delivered',
      delivery: {
        ...payload, deliveryId, at: now, runId: task.runId, attemptId, turnId,
        sessionId, name: session.name, recipientSessionId: session.parentSessionId ?? sessionId,
      },
    })
  }

  function ask(turn: Turn, request: Request) {
    putDecision({ request, turnId: turn.turnId, requestedAt: now, status: 'pending' })
    if (request.kind !== 'worktree') putTurn({ ...turn, status: 'waiting' })
    deliver(turn, { kind: 'question', request })
  }

  const taskOf = ({ attemptId }: TurnRef) => state.tasks[state.attempts[attemptId]!.taskId]!

  function writer(turn: Turn, path: string) {
    const { sessionId, turnId } = turn
    return { path, sessionId, turnId, runId: taskOf(turn).runId, title: turn.writerTitle ?? state.sessions[sessionId]!.name }
  }

  function conflicts(turn: Turn, paths: string[]) {
    return (turn.concurrent ?? []).flatMap(id => {
      const peer = state.turns[id]
      if (!peer?.writtenAt) return []
      return paths.filter(path => peer.writtenAt![path]! >= turn.startedAt!).map(path => writer(peer, path))
    })
  }

  function checkApproval(turn: Turn, request: Request) {
    if (request.detail?.kind !== 'approval' || !request.writePaths) return request
    const matches = conflicts(turn, request.writePaths)
    return matches.length ? { ...request, detail: { ...request.detail, conflicts: matches, sessionApproval: false } } : request
  }

  function schedule() {
    const busy = new Map<string, string>()
    const finishing = new Set<string>()
    for (const turn of Object.values(state.turns)) {
      if (occupiesWorkspace(state, turn)) busy.set(checkout(taskOf(turn)), turn.turnId)
      if (turn.checkpoint === 'pending') finishing.add(taskOf(turn).taskId)
    }
    const applying = new Set<string>()
    for (const effect of Object.values(state.effects)) {
      if (effect.status !== 'unclaimed' && !inFlight(effect)) continue
      if (effect.intent.kind === 'respond') applying.add(decisionId(effect.intent.key))
      if (effect.intent.kind === 'stop' && state.turns[effect.turnId]!.status !== 'ended') {
        finishing.add(taskOf(effect).taskId)
        if (state.sessions[effect.sessionId]!.access === 'full') busy.set(checkout(taskOf(effect)), effect.turnId)
      }
    }
    for (const decision of Object.values(state.decisions)) {
      const { request, resolution } = decision
      if (decision.status !== 'decided' || applying.has(decisionId(request))) continue
      const response = resolution!.response
      if (request.kind !== 'worktree') {
        if (response.kind !== 'approve' || response.conflict !== 'wait' || request.detail?.kind !== 'approval') continue
        if (request.detail.conflicts!.some(c => state.turns[c.turnId] && state.turns[c.turnId]!.endedAt === undefined)) continue
      }
      const { requestId, attemptId, revision } = request
      enqueue(state.turns[decision.turnId]!, { kind: 'respond', key: { requestId, attemptId, revision }, response })
    }
    for (const id of state.queue) {
      const turn = state.turns[id]
      if (turn?.status !== 'queued' || turn.waitForNative) continue
      const task = state.tasks[state.attempts[turn.attemptId]!.taskId]!
      if (finishing.has(task.taskId)) continue
      const session = state.sessions[turn.sessionId]!
      if (session.quotaPause) continue
      const { access } = session
      const { workspaceOwnerTurnId, ...unblocked } = turn
      if (task.dependsOn.some(dep => !turn.skippedDependencies?.includes(dep) &&
        (taskStatus(state, dep) !== 'succeeded' || turn.includeUpstream && finishing.has(dep)))) {
        if (workspaceOwnerTurnId) putTurn(unblocked)
        continue
      }
      if (access === 'full' && !session.analysis) {
        const owner = session.shared === false ? busy.get(checkout(task)) : undefined
        if (owner) {
          if (workspaceOwnerTurnId !== owner) putTurn({ ...turn, workspaceOwnerTurnId: owner })
          continue
        }
        busy.set(checkout(task), turn.turnId)
      }
      if (session.process === 'dead') putSession({ ...session, process: 'unknown' })
      putTurn({ ...unblocked, status: 'starting' })
      enqueue(turn, { kind: 'start', input: turn.input, access })
    }
  }

  function queueTurn(attempt: Attempt, input: string): Result {
    const { attemptId, currentTurnId: turnId, sessionId, taskId } = attempt
    putAttempt(attempt)
    putTurn({
      attemptId, turnId, sessionId, workspaceId: state.tasks[taskId]!.workspaceId,
      ...(command.type === 'dispatch' && command.dependsOn?.length && command.includeUpstream !== false && { includeUpstream: true }),
      input, status: 'queued', checkpoint: 'none', merge: 'unavailable',
      ...('waitForNative' in command && command.waitForNative && { waitForNative: true as const }),
    })
    schedule()
    return state.turns[turnId]!.status === 'queued' ? { status: 'queued' } : accepted
  }

  function invalidate(turn: Turn, reason: string, processOnly = false) {
    for (const decision of Object.values(state.decisions)) {
      if (processOnly && decision.request.kind === 'worktree') continue
      if (decision.turnId === turn.turnId && ['pending', 'decided'].includes(decision.status)) {
        putDecision({ ...decision, status: 'void', reason })
      }
    }
    for (const effect of Object.values(state.effects)) {
      if (effect.turnId !== turn.turnId || effect.intent.kind === 'checkpoint') continue
      if (effect.intent.kind === 'respond' && 'preview' in effect.intent.response && (processOnly || inFlight(effect))) continue
      if (effect.status === 'unclaimed' || inFlight(effect)) {
        putEffect({ ...effect, status: 'void', reason })
      }
    }
  }

  function closeTree(root: string, status: 'stopped' | 'archived', runId?: string) {
    const ids = new Set([root])
    for (const id of ids) {
      const session = state.sessions[id]!
      const attempt = state.attempts[session.attemptId]!
      if (runId && state.tasks[attempt.taskId]!.runId !== runId) continue
      for (const child of Object.values(state.sessions)) {
        if (child.parentSessionId === id) ids.add(child.sessionId)
      }
      if (status === 'archived') putAttempt({ ...attempt, archived: true })
      if (session.status !== 'open') continue
      const turn = state.turns[attempt.currentTurnId]!
      const sentStart = Object.values(state.effects).some(effect =>
        effect.turnId === turn.turnId && effect.intent.kind === 'start' && inFlight(effect))
      invalidate(turn, status)
      putSession({ ...session, status })
      if (turn.status !== 'ended') putTurn({ ...turn, status, endedAt: now,
        ...(command.type === 'stop' && { stoppedBy: root }) })
      if (turn.endedAt === undefined && command.type !== 'retry') {
        deliver(turn, { kind: 'completion', outcome: { work: 'failed', checks: 'not-run', summary: status } },
          'stop/' + turn.turnId)
      }
      if (session.process === 'alive' || sentStart) enqueue(turn, { kind: 'stop' })
    }
  }

  function confirm(effect: Effect, cmd: Extract<Command, { type: 'confirmed' }>): Result {
    const turn = state.turns[effect.turnId]!
    const session = state.sessions[effect.sessionId]!
    const attempt = state.attempts[effect.attemptId]!
    putEffect({ ...effect, status: 'confirmed' })
    switch (effect.intent.kind) {
      case 'start': {
        const root = checkout(taskOf(turn))
        const concurrent = Object.values(state.turns).filter(other => other.sessionId !== turn.sessionId &&
          other.startedAt !== undefined && other.endedAt === undefined && checkout(taskOf(other)) === root)
        for (const other of concurrent) putTurn({ ...other, concurrent: [...other.concurrent ?? [], turn.turnId] })
        putSession({ ...session, process: 'alive' })
        putTurn({ ...turn, status: 'running', startedAt: now, ...(cmd.base && { base: cmd.base }),
          ...(cmd.checkpointError && { checkpointError: cmd.checkpointError }),
          ...(concurrent.length && { concurrent: concurrent.map(t => t.turnId) }) })
        break
      }
      case 'respond': {
        const decision = state.decisions[decisionId(effect.intent.key)]!
        if (cmd.merge === 'stale' || cmd.merge === 'review') {
          putDecision({ ...decision, status: 'void', reason: cmd.merge === 'review' ? 'review' : 'preview-changed' })
          if (!attempt.archived && session.status === 'open' && session.attemptId === attempt.attemptId &&
            attempt.currentTurnId === turn.turnId) {
            ask(turn, mergeRequest(turn.attemptId, cmd.preview!, decision.request.revision + 1, turn.skipped))
          }
        } else {
          if (decision.status === 'decided') putDecision({ ...decision, status: 'delivered', deliveredAt: now })
          if (cmd.merge) putTurn({ ...turn, merge: cmd.merge })
          else updateWaiting(turn)
        }
        if (cmd.merge) schedule()
        break
      }
      case 'checkpoint': {
        const commit = cmd.changes?.commit ?? cmd.commit
        let changes = cmd.changes
        if (changes && turn.concurrent) {
          const own = new Set(turn.writtenFiles)
          const others = new Set(turn.concurrent.flatMap(id => state.turns[id]?.writtenFiles ?? []))
          changes = { ...changes, files: changes.files.flatMap(file => {
            if (own.has(file.path) || file.from && own.has(file.from)) return [file]
            if (others.has(file.path) || file.from && others.has(file.from)) return []
            return [{ ...file, possible: true as const }]
          }) }
        }
        putTurn({ ...turn, checkpoint: cmd.checkpoint ?? 'committed', ...(cmd.skipped && { skipped: cmd.skipped }),
          ...(cmd.checkpointError && { checkpointError: cmd.checkpointError }), ...(changes && { changes }) })
        if (commit !== undefined) {
          const artifact = { attemptId: attempt.attemptId, turnId: turn.turnId, kind: 'commit', ref: commit } as const
          putAttempt({ ...attempt, artifacts: [...attempt.artifacts, artifact] })
        }
        schedule()
        break
      }
      case 'stop':
        putSession({ ...session, process: 'dead' })
        if (turn.status === 'stopped' && turn.checkpoint === 'pending') enqueue(turn, { kind: 'checkpoint' })
        schedule()
        break
    }
    return accepted
  }

  function updateWaiting(turn: Turn) {
    if (turn.status !== 'waiting' && turn.status !== 'responding') return
    const outstanding = Object.values(state.decisions).filter(d => d.turnId === turn.turnId)
    const status = outstanding.some(d => d.status === 'pending') ? 'waiting'
      : outstanding.some(d => d.status === 'decided') ? 'responding' : 'running'
    if (status !== turn.status) putTurn({ ...turn, status })
  }

  function cancel(decision: Decision, reason: string) {
    putDecision({ ...decision, status: 'void', reason })
    for (const effect of Object.values(state.effects)) {
      if (effect.intent.kind === 'respond' && decisionId(effect.intent.key) === decisionId(decision.request)
        && (effect.status === 'unclaimed' || inFlight(effect))) putEffect({ ...effect, status: 'void', reason })
    }
    updateWaiting(state.turns[decision.turnId]!)
  }

  function decide(action: Extract<Command, { type: 'decide' | 'revoke' }>): Result {
    const { key } = action
    const decision = state.decisions[decisionId(key)]
    if (!decision) return reject('unknown-request')
    if (decision.status === 'void') return reject(decision.reason!)
    if (action.type === 'revoke') {
      if (decision.status === 'delivered') return reject('already-delivered')
      cancel(decision, 'revoked')
      return accepted
    }
    if (decision.resolution) return { status: 'already-decided', resolution: decision.resolution }
    const turn = currentTurn(state, { turnId: decision.turnId, attemptId: key.attemptId })
    if (!turn || state.sessions[turn.sessionId]!.status !== 'open') return reject('stale-attempt')
    if (!validResponse(decision.request, action.response)) {
      return reject('response-kind-mismatch')
    }
    const resolution = { by: action.by, response: action.response, at: now }
    putDecision({ ...decision, status: 'decided', resolution })
    if (decision.request.kind === 'worktree') schedule()
    else {
      updateWaiting(turn)
      if (action.response.kind === 'approve' && action.response.conflict === 'wait') schedule()
      else enqueue(turn, { kind: 'respond', key, response: action.response })
    }
    return { ...accepted, resolution }
  }

  function handle(cmd: Command): Result {
    switch (cmd.type) {
      case 'dispatch': {
        const { runId, taskId, attemptId, sessionId, turnId, dependsOn = [], parentSessionId } = cmd
        if (state.tasks[taskId] || state.attempts[attemptId] || state.sessions[sessionId] || state.turns[turnId]) {
          return reject('duplicate-id')
        }
        if (dependsOn.some(id => state.tasks[id]?.runId !== runId)) return reject('unknown-dependency')
        const parent = parentSessionId === undefined ? undefined : state.sessions[parentSessionId]
        if (parentSessionId !== undefined && parent?.status !== 'open') return reject('inactive-parent')
        const access = parent?.access === 'read-only' ? 'read-only' : cmd.access ?? 'full'
        emit({
          type: 'taskAdded',
          task: { runId, taskId, dependsOn, ...(cmd.runTitle && { runTitle: cmd.runTitle }), workspaceId: cmd.workspaceId, currentAttemptId: attemptId,
            ...(cmd.checkoutRoot && { checkoutRoot: cmd.checkoutRoot }),
            ...(cmd.worktree && { worktree: cmd.worktree }) },
        })
        putSession({
          sessionId, attemptId, name: cmd.name, access, process: 'unknown', status: 'open',
          ...(cmd.execution && { execution: cmd.execution }),
          ...(cmd.shared !== undefined && { shared: cmd.shared }), ...(cmd.analysis && { analysis: true }),
          ...(parent && { parentSessionId: parent.sessionId }),
        })
        return queueTurn({
          attemptId, taskId, sessionId, currentTurnId: turnId, archived: false,
          artifacts: [{ attemptId, turnId, kind: 'workspace', ref: cmd.workspaceId }],
        }, cmd.input)
      }
      case 'nativeReleased': {
        const turn = currentTurn(state, cmd)
        if (turn?.status !== 'queued' || !turn.waitForNative) return reject('not-queued')
        const { waitForNative: _waitForNative, ...ready } = turn
        putTurn(ready)
        schedule()
        return accepted
      }
      case 'skipDependency': {
        const turn = currentTurn(state, cmd)
        const dependency = state.attempts[cmd.dependencyAttemptId]
        if (turn?.status !== 'queued' || !dependency ||
            state.tasks[dependency.taskId]?.currentAttemptId !== cmd.dependencyAttemptId ||
            !state.tasks[state.attempts[turn.attemptId]!.taskId]!.dependsOn.includes(dependency.taskId) ||
            (!dependency.archived && !['failed', 'interrupted', 'stopped', 'archived'].includes(taskStatus(state, dependency.taskId))) ||
            turn.skippedDependencies?.includes(dependency.taskId)) return reject('stale-dependency')
        putTurn({ ...turn, skippedDependencies: [...(turn.skippedDependencies ?? []), dependency.taskId] })
        schedule()
        return accepted
      }
      case 'retry': {
        const { previousAttemptId, attemptId, sessionId, turnId } = cmd
        const old = state.attempts[previousAttemptId]
        if (!old || old.archived || state.sessions[old.sessionId]?.attemptId !== previousAttemptId ||
          state.tasks[old.taskId]!.currentAttemptId !== previousAttemptId) return reject('stale-attempt')
        if (state.attempts[attemptId] || state.sessions[sessionId] || state.turns[turnId]) return reject('duplicate-id')
        const session = state.sessions[old.sessionId]!
        if (session.parentSessionId !== undefined && state.sessions[session.parentSessionId]!.status !== 'open') {
          return reject('inactive-parent')
        }
        closeTree(old.sessionId, 'archived')
        putSession({ ...session, sessionId, attemptId, status: 'open', process: 'unknown' })
        return queueTurn({
          taskId: old.taskId, attemptId, sessionId, currentTurnId: turnId, archived: false,
          artifacts: [{ attemptId, turnId, kind: 'workspace', ref: state.tasks[old.taskId]!.workspaceId }],
        }, cmd.input)
      }
      case 'nextTurn': {
        const { attemptId, turnId, previousTurnId } = cmd
        const last = currentTurn(state, { attemptId, turnId: previousTurnId })
        if (!last || state.sessions[last.sessionId]!.status !== 'open' || last.status !== 'ended') {
          return reject('inactive-turn')
        }
        if (state.turns[turnId]) return reject('duplicate-id')
        if (cmd.execution) putSession({ ...state.sessions[last.sessionId]!, execution: cmd.execution, ...(cmd.access && { access: cmd.access }) })
        invalidate(last, 'next-turn')
        return queueTurn({ ...state.attempts[attemptId]!, currentTurnId: turnId }, cmd.input)
      }
      case 'isolate': {
        const turn = currentTurn(state, cmd)!
        const attempt = state.attempts[cmd.attemptId]!
        invalidate(turn, 'isolated')
        if (turn.endedAt === undefined) {
          const outcome = { work: 'failed', checks: 'not-run', summary: '已转为独立工作树' } as const
          putTurn({ ...turn, status: 'stopped', endedAt: now, outcome,
            ...(turn.base && turn.writtenFiles?.length && { checkpoint: 'pending' as const }) })
          deliver(turn, { kind: 'completion', outcome })
          enqueue(turn, { kind: 'stop' })
        }
        return queueTurn({ ...attempt, currentTurnId: cmd.nextTurnId }, turn.input)
      }
      case 'filesWritten': {
        const turn = currentTurn(state, cmd)
        if (!turn || turn.endedAt !== undefined) return reject('inactive-turn')
        const writtenAt = { ...turn.writtenAt, ...Object.fromEntries(cmd.paths.map(path => [path, now])) }
        putTurn({ ...turn, writtenAt, writtenFiles: [...new Set([...turn.writtenFiles ?? [], ...cmd.paths])],
          ...(cmd.title && { writerTitle: cmd.title }) })
        for (const match of conflicts(turn, cmd.paths)) {
          const current = state.turns[turn.turnId]!
          if (current.fileConflicts?.some(c => c.turnId === match.turnId && c.path === match.path)) continue
          const other = state.turns[match.turnId]!
          putTurn({ ...current, fileConflicts: [...current.fileConflicts ?? [], match] })
          putTurn({ ...other, fileConflicts: [...other.fileConflicts ?? [], writer(current, match.path)] })
        }
        for (const decision of Object.values(state.decisions)) {
          if (decision.status !== 'pending' || !turn.concurrent?.includes(decision.turnId) ||
              !decision.request.writePaths?.some(path => cmd.paths.includes(path))) continue
          putDecision({ ...decision, request: checkApproval(state.turns[decision.turnId]!, decision.request) })
        }
        // A tool can finish reporting after a concurrent turn captured its snapshot.
        for (const id of turn.concurrent ?? []) {
          const other = state.turns[id]
          const changes = other?.changes
          if (!other || !changes) continue
          const files = changes.files.filter(f => !f.possible || !(cmd.paths.includes(f.path) || f.from && cmd.paths.includes(f.from)))
          if (files.length !== changes.files.length) putTurn({ ...other, changes: { ...changes, files } })
        }
        return accepted
      }
      case 'retryCheckpoint': {
        const turn = state.turns[cmd.turnId]
        if (!turn?.base || turn.attemptId !== cmd.attemptId || turn.checkpoint !== 'failed') return reject('checkpoint-unavailable')
        const { checkpointError: _checkpointError, ...retry } = turn
        putTurn({ ...retry, checkpoint: 'pending' })
        enqueue(turn, { kind: 'checkpoint' })
        return accepted
      }
      case 'schedule':
        schedule()
        return accepted
      case 'quotaQueue': {
        const source = state.sessions[cmd.sessionId]
        if (!source?.quotaPause) return reject('not-queued')
        for (const session of Object.values(state.sessions)) {
          if (!session.quotaPause || session.execution?.routeId !== source.execution?.routeId) continue
          const { quotaPause, ...rest } = session
          putSession(cmd.action === 'resume' ? rest : { ...session, quotaPause: { ...quotaPause, auto: cmd.action === 'auto' } })
        }
        if (cmd.action === 'resume') schedule()
        return accepted
      }
      case 'finish': {
        const turn = currentTurn(state, cmd)
        if (!turn || (turn.status !== 'running' && !(cmd.providerExited &&
          ['starting', 'waiting', 'responding'].includes(turn.status)))) return reject('inactive-turn')
        const { attemptId, turnId, completed, checks, summary } = cmd
        const outcome: Outcome = { work: completed === null ? 'unknown' : completed ? 'succeeded' : 'failed', checks, summary }
        const attempt = state.attempts[attemptId]!
        if (cmd.artifacts?.length) {
          const added = cmd.artifacts.map(a => ({ ...a, attemptId, turnId }))
          putAttempt({ ...attempt, artifacts: [...attempt.artifacts, ...added] })
        }
        const session = state.sessions[turn.sessionId]!
        if (cmd.providerExited) {
          invalidate(turn, 'provider-exited', true)
          putSession({ ...session, process: 'dead' })
        }
        if (cmd.quotaPause) {
          for (const peer of Object.values(state.sessions)) {
            if (peer.status !== 'open' || peer.execution?.routeId !== session.execution?.routeId) continue
            const current = state.turns[state.attempts[peer.attemptId]!.currentTurnId]!
            if (peer.sessionId !== session.sessionId && current.endedAt !== undefined && !peer.quotaPause) continue
            putSession({ ...peer, quotaPause: cmd.quotaPause })
            if (current.status === 'starting') {
              const start = Object.values(state.effects).find(e => e.turnId === current.turnId && e.intent.kind === 'start' && e.status === 'unclaimed')
              if (start) {
                putEffect({ ...start, status:'void', reason:'quota' })
                putTurn({ ...current, status:'queued' })
              }
            }
          }
        }
        const capture = turn.status !== 'starting' && session.access === 'full' && !turn.checkpointError
        putTurn({ ...turn, status: 'ended', outcome, endedAt: now, checkpoint: capture ? 'pending' : turn.checkpointError ? 'failed' : 'none' })
        deliver(turn, outcome.work === 'unknown' ? { kind: 'escalation', message: summary } : { kind: 'completion', outcome })
        if (capture) enqueue(turn, { kind: 'checkpoint' })
        schedule()
        return accepted
      }
      case 'mergeReady':
      case 'merged': {
        const turn = currentTurn(state, cmd)
        if (cmd.type === 'mergeReady' && cmd.preview && turn?.merge === 'ready') {
          const prior = Object.values(state.decisions).find(d => d.turnId === turn.turnId &&
            d.request.kind === 'worktree' && d.status === 'pending')
          if (!prior) return reject('inactive-request')
          putDecision({ ...prior, status: 'void', reason: 'preview-changed' })
          ask(turn, mergeRequest(turn.attemptId, cmd.preview, prior.request.revision + 1, turn.skipped))
          return accepted
        }
        const expected = cmd.type === 'mergeReady' ? 'unavailable' : 'ready'
        if (!turn || state.sessions[turn.sessionId]!.status !== 'open' || turn.checkpoint !== 'committed' || turn.merge !== expected) {
          return reject('merge-out-of-order')
        }
        if (cmd.type === 'merged') {
          for (const decision of Object.values(state.decisions)) {
            if (decision.turnId === turn.turnId && decision.request.kind === 'worktree' && decision.status === 'pending')
              putDecision({ ...decision, status: 'void', reason: 'merged-externally' })
          }
        }
        putTurn({ ...turn, merge: cmd.type === 'mergeReady' ? 'ready' : 'merged' })
        if (cmd.type === 'mergeReady' && cmd.preview) ask(turn, mergeRequest(cmd.attemptId, cmd.preview, 1, turn.skipped))
        return accepted
      }
      case 'ask': {
        const turn = currentTurn(state, cmd)
        if (!turn || !['running', 'waiting', 'responding'].includes(turn.status)
          || cmd.request.attemptId !== turn.attemptId) return reject('inactive-turn')
        const request = checkApproval(turn, cmd.request)
        if (request.expiresAt !== undefined && request.expiresAt <= now) return reject('expired')
        const prior = Object.values(state.decisions).findLast(d =>
          d.request.requestId === request.requestId && d.request.attemptId === request.attemptId)
        if (prior) {
          if (prior.status !== 'pending' || prior.request.revision >= request.revision) return reject('stale-request')
          putDecision({ ...prior, status: 'void', reason: 'superseded' })
        }
        const session = state.sessions[turn.sessionId]!
        if (cmd.assisted && !request.writePaths && request.kind === 'approval' && request.provider && session.access !== 'read-only' &&
            session.execution?.permissionMode === 'assisted' && session.attemptId === turn.attemptId) {
          // Persist both the request and the one-off resolution in a single transaction.
          // No actionable question should be published to a second device in between.
          putDecision({ request, turnId: turn.turnId, requestedAt: now, status: 'pending' })
          const { requestId, attemptId, revision } = request
          return decide({ type: 'decide', operationId: cmd.operationId, key: { requestId, attemptId, revision },
            by: { source: 'mac', name: 'Clef · assisted' }, response: { kind: 'approve', scope: 'once' } })
        }
        ask(turn, request)
        return accepted
      }
      case 'decide':
      case 'revoke':
        return decide(cmd)
      case 'escalate': {
        const turn = currentTurn(state, cmd)
        if (!turn || !['running', 'waiting', 'responding'].includes(turn.status)) return reject('inactive-turn')
        deliver(turn, { kind: 'escalation', message: cmd.message })
        return accepted
      }
      case 'stopRun': {
        const run = state.runs[cmd.runId]
        if (!run) return reject('unknown-run')
        for (const taskId of run.taskIds) {
          const attempt = state.attempts[state.tasks[taskId]!.currentAttemptId]!
          if (state.sessions[attempt.sessionId]!.attemptId === attempt.attemptId) {
            closeTree(attempt.sessionId, 'stopped', cmd.runId)
          }
        }
        schedule()
        return accepted
      }
      case 'stop':
      case 'archive': {
        if (!state.sessions[cmd.sessionId]) return reject('unknown-session')
        closeTree(cmd.sessionId, cmd.type === 'stop' ? 'stopped' : 'archived')
        schedule()
        return accepted
      }
      case 'processDied': {
        const session = state.sessions[cmd.sessionId]
        if (!session) return reject('inactive-session')
        const turn = state.turns[state.attempts[session.attemptId]!.currentTurnId]!
        if (session.process === 'dead' && (session.status !== 'open' || turn.endedAt !== undefined)) return reject('inactive-session')
        invalidate(turn, cmd.reason, true)
        putSession({ ...session, process: 'dead' })
        if (session.status === 'open' && turn.endedAt === undefined) {
          putTurn({ ...turn, status: 'interrupted', endedAt: now, interruptionReason: cmd.reason })
        }
        if (!cmd.recovering) schedule()
        return accepted
      }
      case 'sent':
      case 'unknown':
      case 'confirmed': {
        const effect = state.effects[cmd.effectId]
        if (!effect) return reject('unknown-effect')
        if (cmd.type === 'sent') {
          if (effect.status !== 'unclaimed') return reject('already-claimed')
          if (cmd.waitForNative) {
            putEffect({ ...effect, status: 'void', reason: 'native-busy' })
            putTurn({ ...state.turns[effect.turnId]!, status: 'queued', waitForNative: true })
            schedule()
            return { status: 'queued' }
          }
          putEffect({ ...effect, status: 'sent', ...(cmd.inputSeq && { inputSeq: cmd.inputSeq }) })
          return accepted
        }
        if (!inFlight(effect)) return reject('not-in-flight')
        if (cmd.type === 'confirmed') return confirm(effect, cmd)
        putEffect({ ...effect, status: 'pending-reconciliation' })
        return { status: 'pending-reconciliation' }
      }
      case 'recover': {
        for (const effect of Object.values(state.effects)) {
          if (inFlight(effect)) {
            effects.push({ intent: { kind: 'query' }, effectId: effect.effectId })
          } else if (effect.status === 'unclaimed') {
            if (effect.intent.kind === 'respond' && state.turns[effect.turnId]!.status === 'waiting') continue
            if (cmd.maxRecoveries !== undefined && effect.recoveries >= cmd.maxRecoveries) continue
            const resumed = { ...effect, recoveries: effect.recoveries + 1 }
            putEffect(resumed)
            effects.push(resumed)
          }
        }
        return accepted
      }
    }
  }

  for (const d of Object.values(state.decisions)) {
    if (d.status === 'pending' && d.request.expiresAt !== undefined && d.request.expiresAt <= now) {
      cancel(d, 'expired')
    }
  }
  const receipt = { operationId, at: now, ...handle(command) }
  emit({ type: 'operationRecorded', operation: { digest: hash, receipt } })
  return { state, events, effects, receipt }
}
