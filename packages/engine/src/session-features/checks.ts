import type { Verification } from '@clef/product'
import { evidence } from '../commands/provider.ts'
import { frames } from '../files/tools.ts'
import type { TurnData } from './state.ts'

// Keep the journal and its original evidence intact. Re-evaluate only old failures
// for which the archive still contains the recorded commands in order.
const corrected = new WeakMap<Verification, Verification>()

export function displayedChecks(turn: TurnData) {
  return (turn.verification && corrected.get(turn.verification)?.checks) ?? turn.outcome?.checks
}

export function displayedVerification(value?: Verification) {
  return value && (corrected.get(value) ?? value)
}

export async function restoreChecks(directory: string, turns: TurnData[]) {
  const candidates = turns.filter(t => t.outcome?.checks === 'failed' && t.verification?.reason === 'failed' &&
    !t.verification.failure && t.verification.evidence.some(e => e.result === 'failed'))
  // Bound work on startup even for long-lived stores with large output archives.
  for (const turn of candidates.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)).slice(0, 12)) {
    const prior = turn.verification!
    const log = evidence()
    try {
      for await (const frame of frames(directory, turn.turnId, undefined, 4 * 1024 * 1024)) log.observe(frame)
      const next = log.result(true, '').verification
      if (!next || !next.reason && next.checks !== 'passed') continue
      let index = 0
      let expanded = false
      const complete = prior.evidence.every(old => {
        while (index < next.evidence.length) {
          const item = next.evidence[index++]
          if (item.exitCode !== old.exitCode || item.durationMs !== old.durationMs) continue
          if (item.command === old.command) return true
          if (item.command.startsWith(old.command + ' && ') && item.result === old.result) {
            if (old.result === 'failed') expanded = true
            return true
          }
        }
        return false
      })
      if (complete && (next.failure || expanded)) corrected.set(prior, next)
    } catch {
      // Missing or damaged archives must not prevent the ledger from opening.
    }
  }
}
