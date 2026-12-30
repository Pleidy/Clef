import { readLabel } from '@clef/wire'
import type { EngineContext } from '../control.ts'

type State = ReturnType<EngineContext['ledger']['desktopState']>
type Target = {
  sessionId?: string; runId?: string; attemptId?: string; batchId?: string; turnId?: string
  masterSessionId?: string; ref?: string; stream?: string; wait?: boolean
}

export function sessionOwner(state: State, target: Target) {
  const { sessions, attempts, tasks, turns } = state
  const owners = new Set<string>()
  function add(id?: string) {
    const task = id && tasks[attempts[id]?.taskId]
    if (task) owners.add(task.worktree?.project ?? task.workspaceId)
  }
  let { sessionId, runId, attemptId, batchId, turnId, masterSessionId, ref, stream } = target
  if (stream) {
    const match = (target.wait ? /^inbox\/(turn|attempt|batch|sessions|run)\/(.+)$/s :
      /^(session|attempt|run)\/(.+)$/s).exec(stream)
    if (match) {
      const [, kind, id] = match
      if (kind === 'sessions') {
        for (const sid of JSON.parse(id)) {
          if (!sessions[sid]) return { project: null, projects: [] }
          add(sessions[sid].attemptId)
        }
      } else if (kind === 'run') runId = id
      else if (kind === 'batch') batchId = id
      else if (kind === 'turn') turnId = id
      else if (kind === 'session') sessionId = id
      else attemptId = id
    }
  }
  if (ref) {
    if (ref.startsWith('session/') || ref.startsWith('execution/')) sessionId = ref.slice(ref.indexOf('/') + 1)
    else if (ref.startsWith('batch/')) batchId = ref.slice(6)
    else if (/^(outcome|report)\//.test(ref)) turnId = ref.slice(ref.indexOf('/') + 1)
    else {
      const delivery = state.deliveries.find(d => d.deliveryId === ref)
      if (delivery) attemptId = delivery.attemptId
      else if (/^(changes|diff|merge-review)\//.test(ref)) turnId = ref.split('/')[1]
    }
  }
  if (sessionId) add(sessions[sessionId]?.attemptId)
  if (attemptId) add(attemptId)
  if (turnId) {
    add(turns[turnId]?.attemptId)
    if (!turns[turnId]) for (const session of Object.values(sessions)) {
      if ((session as { messages?: { messageId: string }[] }).messages?.some(m => m.messageId === turnId)) add(session.attemptId)
    }
  }
  if (batchId) for (const turn of Object.values(turns)) {
    if ('batchId' in turn && turn.batchId === batchId) add(turn.attemptId)
  }
  if (runId) {
    masterSessionId = readLabel(runId).master_session_id
    for (const id of state.runs[runId]?.taskIds ?? []) add(tasks[id].currentAttemptId)
  }
  if (masterSessionId) for (const session of Object.values(sessions)) {
    if (readLabel(session.name).master_session_id === masterSessionId) add(session.attemptId)
  }
  const projects = [...owners]
  return { project: projects[0] ?? null, projects }
}
