import { isHiddenUserEnvelope } from '@clef/contracts'
import { t } from './language'
import type { AdminResult, NativeHistorySession, ProviderAdminCommand, SessionOwnership } from '@clef/contracts'
import type { Master } from './model'
import { chatRun } from './child-model'
type Query = (command: ProviderAdminCommand) => Promise<AdminResult>
type History = Extract<AdminResult, { kind: 'detail' }>
export type Dialogue = History['messages']

export function ownershipText(info?: SessionOwnership) {
  const holder = info?.holder
  if (holder?.kind === 'external') return t('外部客户端', 'External client') + ' · ' + holder.name + '（PID ' + holder.pid +
    t('）占用，进程退出后释放', ') is using this session until the process exits')
  if (holder?.kind === 'clef') return 'Clef · ' + holder.title + (holder.stalled ? t('（可能在原地打转）', ' (May be stuck in a loop)') : '') +
    t(' 占用，本轮结束后释放', ' is using this session until its turn ends')
  if (info && !info.detectable) return t('无法确认是否有其他客户端正在使用该会话', 'Cannot tell whether another client is using this session')
}

// CLI and MCP are launch sources, not model providers. Never guess from a
// child's driver, the folder or the title. Ambiguous IDs remain read-only.
export async function findHistory(master: Pick<Master, 'id' | 'source'>, query: Query) {
  const results = await Promise.all((['codex', 'claude', 'agy', 'gemini'] as const).map(driver =>
    query({ kind: 'detail', driver, nativeId: master.id, limit: 0 })))
  const hits = results.flatMap(result => {
    if (result.kind === 'error' && result.code === 'unknown-native-session') return []
    if (result.kind === 'error' && result.code === 'empty-native-session') throw Error('empty')
    if (result.kind === 'error' && result.code === 'ambiguous-native-session') throw Error('ambiguous')
    if (result.kind !== 'detail' || result.session.nativeId !== master.id) throw Error('unverified')
    return [result.session]
  })
  if (hits.length !== 1) throw Error(hits.length ? 'ambiguous' : 'missing')
  const [session] = hits
  if ((master.source === 'Antigravity' && session.driver !== 'agy') || (master.source === 'Codex' && session.driver !== 'codex') ||
      (master.source === 'Claude Code' && session.driver !== 'claude')) throw Error('ambiguous')
  return session
}

export async function dialogue({ nativeId, driver }: NativeHistorySession, query: Query, prior?: Pick<History, 'revision' | 'messages'>): Promise<Pick<History, 'messages' | 'live' | 'files' | 'clearedAt' | 'priorIds' | 'copyAt' | 'revision' | 'tokens'>> {
  let messages: Dialogue = []
  let offset = 0
  for (;;) {
    const result = await query({ kind: 'detail', driver, nativeId, dialogue:true, offset, limit: 4096, ...(!offset && prior?.revision && { revision: prior.revision }) })
    if (result.kind !== 'detail' || result.session.nativeId !== nativeId || result.session.driver !== driver) throw Error('unverified')
    if (!offset && prior && result.replaceFrom != null) messages = prior.messages.slice(0, result.replaceFrom)
    for (const message of result.messages) {
      if (message.role === 'tool' || (!message.text.trim() && !message.meta?.tools?.length && !message.meta?.thinking && !(message.role === 'user' && message.meta?.images?.length))) continue
      // Codex records environment and instruction envelopes as user messages.
      if (!message.human && message.role === 'user' && isHiddenUserEnvelope(message.text)) continue
      messages.push(message)
    }
    if (result.next === null) return { messages, tokens: result.tokens, live: result.live, files: result.files, clearedAt: result.clearedAt, priorIds: result.priorIds, copyAt: result.copyAt, revision: result.revision }
    if (result.next <= offset) throw Error('invalid-cursor')
    offset = result.next
  }
}

export async function sendExternal(master: Pick<Master, 'id' | 'source'>, expected: NativeHistorySession, prompt: string, query: Query, mode?: 'queue' | 'fork') {
  const current = await findHistory(master, query)
  if (current.driver === 'agy' || current.writer && !mode || current.updatedAt !== expected.updatedAt || current.driver !== expected.driver || current.cwd !== expected.cwd) throw Error('busy')
  const runId = (mode ? '' : chatRun(master.id)) + crypto.randomUUID()
  const response = await query({ kind: 'takeover', driver: current.driver, nativeId: master.id, runId, prompt, mode })
  if (response.kind === 'error') throw Error(response.code)
  if (response.kind !== 'takeover' || response.receipt.type === 'receipt.error') throw Error('unverified')
  const result = response.receipt.result
  if (result.status !== 'accepted' || !result.sessionId) throw Error('unverified')
  return { runId, sessionId: result.sessionId }
}
