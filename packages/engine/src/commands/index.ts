import { forTurn, voidReviews } from '../session-features/state.ts'
import { executionFor, owner, nativeDriver, supportsPermission, type Settings } from '../provider-env/settings.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { SNAPSHOT_PAGE_SIZE, type AgentTask, type Command, type Receipt } from '@clef/contracts'
import {
  checkout, decisionId, project, transition, type Action, type Command as InternalCommand, type State,
  type Event, type Transition, type Turn, type Actor, type Effect,
} from '@clef/orchestrator'
import type { Commit, Store } from '@clef/store'
import { localHost, readLabel, taskLabel } from '@clef/wire'
import { repository } from '@clef/workspace'
import { decisionAction, resultOf } from '../decisions/wire.ts'
import type { NativeSession } from './provider.ts'
import { allocateTree, type Workspace, worktree } from './workspace.ts'
import { batchTurns, busy, type BatchTurn } from './queries.ts'

// Keep the full 128 bits while fitting session, attempt and result IDs in a wait page.
export const agentId = (prefix: 's' | 'a' | 'o') => prefix + randomBytes(16).toString('base64url')

type Body = Command['body']
type Result = Receipt['result']
type Changes = (cmd: InternalCommand, next: Transition, sessionId: string) => Commit
type Plan = { result: Result; commit?: Commit; next?: Transition; projections?: Commit['projections'] }
const reject = (reason: string): Plan => ({ result: { status: 'rejected', reason } })

export function permission(parent: NativeSession | undefined, mode?: string) {
  if (parent?.access === 'read-only' || mode === 'read-only') return 'read-only'
  const inherited = parent?.execution?.permissionMode
  if (inherited === 'plan' || (inherited === 'ask' && mode !== 'plan')) return inherited
  if (inherited === 'assisted' && mode !== 'plan' && mode !== 'ask') return mode === 'assisted' ? mode : 'ask'
  return mode
}

function stage(state: State, cmd: InternalCommand, now: number, changes: Changes, sessionId: string): Plan {
  const next = transition(state, cmd, now)
  const { receipt } = next
  if (receipt.status === 'rejected') return reject(receipt.reason!)
  if (receipt.status === 'already-decided') {
    return { result: { status: 'alreadyDecided', result: resultOf(receipt.resolution!) } }
  }
  const result: Result = { status: 'accepted' }
  if (cmd.type === 'dispatch' || cmd.type === 'nextTurn' || cmd.type === 'retry') {
    const { attemptId, turnId } = cmd
    const runId = next.state.tasks[next.state.attempts[attemptId].taskId].runId
    Object.assign(result, { sessionId, runId, attemptId, turnId, state: receipt.status === 'queued' ? 'queued' : 'started',
      cursor: { host: localHost, stream: 'inbox/attempt/' + attemptId, generation: 1, seq: state.maxDeliverySeq ?? 0 } })
  }
  return { result, next, commit: changes(cmd, next, sessionId) }
}

