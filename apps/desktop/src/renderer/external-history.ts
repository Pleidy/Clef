export { dialogue, type Dialogue } from '../ports'
import { t } from './language'
import type { AdminResult, NativeHistorySession, ProviderAdminCommand, SessionOwnership } from '@clef/contracts'
import type { Master } from './model'
import { chatRun } from './child-model'
type Query = (command: ProviderAdminCommand) => Promise<AdminResult>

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
    return [{...result.session, revision:result.revision}]
  })
  if (hits.length !== 1) throw Error(hits.length ? 'ambiguous' : 'missing')
  const [session] = hits
  if ((master.source === 'Antigravity' && session.driver !== 'agy') || (master.source === 'Codex' && session.driver !== 'codex') ||
      (master.source === 'Claude Code' && session.driver !== 'claude')) throw Error('ambiguous')
  return session
}

export async function sendExternal(master: Pick<Master, 'id' | 'source'>, expected: NativeHistorySession & {revision?:string}, prompt: string, query: Query, mode?: 'queue' | 'fork') {
  const current = await findHistory(master, query)
  if (current.driver === 'agy' || current.writer && !mode || current.revision !== expected.revision || current.updatedAt !== expected.updatedAt || current.driver !== expected.driver || current.cwd !== expected.cwd) throw Error('busy')
  const runId = (mode ? '' : chatRun(master.id)) + crypto.randomUUID()
  const response = await query({ kind: 'takeover', driver: current.driver, nativeId: master.id, runId, prompt, mode })
  if (response.kind === 'error') throw Error(response.code)
  if (response.kind !== 'takeover' || response.receipt.type === 'receipt.error') throw Error('unverified')
  const result = response.receipt.result
  if (result.status !== 'accepted' || !result.sessionId) throw Error('unverified')
  return { runId, sessionId: result.sessionId }
}
