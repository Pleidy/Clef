import type { Decision, DecisionKey } from './decision.ts'

export function reminderId({ requestId, attemptId, revision }: DecisionKey) {
  return JSON.stringify([requestId, attemptId, revision])
}
export const failureId = (turn: string, agent?: string) => JSON.stringify(['failure', turn, agent])
export function notedTurn(turn:string,noted:readonly string[]) {
  return noted.includes(failureId(turn)) ||
    ['interrupted','unknown'].some(state=>noted.includes(JSON.stringify(['waiting',turn,state])))
}
// Reviews remain available in the worktree panel after a turn has finished.
// Only an outstanding request that suspends execution needs an answer now.
export function blockingDecision(decision: Decision, state?: string) {
  return decision.state.status === 'pending' && (decision.prompt.kind !== 'worktree' || state === 'waiting')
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
  // Checks describe individual commands, independently of the outcome of the turn.
  // A ready worktree can be reviewed later and does not hold up the next turn.
  const reviewing = merge === 'ready' && row.state !== 'waiting'
  const requests = row.reused || reviewing ? [] : row.pendingKeys ?? []
  const pending = requests.find(key => !noted.includes(key))
  if (pending) return { phase: 'waiting', key: pending } as const
  if (!row.reused && !requests.length && (row.state === 'interrupted' || row.state === 'unknown')) {
    const key = failureId(turn)
    const seen = notedTurn(turn,noted)
    return { phase: seen ? 'quiet' : 'waiting', key } as const
  }
  if (!row.reused && row.state === 'failed') {
    const key = failureId(turn, row.agentId ?? row.childId)
    return { phase: noted.includes(key) ? 'completed' : 'failed', key } as const
  }
  if (!row.reused && !reviewing && (requests.length || row.pending || merge === 'conflict' || row.state === 'waiting')) {
    const key = requests[0] ?? JSON.stringify(['waiting', turn, merge === 'conflict' ? merge : row.state])
    return { phase: noted.includes(key) ? 'quiet' : 'waiting', key } as const
  }
  return { phase: ['queued','starting','running','responding'].includes(row.state ?? '') ? 'running' : 'completed', key: undefined } as const
}
