import { randomUUID } from 'node:crypto'
import type { Command, FeatureProgress } from '@clef/contracts'
import { checkout, digest, type Change, type State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import { readLabel, taskLabel } from '@clef/wire'
import { restorePlan, withRepository } from '@clef/workspace'
import { reject, type Jobs, type Plan, type Run } from './jobs.ts'
import type { NativeRuntime } from './native.ts'
import { context, history, voidReviews, sessionChange, turnChange, type SessionData, type TurnData } from './state.ts'

type Body = Extract<Command['body'], { kind: 'fork' | 'undo' | 'rewind' }>
type Thread = Pick<SessionData, 'providerSessionId' | 'forkAt' | 'forkNative'>

function supported(native: NativeRuntime, session: SessionData, last?: TurnData) {
  if (!last) return true
  return !!(session.providerSessionId && last.nativeId && ['codex', 'claude'].includes(native.driver(session) ?? ''))
}

// Preserve the original thread through the file operation. On Claude the CLI
// creates the new session on its first --resume --fork-session invocation.
async function cut(native: NativeRuntime, session: SessionData, last?: TurnData): Promise<Thread> {
  if (!last) return { providerSessionId: undefined, forkAt: undefined }
  if (native.driver(session) === 'claude') return { providerSessionId: session.providerSessionId, forkAt: last.nativeId }
  const providerSessionId = await native.run(session, last.workspaceId, { kind: 'fork', lastTurnId: last.nativeId! })
  return { providerSessionId, forkAt: undefined }
}

function fork(state: State, source: string, turns: TurnData[], thread: Thread, title?: string) {
  const { session, task } = context(state, source)
  const sessionId = randomUUID()
  const taskId = randomUUID()
  const attemptId = randomUUID()
  const retained = turns.map(t => ({
    sessionId, attemptId, turnId: randomUUID(), workspaceId: task.workspaceId,
    status: 'ended' as const, input: t.input, outcome: t.outcome, nativeId: t.nativeId, steers: t.steers,
    startedAt: t.startedAt, endedAt: t.endedAt, checkpoint: 'none' as const, merge: 'unavailable' as const,
  }))
  const label = readLabel(session.name)
  const nextTitle = title ?? (label.title || session.execution?.routeId || '会话') + ' · 分叉'
  const last = retained.at(-1)!
  const changes: Change[] = [
    { type: 'taskAdded', task: { runId: task.runId, taskId, workspaceId: task.workspaceId, checkoutRoot: checkout(task),
      currentAttemptId: attemptId, dependsOn: [] } },
    sessionChange({ ...session, ...thread, sessionId, attemptId, messages: [], process: 'dead', status: 'open',
      name: taskLabel({ ...label, title: nextTitle, named: nextTitle === session.execution?.routeId || undefined })!,
      forkedFrom: { sessionId: source, turnId: turns.at(-1)!.turnId } }),
    { type: 'attemptChanged', attempt: { attemptId, taskId, sessionId, currentTurnId: last.turnId,
      archived: false, artifacts: [{ attemptId, turnId: last.turnId, kind: 'workspace', ref: task.workspaceId }] } },
    ...retained.map(turnChange),
  ]
  return { progress: { state: 'completed' as const, sessionId }, update: () => changes }
}

export async function historyCommand(state: State, store: Store, native: NativeRuntime, jobs: Jobs,
  operationId: string, body: Body, forkNative = false): Promise<Plan> {
  const { sessionId, kind } = body
  const { session, task } = context(state, sessionId)
  const turns = history(state, sessionId)
  const index = forkNative ? turns.length - 1 : body.turnId ? turns.findIndex(t => t.turnId === body.turnId) :
    turns.findLastIndex(t => t.outcome?.work === 'succeeded')
  if (index < 0) return reject('unknown-turn')
  const last = turns[kind === 'fork' ? index : index - 1]
  const acpFork = kind === 'fork' && last === turns.at(-1) && !!session.providerSessionId &&
    last?.nativeId === session.providerSessionId && ['opencode', 'agy', 'dsh'].includes(native.driver(session) ?? '')
  if (kind !== 'undo' && !forkNative && !acpFork && !supported(native, session, last)) return reject('context-unavailable')
  const cwd = kind === 'undo' && turns[index].workspaceId === task.worktree?.project ? turns[index].workspaceId : task.workspaceId
  if (kind === 'fork') {
    return jobs.schedule(operationId, body, sessionId, async () => {
      const retained = turns.slice(0,index+1)
      const thread = forkNative ? { providerSessionId: session.providerSessionId, forkNative: true as const } : await cut(native,session,last)
      const result = fork(state,sessionId,retained,thread,body.title)
      const copies = result.update().filter(change=>change.type==='turnChanged')
      const projections = []
      for (const [i,turn] of retained.entries()) {
        const ref = await store.projection('attachments/'+turn.turnId)
        if (ref) projections.push({key:'attachments/'+copies[i].turn.turnId,state:ref.state})
      }
      return {...result,projections}
    })
  }

  const selected = kind === 'undo' ? [turns[index]] : turns.slice(index)
  const revertFiles = kind === 'undo' || body.revertFiles !== false
  if (kind === 'undo' && (selected[0].checkpoint !== 'committed' || selected[0].restored)) return reject('checkpoint-unavailable')
  if (revertFiles && selected.some(t => t.workspaceId !== cwd || t.checkpoint === 'failed' ||
    (t.checkpoint === 'committed' && !t.changes))) return reject('checkpoint-unavailable')
  const turnIds = selected.map(t => t.turnId)
  const snapshots = revertFiles ? selected.flatMap(t => t.checkpoint === 'committed' && t.changes && !t.restored
    ? [{ changes: t.changes, shadow: t.shadow }] : []) : []
  const token = digest({ sessionId, kind, revertFiles, turnIds, snapshots, last: last?.nativeId, cwd })
  if (body.previewRef) {
    const recorded = (await store.projection('restore/' + body.previewRef))?.state
    if (recorded !== token) return reject('stale-preview')
  }
  const restore: Run = async () => {
    const plan = snapshots.length ? await restorePlan(cwd, snapshots, body) : undefined
    const progress: FeatureProgress = { state: 'completed', sessionId, turnIds, files: plan?.files ?? [],
      possibleFiles: plan?.possibleFiles, conflicts: plan?.conflicts }
    if (!body.previewRef) return { progress, projections: [{ key: 'restore/' + ref, state: token }] }
    if (plan?.unresolved) return { progress: { ...progress, state: 'failed', reason: 'file-conflict' } }
    const thread = kind === 'rewind' ? await cut(native, session, last) : undefined
    await plan?.apply()
    return {
      progress,
      update(current: State) {
        const changes = turnIds.map(id => turnChange({ ...current.turns[id], ...(plan?.changed && { restored: true }), hidden: kind === 'rewind' }))
        if (thread) changes.push(...voidReviews(current, turnIds, 'rewind'), sessionChange({ ...current.sessions[sessionId], ...thread }))
        return changes
      },
    }
  }
  const job = jobs.schedule(operationId, body, undefined, save =>
    snapshots.length && body.previewRef ? withRepository(cwd, () => restore(save)) : restore(save))
  const ref = job.result.status === 'accepted' && job.result.ref
  return job
}
