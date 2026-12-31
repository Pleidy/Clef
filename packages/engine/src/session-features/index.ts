import { randomUUID } from 'node:crypto'
import type { Command, Execution, SessionInfo } from '@clef/contracts'
import { checkout, project, taskStatus, transition, type Actor, type Change, type Effect, type State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import { localHost, readLabel } from '@clef/wire'
import { hasSnapshot, removeWorktree, repository, waitForRepository } from '@clef/workspace'
import { protectedPaths } from '../delete.ts'
import { permission } from '../commands/index.ts'
import { executionFor, settings, supportsPermission } from '../provider-env/settings.ts'
import { busy } from '../commands/queries.ts'
import { allocateTree, type Workspace } from '../commands/workspace.ts'
import { addProject, convert, projects, relocated, temporary } from '../projects/index.ts'
import { historyCommand } from './history.ts'
import { item, reject, type Jobs, type Plan } from './jobs.ts'
import type { NativeRuntime } from './native.ts'
import { publish } from './publish.ts'
import { advanceQueue, context, forTurn, history, turnVerification, journal, sessionChange, turnChange, type Message, type TurnData } from './state.ts'

type Body = Command['body']
type Normal = (body: Body) => Promise<Plan>

function mergePlan(state: State, taskId: string) {
  const ordered = new Set<string>()
  function visit(id: string) {
    if (ordered.has(id)) return
    const task = state.tasks[id]
    const turn = state.turns[state.attempts[task.currentAttemptId].currentTurnId]
    task.dependsOn.filter(dep => !turn.skippedDependencies?.includes(dep)).forEach(visit)
    ordered.add(id)
  }
  visit(taskId)
  return [...ordered].flatMap(id => {
    const task = state.tasks[id]
    if (!task.worktree) return []
    const attempt = state.attempts[task.currentAttemptId]
    const turn = state.turns[attempt.currentTurnId]
    const decision = Object.values(state.decisions).find(d => d.turnId === turn.turnId &&
      d.status === 'pending' && d.request.kind === 'worktree')
    const detail = decision?.request.detail
    return [{ taskId: id, sessionId: turn.sessionId, turnId: turn.turnId, merge: turn.merge,
      ...(detail?.kind === 'worktree' && { preview: detail.preview }) }]
  })
}

export function occupied(state: State, root: string) {
  const taskOf = (id: string) => state.tasks[state.attempts[id].taskId]
  return Object.values(state.turns).some(t => busy(t) && checkout(taskOf(t.attemptId)) === root) ||
    Object.values(state.effects).some(e => {
      if (e.intent.kind !== 'respond' || !('preview' in e.intent.response) ||
        e.status === 'confirmed' || e.status === 'void') return false
      const task = taskOf(e.attemptId)
      return checkout(task) === root || (task.checkoutRoot ?? task.worktree?.project) === root
    })
}

export async function planFeatures(directory: string, state: State, store: Store, workspace: Workspace,
  native: NativeRuntime & { clearQuick(turnId: string): void }, jobs: Jobs, body: Body, by: Actor, id: string, at: number, normal: Normal, requested?: Execution): Promise<Plan> {
  if (body.kind === 'projectList' || body.kind === 'projectAdd' ||
    body.kind === 'projectRename' || body.kind === 'projectRemove') {
    if (body.kind === 'projectAdd') {
      return jobs.schedule(id, body, 'projects', async () =>
        ({ progress: { state: 'completed', projectId: await addProject(body) } }))
    }
    const catalog = await projects(store, state, directory)
    if (body.kind === 'projectList') return item(catalog.list)
    if (!catalog.list.some(p => p.projectId === body.projectId)) return reject('unknown-project')
    return { result: { status: 'accepted', state: 'completed' },
      projections: [catalog.set(body.projectId, body.kind === 'projectRemove' ? null : body.name)] }
  }

  if (body.kind === 'merge' || (body.kind === 'worktree' && body.action === 'merge')) {
    const attempt = 'decision' in body ? state.attempts[body.decision.attemptId] :
      state.attempts[state.sessions[body.sessionId]?.attemptId]
    if (attempt && mergePlan(state, attempt.taskId).some(row => row.taskId !== attempt.taskId && row.merge !== 'merged' && row.merge !== 'discarded')) {
      return reject('merge-dependency')
    }
  }
  if (body.kind === 'dispatch' && body.sessionId && state.sessions[body.sessionId]) {
    if (body.dependsOn?.length) return reject('reuse-dependency-unsupported')
    // Only a desktop dispatch targeting the *current* task reconfigures it.
    // Reusing a session in another run continues to inherit its execution.
    if (by.source === 'mac' && by.name === 'desktop' && !body.parentAttemptId) {
      const { task, attempt } = context(state, body.sessionId)
      if (task.taskId === body.taskId) {
        if (task.runId !== body.runId) return reject('stale-attempt')
        return planFeatures(directory, state, store, workspace, native, jobs,
          { kind: 'resume', sessionId: body.sessionId, attemptId: attempt.attemptId, prompt: body.prompt },
          by, id, at, normal, body.execution)
      }
    }
    const request: Body = { kind: 'continue', sessionId: body.sessionId, runId: body.runId, runTitle: readLabel(body.label).run_title, prompt: body.prompt }
    return planFeatures(directory, state, store, workspace, native, jobs, request, by, id, at, normal)
  }
  if (!('sessionId' in body) || !body.sessionId || body.kind === 'dispatch' || body.kind === 'answer' ||
    body.kind === 'resolveWaiting' || body.kind === 'nameSession' || body.kind === 'worktree') return normal(body)

  const { sessionId } = body
  if (!state.sessions[sessionId]) return reject('unknown-session')
  const { session, attempt, task, turn } = context(state, sessionId)
  const { attemptId } = attempt
  const { workspaceId: cwd, worktree } = task
  const root = checkout(task)
  const { turnId } = turn
  const scratch = !session.projectId && temporary(directory, cwd)
  const projectId = scratch ? undefined : worktree?.project ?? cwd
  const queued = session.messages ?? []
  const steer = turn.status === 'running' && native.steer(turnId)
  const driver = native.driver(session)
  const compact = !!session.providerSessionId && !session.forkAt && !!session.commands &&
    (driver === 'codex' || session.commands.includes('compact'))
  const commands = (session.commands ?? []).filter(c => c !== 'compact' || compact)
  if (compact && driver === 'codex' && !commands.includes('compact')) commands.push('compact')
  const change = (value: string, changes: Change[], ref?: string): Plan => ({
    ...journal(state, id, at, sessionId, changes),
    result: { status: 'accepted', state: value, sessionId, attemptId, ref },
  })

  if (body.kind === 'quotaQueue') {
    const next = transition(state, { type: 'quotaQueue', operationId: id, sessionId, action: body.action }, at)
    if (next.receipt.status === 'rejected') return reject('not-queued')
    if (body.action === 'resume') {
      for (const peer of Object.values(state.sessions)) {
        if (peer.quotaPause && peer.execution?.routeId === session.execution?.routeId)
          advanceQueue(next, context(next.state, peer.sessionId).turn, at)
      }
    }
    return change('updated', next.events)
  }
  if (body.kind === 'sessionInfo') {
    const ownership = await native.ownership(session)
    const turns = history(state, sessionId)
    const files = new Set(attempt.artifacts.filter(a => a.kind === 'file').map(a => a.turnId))
    const verification = turns.filter(t => !files.has(t.turnId) && turnVerification(t)?.reason)
      .map(({ attemptId, turnId }) => ({ attemptId, turnId, kind: 'verification', ref: 'changes/' + turnId }))
    const info: SessionInfo = {
      ownership,
      sessionId, attemptId, runId: task.runId, projectId, workspaceId: cwd, worktree, status: session.status,
      providerSessionId: session.providerSessionId, forkedFrom: session.forkedFrom, queue: queued.map(({ messageId, prompt }) => ({ messageId, prompt })),
      capabilities: { commands, compact, steer: !!steer, fork: !!ownership?.fork && (!!turn.nativeId || !!ownership.holder) },
      artifacts: [...attempt.artifacts, ...verification],
      turns: await Promise.all(turns.map(async ({ turnId, input, status, checkpoint, merge, outcome,
        steers, restored, published, workspaceId, changes, fileConflicts, checkpointError, base, shadow }) =>
        ({ turnId, input, status, checkpoint, merge, outcome, steers, restored, published, fileConflicts, checkpointError,
          canRetryCheckpoint: checkpoint === 'failed' && !!base && await hasSnapshot(workspaceId, base, shadow),
          canUndo: (workspaceId === cwd || workspaceId === worktree?.project) && checkpoint === 'committed' && !!changes && !restored }))),
    }
    return item(info, sessionId)
  }
  if (body.kind === 'mergePlan') return item(mergePlan(state, task.taskId), sessionId)
  if (body.kind === 'archiveSession') {
    const next = transition(state, { type: 'archive', operationId: id, sessionId }, at)
    const { commit } = journal(state, id, at, sessionId, next.events)
    return { result: { status: 'accepted', sessionId, state: 'archived' }, next, commit }
  }
  if (body.kind === 'cleanupWorktree') {
    if (by.source === 'phone') return reject('phone-worktree')
    if (!worktree || task.currentAttemptId !== attemptId) return reject('workspace-unavailable')
    if (occupied(state, root) || turn.merge === 'conflict') return reject('workspace-busy')
    if (!attempt.archived && !['merged', 'discarded'].includes(turn.merge)) return reject('unreviewed-worktree')
    return jobs.schedule(id, body, root, async () => {
      const shared = await protectedPaths(directory, store, state, task.taskId)
      if (await shared(worktree.path)) throw Error('workspace-busy')
      await removeWorktree(worktree)
      return { progress: { state: 'completed' } }
    })
  }
  if (attempt.archived || session.status === 'archived') return reject('archived')
  if (body.kind === 'isolate') {
    if (by.source === 'phone') return reject('phone-worktree')
    const conflict = body.turnId === turnId && (turn.fileConflicts?.length || Object.values(state.decisions).some(d =>
      d.turnId === turnId && d.status === 'pending' && d.request.detail?.kind === 'approval' && d.request.detail.conflicts?.length))
    if (attemptId !== body.attemptId || (!conflict && turn.status !== 'queued') || turn.waitForNative || worktree) return reject('not-queued')
    const location = await allocateTree(workspace, cwd, attemptId, readLabel(session.name).title)
    if (!location) return reject('git-required')
    const { tree, cwd: path } = location
    const start = task.dependsOn.every(dep => turn.skippedDependencies?.includes(dep) || taskStatus(state, dep) === 'succeeded')
    const changes: Change[] = [
      { type: 'taskAdded', task: { ...task, workspaceId: path, worktree: tree } },
      { type: 'attemptChanged', attempt: { ...attempt, artifacts: attempt.artifacts.map(a =>
        a.kind === 'workspace' ? { ...a, ref: path } : a) } },
    ]
    if (conflict) {
      const nextTurnId = randomUUID()
      changes.push(sessionChange({ ...session, status: 'open', contextStart: nextTurnId, providerSessionId: undefined,
        commands: undefined, nativeHistory: undefined, forkNative: undefined, forkAt: undefined }))
      const moved = journal(state, id, at, sessionId, changes).next.state
      const next = transition(moved, { type: 'isolate', operationId: id, turnId, attemptId, nextTurnId }, at)
      return change(next.receipt.status === 'queued' ? 'queued' : 'started', [...changes, ...next.events], path)
    }
    changes.push(turnChange({ ...turn, workspaceId: path, workspaceOwnerTurnId: undefined, status: start ? 'starting' : 'queued' }))
    if (start) {
      const effect: Effect = { effectId: randomUUID(), turnId, sessionId, attemptId, workspaceId: path,
        status: 'unclaimed', recoveries: 0, intent: { kind: 'start', input: turn.input, access: session.access } }
      changes.push({ type: 'effectChanged', effect })
    }
    return change(start ? 'started' : 'queued', changes, path)
  }

  const steering = 'steer/' + turnId
  function sendNow(message: Message, fromQueue = false) {
    if (!steer || message.execution) return reject('steer-unavailable')
    const plan = jobs.schedule(id, body, steering, async () => {
      await waitForRepository(cwd)
      await steer(message)
      native.clearQuick(turnId)
      return { progress: { state: 'completed', sessionId }, update(current) {
        const prior: TurnData = current.turns[turnId]
        const changes = [turnChange({ ...prior, steers: [...prior.steers ?? [], message] })]
        if (fromQueue) {
          const {session} = context(current,sessionId)
          changes.push(sessionChange({...session,messages:session.messages?.filter(m=>m.messageId!==message.messageId)}))
        }
        return changes
      } }
    })
    if (plan.result.status==='accepted' && !fromQueue) plan.result.turnId = message.messageId
    return plan
  }
  if (body.kind === 'queueEdit' || body.kind === 'queueRemove' || body.kind === 'queueSendNow') {
    if (jobs.locked(steering)) return reject('steer-pending')
    if (turn.status === 'queued' && turnId === body.messageId) {
      if (body.kind === 'queueEdit') return change('edited', [turnChange({ ...turn, input: body.prompt })])
      if (body.kind === 'queueRemove') return normal({ kind: 'stop', target: { sessionId } })
      return reject('workspace-busy')
    }
    const message = queued.find(m => m.messageId === body.messageId)
    if (!message) return reject('not-queued')
    const rest = queued.filter(m => m !== message)
    if (body.kind === 'queueSendNow') return sendNow(message, true)
    const messages = body.kind === 'queueEdit' ? queued.map(m => m === message ? { ...m, prompt: body.prompt } : m) : rest
    return change(body.kind === 'queueEdit' ? 'edited' : 'removed', [sessionChange({ ...session, messages })])
  }

  if (jobs.locked(root) || jobs.locked(sessionId)) return reject('workspace-busy')
  if (body.kind === 'sessionCommand') {
    const name = body.command.replace(/^\//, '')
    if (!commands.includes(name)) return reject('unsupported-command')
    const request: Body = name === 'compact' ? { kind: 'compact', sessionId } :
      { kind: 'continue', sessionId, prompt: '/' + name + (body.args ? ' ' + body.args : '') }
    return planFeatures(directory, state, store, workspace, native, jobs, request, by, id, at, normal)
  }
  if (body.kind === 'continue' || body.kind === 'resume') {
    if (body.kind === 'resume' && body.attemptId !== attemptId) return reject('stale-attempt')
    if (body.kind === 'continue' && body.runId && body.runId !== task.runId) return normal(body)
    if (body.kind === 'resume' && (body.execution || body.requestedPermission) &&
      (turn.status !== 'ended' || queued.length || session.status !== 'open')) return reject('model-switch-unavailable')
    let execution: Execution | undefined
    if (requested) {
      const current = session.execution
      const mode = session.access === 'read-only' ? 'read-only' : current?.permissionMode === 'plan'
        ? 'plan' : requested.permissionMode ?? current?.permissionMode ?? 'full-access'
      const parent = session.parentSessionId ? state.sessions[session.parentSessionId] : undefined
      const config = settings(directory)
      const resolved = executionFor(config, { ...requested, permissionMode: permission(parent, mode),
        transport: requested.routeId === current?.routeId ? current.transport : undefined }, !!parent)
      if (typeof resolved === 'string') return reject(resolved)
      if (!supportsPermission(config, resolved)) return reject('permission-unsupported')
      execution = resolved
    }
    const prompt = body.prompt ?? '继续'
    const pause = session.quotaPause
    const switching = execution && execution.routeId !== session.execution?.routeId
    const waiting = pause?.resetsAt != null && at < pause.resetsAt && !switching
    if (waiting || busy(turn) && (turn.status !== 'ended' || !pause && queued.length)) {
      const message: Message = { messageId: randomUUID(), prompt, execution }
      if (!waiting && body.kind === 'resume' && body.mode === 'steer' && steer) return sendNow(message)
      const release = pause && !waiting
      const resumeQueued = release && turn.status === 'queued'
      const pending = resumeQueued && switching ? forTurn(session, { ...message, messageId: turnId }) : session
      const changes: Change[] = [sessionChange({ ...pending, quotaPause: release ? undefined : pause, messages: [...queued, message] })]
      if (resumeQueued) {
        const ready = project(state, { ...changes[0], operationId: id, at })
        changes.push(...transition(ready, {type:'schedule', operationId:id}, at).events)
      }
      const plan = change('queued', changes, message.messageId)
      // The ledger starts the plan only after the queue write commits.
      plan.start = () => native.clearQuick(turnId)
      Object.assign(plan.result, { turnId: message.messageId, runId: task.runId,
        cursor: { host: localHost, stream: 'inbox/turn/' + message.messageId, generation: 1, seq: state.maxDeliverySeq ?? 0 } })
      return plan
    }
    const restarting = session.status === 'stopped' || turn.status === 'interrupted'
    if (restarting || execution || pause) {
      const messages = [...queued]
      const message = !body.prompt && messages.length ? messages.shift()! : { messageId: randomUUID(), prompt, execution }
      const resumed = forTurn(session, message)
      const waitForNative = !!(await native.ownership(resumed))?.holder
      if (waitForNative && !(body.kind === 'resume' && body.mode === 'queue')) return reject('native-busy')
      const reopen = journal(state, id, at, sessionId, [sessionChange({ ...resumed, messages, status: 'open', quotaPause: undefined })])
      const previous = reopen.next.state
      const next = transition(restarting ? { ...previous, turns: { ...previous.turns, [turnId]: { ...turn, status: 'ended' } } } : previous,
        { type: 'nextTurn', waitForNative, previousTurnId: turnId, attemptId, operationId: id, input: message.prompt, turnId: message.messageId }, at)
      if (next.receipt.status === 'rejected') return reject(next.receipt.reason ?? 'inactive-turn')
      const update = journal(state, id, at, sessionId, [...reopen.next.events, ...next.events])
      return { ...update, result: { status: 'accepted', sessionId, attemptId, turnId: message.messageId,
        runId: task.runId, cursor: { host: localHost, stream: 'inbox', generation: 1, seq: state.maxDeliverySeq ?? 0 },
        state: next.receipt.status === 'queued' ? 'queued' : 'started' } }
    }
    return normal({ ...body, prompt })
  }
  if (body.kind === 'fork' || body.kind === 'compact') {
    const ownership = await native.ownership(session)
    if (ownership?.holder) {
      if (body.kind === 'compact') return reject('native-busy')
      if (!ownership.fork) return reject('context-unavailable')
      return historyCommand(state, store, native, jobs, id, body, true)
    }
  }
  if (busy(turn)) return reject('workspace-busy')
  switch (body.kind) {
    case 'retryCheckpoint': {
      const next = transition(state, { type: 'retryCheckpoint', operationId: id, attemptId, turnId: body.turnId }, at)
      if (next.receipt.status === 'rejected') return reject(next.receipt.reason!)
      return change('pending', next.events)
    }
    case 'convertProject':
      if (!scratch) return reject('already-project')
      return jobs.schedule(id, body, root, async () => {
        const path = await convert(cwd, body)
        const checkoutRoot = await repository(path)
        return { progress: { state: 'completed', projectId: path }, update: current => relocated(current, cwd, path, checkoutRoot) }
      })
    case 'fork':
    case 'rewind':
    case 'undo':
      return historyCommand(state, store, native, jobs, id, body)
    case 'compact':
      if (!compact) return reject('compact-unavailable')
      return jobs.schedule(id, body, sessionId, async () => {
        await native.run(session, cwd, { kind: 'compact' })
        return { progress: { state: 'completed', sessionId } }
      })
    case 'turnGit': {
      if (by.source === 'phone') return reject('phone-worktree')
      const selected = history(state, sessionId).find(t => t.turnId === body.turnId)
      if (!selected?.changes || !selected.changes.files.length && !selected.skipped?.length || selected.restored) return reject('no-changes')
      return jobs.schedule(id, body, undefined, save => publish(native, session, selected, body.git, save))
    }
    default:
      return normal(body)
  }
}
