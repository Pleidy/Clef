import { toolUpdates } from '@clef/product'
import type { NativeEvidence } from '../session-features/state.ts'
import type { Action, Session, State, Transition } from '@clef/orchestrator'

export type ProviderAction = Action & NativeEvidence & { providerSessionId?: string; endedTurnId?: string }
export type NativeSession = Session & { providerSessionId?: string }

// Keep the native thread on the same journaled session as the start acknowledgement.
export function recordThread(next: Transition, action: ProviderAction) {
  if (action.providerSessionId) {
    for (const event of next.events) {
      if (event.type === 'sessionChanged') {
        const session: NativeSession = event.session
        session.providerSessionId = action.providerSessionId
      }
    }
  }
}

export function current(state: State, action: ProviderAction) {
  if (action.type !== 'processDied' || !action.endedTurnId) return true
  return state.attempts[state.sessions[action.sessionId].attemptId].currentTurnId === action.endedTurnId
}

// Only structured completion records provide file and failed-command evidence.
export function evidence() {
  const tools = toolUpdates()
  const files = new Set<string>()
  let failure: string | undefined
  let finalAnswer: string | undefined
  return {
    observe(frame: object) {
      for (const item of tools(frame)) {
        if (item.status === 'completed') for (const file of item.changes ?? []) if (file.path) files.add(file.path)
        if (item.status === 'failed' && item.aggregatedOutput) failure = item.aggregatedOutput
      }
      if (!('method' in frame && frame.method === 'item/completed' && 'params' in frame)) return
      const { item } = (frame as { params: { item: {
        type: string; phase?: string; text?: string; changes?: { path: string }[]; status?: string; aggregatedOutput?: string
      } } }).params
      if (item.type === 'agentMessage' && item.phase === 'final_answer') finalAnswer = item.text
      if (item.type === 'fileChange') for (const file of item.changes ?? []) files.add(file.path)
      if (item.type === 'commandExecution' && item.status === 'failed') failure = item.aggregatedOutput
    },
    result(completed: boolean, text: string, error?: string) {
      return {
        summary: completed ? finalAnswer ?? text : failure || error || text || '执行端未完成本轮',
        artifacts: [...files].map(ref => ({ kind: 'file' as const, ref })),
      }
    },
  }
}
