import type { AdminResult, NativeHistorySession, ProviderAdminCommand } from '@clef/contracts'
import type { Master } from './model'
import { chatRun } from './child-model'
type Query = (command: ProviderAdminCommand) => Promise<AdminResult>
type History = Extract<AdminResult, { kind: 'detail' }>
export type Dialogue = History['messages']

// CLI and MCP are launch sources, not model providers. Never guess from a
// child's driver, the folder or the title. Ambiguous IDs remain read-only.
export async function findHistory(master: Pick<Master, 'id' | 'source'>, query: Query) {
  const results = await Promise.all((['codex', 'claude', 'agy'] as const).map(driver =>
    query({ kind: 'detail', driver, nativeId: master.id, limit: 0 })))
  const hits = results.flatMap(result => {
    if (result.kind === 'error' && result.code === 'unknown-native-session') return []
    if (result.kind !== 'detail' || result.session.nativeId !== master.id) throw Error('unverified')
    return [result.session]
  })
  if (hits.length !== 1) throw Error(hits.length ? 'ambiguous' : 'missing')
  const [session] = hits
  if ((master.source === 'Antigravity' && session.driver !== 'agy') || (master.source === 'Codex' && session.driver !== 'codex') ||
      (master.source === 'Claude Code' && session.driver !== 'claude')) throw Error('ambiguous')
  return session
}

export async function dialogue({ nativeId, driver }: NativeHistorySession, query: Query) {
  const messages: Dialogue = []
  let offset = 0
  for (;;) {
    const result = await query({ kind: 'detail', driver, nativeId, offset, limit: 4096 })
    if (result.kind !== 'detail' || result.session.nativeId !== nativeId || result.session.driver !== driver) throw Error('unverified')
    for (const message of result.messages) {
      if (message.role === 'tool' || !message.text.trim()) continue
      // Codex records environment and instruction envelopes as user messages.
      if (message.role === 'user' && /^(?:<environment_context>|# AGENTS\.md instructions|<permissions instructions>|<system-reminder>)/.test(message.text.trimStart())) continue
      messages.push(message)
    }
    if (result.next === null) return messages
    if (result.next <= offset) throw Error('invalid-cursor')
    offset = result.next
  }
}

export async function sendExternal(master: Pick<Master, 'id' | 'source'>, expected: NativeHistorySession, prompt: string, query: Query) {
  const current = await findHistory(master, query)
  if (current.driver === 'agy' || current.writer || current.updatedAt !== expected.updatedAt || current.driver !== expected.driver || current.cwd !== expected.cwd) throw Error('busy')
  const runId = chatRun(master.id) + crypto.randomUUID()
  const response = await query({ kind: 'takeover', driver: current.driver, nativeId: master.id, runId, prompt })
  if (response.kind === 'error') throw Error(response.code)
  if (response.kind !== 'takeover' || response.receipt.type === 'receipt.error') throw Error('unverified')
  const result = response.receipt.result
  if (result.status !== 'accepted' || !result.sessionId) throw Error('unverified')
  return { runId, sessionId: result.sessionId }
}