export async function planCommand(initial: State, store: Store, workspace: Workspace, body: Body, by: Actor,
  operationId: string, now: number, changes: Changes, actionFor: (state: State, body: Body) => Action | undefined,
  config: Settings, checkGemini?: (sessionId: string, nativeId: string) => Promise<string | undefined>,
  held?: (session: NativeSession) => Promise<boolean>, waitForNative?: boolean): Promise<Plan> {
  async function resume(state: State, sessionId: string, prompt: string, id: string, runId?: string, runTitle?: string, execution?: AgentTask['execution'], access?: 'full' | 'read-only') {
    const session: NativeSession = state.sessions[sessionId]
    if (!session) return reject('unknown-session')
    const { attemptId } = session
    const attempt = state.attempts[attemptId]
    const task = state.tasks[attempt.taskId]
    const previous = state.turns[attempt.currentTurnId]
    const waiting = (!execution || execution.routeId === session.execution?.routeId) && await held?.(session)
    if (waiting && !(body.kind === 'resume' && body.mode === 'queue')) return reject('native-busy')
    if (!waiting && previous.status === 'ended' && session.providerSessionId && nativeDriver(config, session.execution?.routeId ?? '') === 'gemini') {
      const reason = await checkGemini?.(sessionId, session.providerSessionId)
      if (reason) return reject(reason)
    }
    if (runId && runId !== task.runId) {
      if (session.status !== 'open' || (previous.status !== 'ended' && previous.status !== 'interrupted')) return reject('inactive-turn')
      // Only the session carries over. Prior turns and their attempts stay in the original run.
      const sessions = { ...state.sessions }
      delete sessions[sessionId]
      const invalidated = voidReviews(state, [previous.turnId], 'next-turn').map(change => ({ ...change, operationId: id, at: now }))
      const cleaned = invalidated.reduce(project, state)
      return stage({ ...cleaned, sessions }, {
        type: 'dispatch', runId, runTitle, taskId: randomUUID(), attemptId: randomUUID(), turnId: randomUUID(),
        workspaceId: task.workspaceId, checkoutRoot: task.checkoutRoot, worktree: task.worktree,
        sessionId, name: session.name, execution: session.execution,
        access: session.access, shared: session.shared, analysis: session.analysis, parentSessionId: session.parentSessionId, input: prompt, operationId: id,
      }, now, (cmd, next, sid) => {
        next.events.unshift(...invalidated)
        for (const event of next.events) {
          if (event.type === 'sessionChanged' && event.session.sessionId === sessionId) {
            event.session = { ...session, ...event.session }
            next.state.sessions[sessionId] = event.session
          }
        }
        return changes(cmd, next, sid)
      }, sessionId)
    }
    const turnId = randomUUID()
    // Switching services keeps the Clef conversation, but a native thread belongs to one service.
    if (execution && session.execution?.routeId !== execution.routeId) {
      const changed = forTurn(session, { execution, messageId: turnId, prompt })
      state = { ...state, sessions: { ...state.sessions, [sessionId]: changed } }
    }
    return stage(state, { type: 'nextTurn', waitForNative: waiting, ...(access && { access }), ...(execution && { execution }), operationId: id, attemptId, previousTurnId: previous.turnId,
      turnId, input: prompt }, now, changes, sessionId)
  }

  async function dispatch(state: State, task: AgentTask, runId: string, taskId: string, id: string) {
    if (task.parentAttemptId && task.sessionId) return reject('reuse-parent-unsupported')
    if (task.sessionId && (body.kind === 'batch' || state.sessions[task.sessionId])) {
      if (task.dependsOn?.length) return reject('reuse-dependency-unsupported')
      return resume(state, task.sessionId, task.prompt, id, runId, readLabel(task.label).run_title)
    }
    const parent = task.parentAttemptId ? state.attempts[task.parentAttemptId] : undefined
    const parentSession = parent && state.sessions[parent.sessionId]
    if (task.parentAttemptId && (!parent || parent.archived || parentSession?.status !== 'open' ||
      parentSession.attemptId !== parent.attemptId)) return reject('inactive-parent')
    const parentTags = parentSession ? readLabel(parentSession.name) : undefined
    if (parentSession && (parentSession.parentSessionId ||
      (parentTags?.master_session_id && parentTags.master_session_id !== parentSession.sessionId))) return reject('nested-delegation')
    if (parent && (state.tasks[parent.taskId]?.runId !== runId ||
        (by.name === 'desktop' && readLabel(task.label).master_session_id !== parent.sessionId))) return reject('parent-mismatch')
    // Keep existing IDs stable. Only collisions across runs require qualification.
    const local = (name: string) => {
      if (!Object.hasOwn(state.tasks, name) || state.tasks[name].runId === runId) return name
      return JSON.stringify([runId, name])
    }
    taskId = local(taskId)
    const chatClient = by.source === 'phone' || (by.source === 'mac' &&
      (by.name === 'desktop' || by.name.startsWith('project-launcher/')))
    const ordinaryChat = chatClient && !parent && body.kind === 'dispatch' && !readLabel(task.label).master_session_id
    const execution = executionFor(config, task.execution, !ordinaryChat)
    if (typeof execution === 'string') return reject(execution)
    execution.permissionMode = permission(parentSession, execution.permissionMode)
    if (!supportsPermission(config, execution)) return reject('permission-unsupported')
    const action = actionFor(state, { ...task, kind: 'dispatch', runId, taskId, execution, dependsOn: task.dependsOn?.map(local) })
    if (action?.type !== 'dispatch') return reject('unsupported-provider')
    const { title, conflict_policy, ...tags } = readLabel(task.label)
    if (parentSession) {
      tags.master_session_id = parentSession.sessionId
      tags.master_source = parentTags?.master_source === 'Mobile' ? 'Mobile' : 'Clef'
    } else if (tags.master_session_id) {
      tags.master_source = by.source === 'phone' ? 'Mobile' : by.name === 'cli' ?
        (['Antigravity', 'Codex', 'Claude Code'].includes(tags.master_source ?? '') ? tags.master_source : 'CLI') :
        by.name === 'desktop' ? 'Clef' : tags.master_source
    } else if (by.name === 'desktop' && !runId.startsWith('clef-external/')) tags.master_source = 'Clef'
    else if (ordinaryChat) tags.master_source = by.source === 'phone' ? 'Mobile' : 'Clef'
    action.runTitle = tags.run_title
    action.name = taskLabel({ ...tags, title: title ?? action.name, ...(title === action.name && { named: true }) })!
    const policy = !conflict_policy || conflict_policy === 'auto'
      ? config.workspaceConflictPolicy ?? 'parallel' : conflict_policy
    action.shared = task.isolation === 'shared' || policy === 'parallel' || policy === 'shared'
    action.analysis = task.taskIntent === 'analysis' || (task.taskIntent === 'review' && action.access === 'read-only')
    const writer = action.access !== 'read-only' && !action.analysis
    if (task.projectId) action.checkoutRoot = await repository(action.workspaceId)
    const root = action.checkoutRoot ?? action.workspaceId
    const conflict = writer && !action.shared && policy === 'worktree' && Object.values(state.turns).some(t =>
      busy(t) && !state.sessions[t.sessionId].analysis && state.sessions[t.sessionId].access === 'full' &&
      checkout(state.tasks[state.attempts[t.attemptId].taskId]) === root)
    if (task.isolation === 'worktree' || conflict) {
      if (by.source === 'phone') return reject('phone-worktree')
      const location = await allocateTree(workspace, action.workspaceId, action.attemptId, title || task.prompt.split('\n')[0])
      if (!location) return reject('git-required')
      action.workspaceId = location.cwd
      action.worktree = location.tree
    }
    return stage(state, { ...action, waitForNative, operationId: id }, now, changes, action.sessionId)
  }

  switch (body.kind) {
    case 'dispatch':
    case 'batch': {
      const parentId = body.kind === 'dispatch' ? body.parentAttemptId : body.tasks.find(t => t.parentAttemptId)?.parentAttemptId
      const parent = parentId && initial.attempts[parentId]
      const runId = parent && by.name !== 'desktop' ? initial.tasks[parent.taskId].runId : body.runId
      if (body.kind === 'dispatch') return dispatch(initial, body, runId, body.taskId, operationId)
      const reused = new Set(body.tasks.flatMap(t => t.sessionId && t.taskId ? [t.taskId] : []))
      if (body.tasks.some(t => t.sessionId && t.dependsOn?.length || t.dependsOn?.some(dep => reused.has(dep)))) {
        return reject('reuse-dependency-unsupported')
      }
      const batchId = randomUUID()
      const { maxParallel } = body
      const commit: Commit = { operationId, target: batchId, content: body, events: [], projections: [], outbox: [] }
      const next: Transition = { state: initial, events: [], effects: [], receipt: { operationId, status: 'accepted', at: now } }
      for (const [i, task] of body.tasks.entries()) {
        const plan = await dispatch(next.state, task, runId, task.taskId ?? randomUUID(), JSON.stringify([operationId, i]))
        if (!plan.next || !plan.commit || plan.result.status !== 'accepted') return { result: plan.result }
        const turn: BatchTurn = plan.next.state.turns[plan.result.turnId!]
        turn.batchId = batchId
        if (maxParallel) turn.maxParallel = maxParallel
        next.state = plan.next.state
        next.events.push(...plan.next.events)
        next.effects.push(...plan.next.effects)
        commit.events.push(...plan.commit.events)
        commit.projections!.push(...plan.commit.projections!)
        commit.outbox!.push(...plan.commit.outbox!)
        if (plan.commit.voidEffectIds?.length) (commit.voidEffectIds ??= []).push(...plan.commit.voidEffectIds)
      }
      const turns = batchTurns(next.state, batchId)
      const started = turns.slice(0, SNAPSHOT_PAGE_SIZE).map(t => t.attemptId)
      return { next, commit, result: { status: 'accepted', runId, batchId, started, state: 'started',
        more: turns.length > started.length, cursor: { host: localHost, stream: 'inbox/batch/' + batchId, generation: 1, seq: initial.maxDeliverySeq ?? 0 } } }
    }
    case 'continue':
      return resume(initial, body.sessionId, body.prompt, operationId, body.runId, body.runTitle?.trim() || undefined)
    case 'resume':
      if (initial.sessions[body.sessionId]?.attemptId !== body.attemptId) return reject('stale-attempt')
      if (body.execution || body.requestedPermission) {
        const previous = initial.sessions[body.sessionId].execution
        if (!previous) return reject('different-provider')
        const runner = owner(config, previous.routeId)
        if (body.execution && previous.routeId !== body.execution.routeId &&
          !(by.source === 'phone' && runner?.id === body.execution.routeId)) return reject('different-provider')
        const session = initial.sessions[body.sessionId]
        const mode = body.requestedPermission
        const parent = session.parentSessionId ? initial.sessions[session.parentSessionId] : undefined
        const user = by.source === 'phone' || (by.source === 'mac' && by.name === 'desktop')
        if (mode && mode !== 'read-only' && (!user || session.analysis || (session.parentSessionId && !parent) ||
          (session.access === 'read-only' && previous.permissionMode !== 'read-only') ||
          permission(parent, mode) !== mode)) return reject('permission-restricted')
        const next = body.execution
          ? executionFor(config, { ...body.execution, permissionMode: mode ?? previous.permissionMode, transport: previous.transport },
            by.source !== 'phone' || !!session.parentSessionId)
          : { ...previous }
        if (typeof next === 'string') return reject(next)
        // A model change must never change the session's permission or transport.
        next.permissionMode = mode ?? previous.permissionMode
        next.transport = previous.transport
        if (!supportsPermission(config, next)) return reject('permission-unsupported')
        return resume(initial, body.sessionId, body.prompt ?? '', operationId, undefined, undefined, next,
          mode ? mode === 'read-only' ? 'read-only' : 'full' : undefined)
      }
      return resume(initial, body.sessionId, body.prompt ?? '', operationId)
    case 'skipDependency': {
      const attempt = initial.attempts[body.attemptId]
      if (by.name !== 'desktop' || by.source !== 'mac' || !attempt) return reject('unknown-attempt')
      const { attemptId, turnId, dependencyAttemptId } = body
      return stage(initial, { type: 'skipDependency', attemptId, turnId, dependencyAttemptId, operationId },
        now, changes, attempt.sessionId)
    }
    case 'retry': {
      const attempt = initial.attempts[body.attemptId]
      if (!attempt) return reject('unknown-attempt')
      if (await held?.(initial.sessions[attempt.sessionId])) return reject('native-busy')
      const sessionId = randomUUID()
      return stage(initial, { type: 'retry', previousAttemptId: body.attemptId, attemptId: randomUUID(), sessionId,
        turnId: randomUUID(), input: initial.turns[attempt.currentTurnId].input, operationId }, now, changes, sessionId)
    }
    case 'resolveWaiting':
    case 'merge':
    case 'discard':
    case 'answer': {
      const key = body.decision
      const decision = initial.decisions[decisionId(key)]
      const sessionId = initial.attempts[key.attemptId]?.sessionId
      if (!decision || ('sessionId' in body && body.sessionId && body.sessionId !== sessionId)) return reject('unknown-request')
      const owner = initial.attempts[key.attemptId]
      if (!owner || owner.archived) return reject('archived')
      if (!decision.resolution && (initial.sessions[sessionId]?.attemptId !== key.attemptId ||
        owner.currentTurnId !== decision.turnId)) return reject('stale-attempt')
      if (body.kind === 'resolveWaiting' && !decision.resolution) {
        if (decision.status !== 'pending') return reject('inactive-request')
        const plan = stage(initial, { type: 'stop', sessionId, operationId }, now, changes, sessionId)
        plan.projections = [{ key: 'resolved/' + decisionId(key), state: { at: now, note: body.note ?? '' } }]
        return { ...plan, result: { status: 'accepted', sessionId, state: 'resolved' } }
      }
      if (body.kind === 'resolveWaiting') {
        return { result: { status: 'alreadyDecided', result: resultOf(decision.resolution!) } }
      }
      const detail = decision.request.detail
      const once = body.kind === 'answer' && body.answer.kind === 'approve' && body.answer.scope === 'session' &&
        detail?.kind === 'approval' && !detail.sessionApproval
      const action = decisionAction(once ? { ...body, answer: { kind: 'approve', scope: 'once' } } : body, by)!
      const plan = stage(initial, { ...action, operationId }, now, changes, sessionId)
      if (body.kind === 'answer' && plan.result.status === 'accepted') Object.assign(plan.result, { sessionId, attemptId: key.attemptId, turnId: decision.turnId,
        ...(once && { summary: '执行端不支持会话级批准，已仅批准本次' }),
        state: 'pending', cursor: { host: localHost, stream: 'inbox/attempt/' + key.attemptId, generation: 1, seq: initial.maxDeliverySeq ?? 0 } })
      return plan
    }
    case 'stop': {
      const action = actionFor(initial, body)
      if (!action) return reject('unknown-target')
      if ('attemptId' in body.target && action.type === 'stop') {
        const session = initial.sessions[action.sessionId]
        if (session.attemptId !== body.target.attemptId || session.status === 'archived') return reject('stale-attempt')
      }
      return stage(initial, { ...action, operationId }, now, changes, 'sessionId' in action ? action.sessionId : '')
    }
    case 'nameSession': {
      const { sessionId, title } = body
      if (!initial.sessions[sessionId]) return reject('unknown-session')
      const session = { ...initial.sessions[sessionId], name: taskLabel({ ...readLabel(initial.sessions[sessionId].name), title, named: title === initial.sessions[sessionId].execution?.routeId || undefined })! }
      const event: Event = { type: 'sessionChanged', session, operationId, at: now }
      const state = project(initial, event)
      const next: Transition = { state, events: [event], effects: [], receipt: { operationId, at: now, status: 'accepted' } }
      const runId = state.tasks[state.attempts[session.attemptId].taskId].runId
      return { next, result: { status: 'accepted', sessionId, state: 'named' },
        commit: { operationId, target: sessionId, content: body, projections: [{ key: 'session/' + sessionId, state: event }],
          events: [{ runId, sessionId, parentId: session.parentSessionId ?? readLabel(session.name).master_session_id ?? null, type: event.type, payload: event }] } }
    }
    case 'finishRun': {
      const { runId, summary } = body
      const run = initial.runs[runId]
      if (!run) return reject('unknown-run')
      const pending = run.taskIds.filter(id => busy(initial.turns[initial.attempts[initial.tasks[id].currentAttemptId].currentTurnId])).length
      if (pending) return { result: { status: 'accepted', state: 'pending', runId, pending } }
      return { result: { status: 'accepted', state: 'completed', runId },
        projections: [{ key: 'run/' + runId, state: { runId, status: 'completed', summary: summary ?? '', at: now } }] }
    }
    case 'worktree': {
      if (by.source === 'phone') return reject('phone-worktree')
      const prepared = await worktree(initial, store, workspace, body)
      if ('decision' in prepared && prepared.decision) {
        const key = prepared.decision
        const plan = stage(initial, { type: 'decide', key, by, operationId,
          response: { kind: body.action, preview: body.preview! } }, now, changes, body.sessionId)
        if (plan.result.status === 'accepted') plan.result = { status: 'pending', decision: key }
        return plan
      }
      if ('refresh' in prepared && prepared.refresh) {
        const plan = stage(initial, { ...prepared.refresh, operationId }, now, changes, body.sessionId)
        if (!plan.next) return plan
        return { ...plan, result: prepared.result, projections: prepared.projections }
      }
      return prepared
    }
    default:
      return reject('unsupported-operation')
  }
}

// Only an explicitly limited batch has a waiting list. The sent transition still checks for cancellation.
export function batchExecutor(run: (effect: Effect, execution: NonNullable<NativeSession['execution']>,
  resumeSessionId?: string) => Promise<unknown>) {
  const active = new Map<string, Set<Promise<unknown>>>()
  return async (effect: Effect, session: NativeSession, turn: Turn, cancel?:Promise<void>) => {
    const execute = () => run(effect, session.execution!, session.providerSessionId)
    const { batchId, maxParallel } = turn as BatchTurn
    if (effect.intent.kind !== 'start' || !maxParallel || !batchId) return execute()
    const jobs = active.get(batchId) ?? new Set()
    active.set(batchId, jobs)
    while (jobs.size >= maxParallel) {
      const stopped = Symbol()
      if (await Promise.race(cancel ? [...jobs,cancel.then(()=>stopped)] : jobs) === stopped) return
    }
    const job = execute()
    jobs.add(job)
    try {
      return await job
    } finally {
      jobs.delete(job)
      if (!jobs.size) active.delete(batchId)
    }
  }
}
