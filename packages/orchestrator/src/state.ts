import type { Execution, FileConflict, TurnChanges } from '@clef/contracts'
import type {
  Access, Artifact, DecisionKey, Delivery, Dispatch, Effect, OperationId, Outcome, Receipt, Request,
  Resolution, TurnRef,
} from './ports.ts'

export type Run = {
  runId: string
  taskIds: string[]
}

export type Task = {
  taskId: string
  runId: string
  runTitle?: string
  workspaceId: string
  checkoutRoot?: string
  worktree?: Dispatch['worktree']
  dependsOn: string[]
  currentAttemptId: string
}

export type Attempt = {
  attemptId: string
  taskId: string
  sessionId: string
  currentTurnId: string
  archived: boolean
  artifacts: Artifact[]
}

export type Session = {
  sessionId: string
  attemptId: string
  parentSessionId?: string
  name: string
  execution?: Execution
  access: Access
  quotaPause?: { resetsAt?: number; auto: boolean }
  shared?: boolean
  analysis?: boolean
  status: 'open' | 'stopped' | 'archived'
  process: 'unknown' | 'alive' | 'dead'
}

export type Turn = TurnRef & {
  stoppedBy?: string
  includeUpstream?: boolean
  skippedDependencies?: string[]
  workspaceOwnerTurnId?: string
  waitForNative?: true
  sessionId: string
  workspaceId: string
  input: string
  status: 'queued' | 'starting' | 'running' | 'waiting' | 'responding' | 'ended'
    | 'interrupted' | 'stopped' | 'archived'
  startedAt?: number
  endedAt?: number
  interruptionReason?: string
  outcome?: Outcome
  base?: string
  concurrent?: string[]
  writtenFiles?: string[]
  writtenAt?: Record<string, number>
  writerTitle?: string
  fileConflicts?: FileConflict[]
  checkpointError?: string
  changes?: TurnChanges
  skipped?: string[]
  checkpoint: 'none' | 'pending' | 'committed' | 'failed'
  merge: 'unavailable' | 'ready' | 'merged' | 'conflict' | 'discarded'
}

export type Decision = {
  request: Request
  turnId: string
  requestedAt: number
  deliveredAt?: number
  status: 'pending' | 'decided' | 'delivered' | 'void'
  resolution?: Resolution
  reason?: string
}

type Operation = {
  digest: string
  receipt: Receipt
}

export type State = {
  runs: Record<string, Run>
  tasks: Record<string, Task>
  attempts: Record<string, Attempt>
  sessions: Record<string, Session>
  turns: Record<string, Turn>
  queue: string[]
  decisions: Record<string, Decision>
  effects: Record<string, Effect>
  maxDeliverySeq?: number
  deliveries: Delivery[]
  operations: Record<OperationId, Operation>
}

export function initialState(): State {
  return {
    runs: {}, tasks: {}, attempts: {}, sessions: {}, turns: {}, queue: [],
    decisions: {}, effects: {}, deliveries: [], operations: {},
  }
}

export function decisionId({ requestId, attemptId, revision }: DecisionKey): string {
  return JSON.stringify([requestId, attemptId, revision])
}

export type Change =
  | { type: 'taskAdded'; task: Task }
  | { type: 'attemptChanged'; attempt: Attempt }
  | { type: 'sessionChanged'; session: Session }
  | { type: 'turnChanged'; turn: Turn }
  | { type: 'decisionChanged'; decision: Decision }
  | { type: 'effectChanged'; effect: Effect }
  | { type: 'delivered'; delivery: Delivery }
  | { type: 'operationRecorded'; operation: Operation }

export type Event = Change & { operationId: OperationId; at: number }

// Projection and replay use exactly the same ordered changes.
export function project(state: State, event: Event): State {
  switch (event.type) {
    case 'taskAdded': {
      const { task } = event
      const { taskId, runId } = task
      const taskIds = [...(state.runs[runId]?.taskIds ?? []), taskId]
      return {
        ...state,
        runs: { ...state.runs, [runId]: { runId, taskIds } },
        tasks: { ...state.tasks, [taskId]: task },
      }
    }
    case 'attemptChanged': {
      const { attempt } = event
      const task = state.tasks[attempt.taskId]!
      const tasks = state.attempts[attempt.attemptId] ? state.tasks : {
        ...state.tasks,
        [task.taskId]: { ...task, currentAttemptId: attempt.attemptId },
      }
      return { ...state, tasks, attempts: { ...state.attempts, [attempt.attemptId]: attempt } }
    }
    case 'sessionChanged':
      return { ...state, sessions: { ...state.sessions, [event.session.sessionId]: event.session } }
    case 'turnChanged': {
      const { turn } = event
      let queue = state.queue
      if (turn.status === 'queued') {
        if (!queue.includes(turn.turnId)) queue = [...queue, turn.turnId]
      }
      else if (state.turns[turn.turnId]?.status === 'queued') queue = queue.filter(id => id !== turn.turnId)
      return { ...state, queue, turns: { ...state.turns, [turn.turnId]: turn } }
    }
    case 'decisionChanged':
      return {
        ...state,
        decisions: { ...state.decisions, [decisionId(event.decision.request)]: event.decision },
      }
    case 'effectChanged':
      return { ...state, effects: { ...state.effects, [event.effect.effectId]: event.effect } }
    case 'delivered':
      return { ...state, deliveries: [...state.deliveries, event.delivery] }
    case 'operationRecorded':
      return { ...state, operations: { ...state.operations, [event.operationId]: event.operation } }
  }
}

// An isolated task writes its own checkout. Its original root is the merge target.
export function checkout(task: Task) {
  return task.worktree?.path ?? task.checkoutRoot ?? task.workspaceId
}

export function taskStatus(state: State, taskId: string) {
  const attempt = state.attempts[state.tasks[taskId]!.currentAttemptId]!
  const turn = state.turns[attempt.currentTurnId]!
  return turn.outcome?.work ?? turn.status
}

export function runStatus(state: State, runId: string) {
  const statuses = state.runs[runId]!.taskIds.map(id => taskStatus(state, id))
  if (statuses.every(s => s === 'succeeded')) return 'succeeded'
  if (statuses.includes('failed')) return 'failed'
  if (statuses.includes('waiting') || statuses.includes('unknown')) return 'waiting'
  if (statuses.every(s => s === 'archived' || s === 'stopped' || s === 'succeeded')) return 'stopped'
  return 'active'
}
