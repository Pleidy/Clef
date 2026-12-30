import type { Cursor, DecisionKey as Decision, OperationId, Receipt as WireReceipt } from '@clef/contracts'
import type { Clock, Json } from '@clef/wire'

export type { Clock, Cursor, Decision, Json, OperationId }

export type DecisionChange =
  | (Decision & { action: 'open'; expiresAt?: number })
  | (Decision & { action: 'answer'; actor: string; value: Json })
  | (Decision & { action: 'cancel' | 'deliver' })
  | { action: 'endAttempt'; attemptId: string }

export interface DecisionRecord extends Decision {
  state: 'pending' | 'decided' | 'delivered' | 'cancelled' | 'expired'
  expiresAt: number | null
  actor: string | null
  decidedAt: number | null
  value: Json
}

export interface StoreEvent {
  runId: string
  parentId: string | null
  sessionId: string
  type: string
  payload: Json
}

export interface EventQuery {
  attemptIds?: string[]
  type?: string
  runId?: string
  parentId?: string
  sessionId?: string
  after?: number
  limit?: number
}

export interface Projection {
  key: string
  state: Json
}

export interface Effect {
  id: string
  payload: Json
}

export interface OutboxItem extends Effect {
  operationId: OperationId
  state: 'unclaimed' | 'sent' | 'confirmed' | 'void'
}

export interface Delivery {
  id: string
  inbox: string
  payload: Json
}

export interface Purge {
  sessions: string[], attempts: string[], turns: string[], tasks: string[], runs: string[],
  decisions: string[], effects: string[], deliveries: string[], batches: Record<string,string[]>,
  cleanup: string, files: Json
}
export interface Commit {
  ephemeral?: boolean
  purge?: Purge
  operationId: OperationId
  target: string
  content: Json
  wire?: WireReceipt
  acknowledge?: { consumerId: string; resultId: string }
  claimEffectId?: string
  voidEffectIds?: string[]
  decision?: DecisionChange
  confirmEffectId?: string
  events: StoreEvent[]
  projections?: Projection[]
  outbox?: Effect[]
  deliveries?: Delivery[]
  cursor?: Cursor
}

export interface Receipt {
  removedOperations?:string[]
  operationId: OperationId
  target: string
  digest: string
  accepted: boolean
  lastSeq: number | null
  wire?: WireReceipt
  decision?: DecisionRecord
}

export type CacheFile =
  | { kind: 'temporary' | 'index'; id: string }
  | { kind: 'replay'; id: string; expiresAt: number }

export interface TriggerEvent {
  id: string
  source: string
  action: 'app.install_local' | 'session.start' | 'notify'
  requestDigest: string
  status: 'pending_approval' | 'running' | 'succeeded' | 'rejected' | 'denied' | 'expired' | 'failed'
  decision: 'deny' | 'confirm' | 'auto'
  revision: number
  summary: Record<string, unknown> | null
  payload: unknown
  result: unknown
  error: string | null
  decidedBy: string | null
  decidedAt: number | null
  expiresAt: number
  createdAt: number
  updatedAt: number
}
