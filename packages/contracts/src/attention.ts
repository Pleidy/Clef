import type { DecisionKey } from './decision.ts'

export function reminderId({ requestId, attemptId, revision }: DecisionKey) {
  return JSON.stringify([requestId, attemptId, revision])
}
export const failureId = (turn: string, agent?: string) => JSON.stringify(['failure', turn, agent])
export function notedTurn(turn:string,noted:readonly string[]) {
  return noted.includes(failureId(turn)) ||
    ['interrupted','unknown'].some(state=>noted.includes(JSON.stringify(['waiting',turn,state])))
}
type Subject = {
  state?: string, turnId?: string, currentTurn?: string, pendingKeys?: string[], pending?: number,
  checks?: string, checksFailed?: boolean, merge?: string, mergeState?: string, attention?: boolean,
  reused?: boolean, agentId?: string, childId?: string
}

// Acknowledgement affects reminders only. Never synthesize an answer or change the execution record.
export function attentionFor(row: Subject, noted: readonly string[] = []) {
  const turn = row.currentTurn ?? row.turnId ?? ''
  const merge = row.mergeState ?? row.merge
  const failed = row.state === 'failed' || row.checksFailed || row.checks === 'failed'
  const requests = row.reused ? [] : row.pendingKeys ?? []
  const pending = requests.find(key => !noted.includes(key))
  if (pending) return { phase: 'waiting', key: pending } as const
  if (!row.reused && !requests.length && (row.state === 'interrupted' || row.state === 'unknown')) {
    const key = failureId(turn)
    const seen = notedTurn(turn,noted)
    return { phase: seen ? 'quiet' : 'waiting', key } as const
  }
  if (failed) {
    const key = failureId(turn, row.agentId ?? row.childId)
    return { phase: noted.includes(key) ? 'completed' : 'failed', key } as const
  }
  if (!row.reused && (requests.length || row.pending || row.attention || merge === 'ready' || merge === 'conflict' ||
      ['waiting', 'unknown', 'interrupted'].includes(row.state ?? ''))) {
    const key = requests[0] ?? JSON.stringify(['waiting', turn, merge === 'ready' || merge === 'conflict' ? merge : row.state])
    return { phase: noted.includes(key) ? 'quiet' : 'waiting', key } as const
  }
  return { phase: ['queued','starting','running','responding'].includes(row.state ?? '') ? 'running' : 'completed', key: undefined } as const
}
