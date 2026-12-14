import type { ServiceStatus } from '@clef/contracts'
import type { Action, State } from '@clef/orchestrator'

export async function reconcile(state: State, submit: (action: Action) => Promise<boolean>,
  reconnect: ReadonlyMap<string, unknown>, interrupted: Map<string, string>) {
  // Invalidate queues first. Releasing a workspace may otherwise schedule its successor.
  const current = Object.values(state.sessions).filter(session => session.status === 'open')
    .map(session => state.turns[state.attempts[session.attemptId].currentTurnId])
  for (const turn of current.sort((a, b) =>
    Number(b.status === 'queued') - Number(a.status === 'queued'))) {
    if (reconnect.has(turn.turnId)) continue
    if (turn.endedAt === undefined || (turn.status === 'ended' && state.sessions[turn.sessionId].process === 'alive')) {
      await submit({ type: 'processDied', sessionId: turn.sessionId, reason: interrupted.get(turn.turnId) ?? 'review' })
    }
  }
}

export function hostLoss(providerSessionId?: string) {
  return providerSessionId ? 'host-disconnected/' + providerSessionId : 'host-disconnected'
}

export function recoveryStatus(state: State) {
  const attention: ServiceStatus['attention'] = []
  for (const { sessionId, turnId, status, interruptionReason } of Object.values(state.turns)) {
    if (status !== 'interrupted') continue
    if (interruptionReason === 'incomplete-provider-output') {
      attention.push({ sessionId, turnId, reason: 'review' })
    } else if (interruptionReason === 'review' || interruptionReason === 'missingKey') {
      attention.push({ sessionId, turnId, reason: interruptionReason })
    } else if (interruptionReason?.startsWith('host-disconnected/')) {
      attention.push({ sessionId, turnId, reason: 'resumable',
        providerSessionId: interruptionReason.slice('host-disconnected/'.length) })
    } else {
      attention.push({ sessionId, turnId, reason: 'history' })
    }
  }
  return { tasks: Object.keys(state.tasks).length, attention }
}
