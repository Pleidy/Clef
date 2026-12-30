import { toolUpdates, verification } from '@clef/product'
import type { NativeEvidence } from '../session-features/state.ts'
import { checkout, type Action, type Session, type State, type Transition } from '@clef/orchestrator'
import { realpath } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'

export async function checkoutPaths(state: State, turnId: string, paths: string[]) {
  const { workspaceId, attemptId } = state.turns[turnId]
  const root = checkout(state.tasks[state.attempts[attemptId].taskId])
  const cwd = await realpath(workspaceId)
  const base = root === workspaceId ? cwd : root
  return [...new Set(paths.map(path => {
    const local = path.startsWith(workspaceId + sep) ? relative(workspaceId, path) : path
    return relative(base, resolve(cwd, local))
  }))]
}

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
  const events: Parameters<typeof verification>[0] = []
  const commands = new Map<string, number>()
  function record(item: { id: string; command?: string; status?: string; aggregatedOutput?: string; exitCode?: number; durationMs?: number }, running: boolean) {
    const { id, command, exitCode, durationMs } = item
    if (!command) return
    const index = commands.get(id) ?? events.length
    commands.set(id, index)
    const network = !running && (item.status === 'failed' || !!exitCode) &&
      /\b(?:ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ERR_NETWORK|network socket disconnected before secure TLS|Could not resolve host)\b/i.test(item.aggregatedOutput?.slice(-4096) ?? '')
    events[index] = { command, exitCode, durationMs, ...(network && { network: true as const }), status: running ? 'running' : item.status }
  }
  let finalAnswer: string | undefined
  return {
    observe(frame: object) {
      const written = new Set<string>()
      for (const item of tools(frame)) {
        if (item.type === 'commandExecution') record(item, item.status === 'running')
        if (item.status === 'completed' && item.changes) {
          for (const { path } of item.changes) if (path) written.add(path)
        }
      }
      if ('method' in frame && (frame.method === 'item/completed' || frame.method === 'item/started') && 'params' in frame) {
        const { item } = (frame as { params: { item: {
          id: string; type: string; phase?: string; text?: string; status?: string; aggregatedOutput?: string
          changes?: { path: string; kind?: { move_path?: string } }[]
        } } }).params
        if (item.type === 'commandExecution') record(item, frame.method === 'item/started')
        if (frame.method === 'item/started') return
        if (item.type === 'agentMessage' && item.phase === 'final_answer') finalAnswer = item.text
        if (item.type === 'fileChange' && item.status !== 'failed' && item.status !== 'declined') {
          for (const file of item.changes ?? []) {
            written.add(file.path)
            if (file.kind?.move_path) written.add(file.kind.move_path)
          }
        }
      }
      for (const path of written) files.add(path)
      if (written.size) {
        events.push('edit')
        return [...written]
      }
    },
    result(completed: boolean, text: string, error?: string) {
      const result = verification(events)
      return {
        checks: result.checks,
        verification: result.reason || result.evidence.length ? result : undefined,
        summary: completed ? finalAnswer ?? text : error || finalAnswer || text || '执行失败',
        artifacts: [...files].map(ref => ({ kind: 'file' as const, ref })),
      }
    },
  }
}
