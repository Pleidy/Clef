// JSON messages at the engine boundary. Operation IDs are scoped by the caller.
import type { Answer, Decision, DecisionKey, Execution, MergePreview, OperationId, Turn, TurnChanges, WorktreeDecision } from '@clef/contracts'
export type { DecisionKey, OperationId }
export type Access = 'full' | 'read-only'

export type TurnRef = Pick<Turn, 'attemptId' | 'turnId'>

export type Actor = {
  source: 'mac' | 'phone' | 'notification' | 'main'
  name: string
}

export type Response =
  | { kind: 'approve'; scope?: 'once' | 'session'; conflict?: 'overwrite' | 'wait' }
  | { kind: 'answer'; text: string }
  | Extract<Answer, { kind: 'form' | 'reject' }>
  | WorktreeDecision

export type Resolution = {
  by: Actor
  response: Response
  at: number
}

export type Artifact = {
  attemptId: string
  turnId: string
  kind: 'workspace' | 'file' | 'commit' | 'pr' | 'verification'
  ref: string
}

export type Outcome = {
  work: 'succeeded' | 'failed' | 'unknown'
  checks: 'passed' | 'failed' | 'not-run'
  summary: string
}

export type Request = DecisionKey & {
  kind: Decision['prompt']['kind']
  prompt: string
  stepId?: string
  detail?: Decision['prompt']
  writePaths?: string[]
  provider?: { host: string; channelId?: string; id: string | number; sessionId: string; turnId: string; method?: string }
  expiresAt?: number
}

export type DeliveryBody =
  | { kind: 'completion'; outcome: Outcome }
  | { kind: 'question'; request: Request }
  | { kind: 'escalation'; message: string }

export type Delivery = TurnRef & DeliveryBody & {
  deliveryId: string
  runId: string
  sessionId: string
  name: string
  recipientSessionId: string
  at: number
}

export type Intent =
  | { kind: 'start'; input: string; access: Access }
  | { kind: 'respond'; key: DecisionKey; response: Response }
  | { kind: 'checkpoint' }
  | { kind: 'stop' }

export type Effect = TurnRef & {
  effectId: string
  sessionId: string
  workspaceId: string
  intent: Intent
  status: 'unclaimed' | 'sent' | 'confirmed' | 'pending-reconciliation' | 'void'
  recoveries: number
  inputSeq?: number
  reason?: string
}

export type Todo = Effect | { intent: { kind: 'query' }; effectId: string }

export type Receipt = {
  operationId: OperationId
  at: number
  status: 'accepted' | 'queued' | 'conflict' | 'rejected' | 'already-decided' | 'pending-reconciliation'
  reason?: string
  resolution?: Resolution
}

export type Dispatch = TurnRef & {
  type: 'dispatch'
  runId: string
  runTitle?: string
  taskId: string
  workspaceId: string
  checkoutRoot?: string
  worktree?: { project: string; path: string; branch: string }
  includeUpstream?: boolean
  dependsOn?: string[]
  sessionId: string
  name: string
  waitForNative?: boolean
  shared?: boolean
  analysis?: boolean
  parentSessionId?: string
  execution?: Execution
  access?: Access
  input: string
}

export type Action =
  | Dispatch
  | { type: 'schedule' }
  | { type: 'quotaQueue'; sessionId: string; action: 'auto' | 'manual' | 'resume' }
  | ({ type: 'skipDependency'; dependencyAttemptId: string } & TurnRef)
  | ({ type: 'retry'; previousAttemptId: string; sessionId: string; input: string } & TurnRef)
  | ({ type: 'isolate'; nextTurnId: string } & TurnRef)
  | ({ type: 'filesWritten'; paths: string[]; title?: string } & TurnRef)
  | ({ type: 'retryCheckpoint' } & TurnRef)
  | ({ type: 'nativeReleased' } & TurnRef)
  | ({ type: 'nextTurn'; waitForNative?: boolean; access?: 'full' | 'read-only'; execution?: Execution; previousTurnId: string; input: string } & TurnRef)
  | ({
    type: 'finish'
    quotaPause?: { resetsAt?: number; auto: boolean }
    providerExited?: true
    completed: boolean | null
    checks: Outcome['checks']
    summary: string
    artifacts?: Pick<Artifact, 'kind' | 'ref'>[]
  } & TurnRef)
  | ({ type: 'mergeReady' | 'merged'; preview?: MergePreview } & TurnRef)
  | ({ type: 'ask'; request: Request; assisted?: true } & TurnRef)
  | { type: 'decide'; key: DecisionKey; by: Actor; response: Response }
  | { type: 'revoke'; key: DecisionKey }
  | ({ type: 'escalate'; message: string } & TurnRef)
  | { type: 'stopRun'; runId: string }
  | { type: 'stop' | 'archive'; sessionId: string }
  | { type: 'processDied'; sessionId: string; reason: string; recovering?: boolean }
  | { type: 'sent' | 'unknown'; effectId: string; inputSeq?: number; waitForNative?: boolean }
  | { type: 'confirmed'; effectId: string; commit?: string; base?: string; changes?: TurnChanges; skipped?: string[]; checkpointError?: string
      checkpoint?: 'none' | 'failed'; merge?: 'merged' | 'discarded' | 'conflict' | 'stale' | 'review'; preview?: MergePreview }
  | { type: 'recover'; maxRecoveries?: number }

export type Command = Action & { operationId: OperationId }
