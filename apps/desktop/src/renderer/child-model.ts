import { attentionFor, type NativeAgent, type ExternalAgent } from '@clef/contracts'
import type { SessionRow, TurnActivity } from '../ports'
import { type Master } from './model'

export const phases = ['running', 'waiting', 'completed', 'failed'] as const
export function childPhase(row: SessionRow | NativeAgent): typeof phases[number] {
  if (['failed','stopped','unknown'].includes(row.state)) return 'failed'
  if (row.state === 'waiting' || 'pending' in row && row.pending && row.merge !== 'ready') return 'waiting'
  return row.state === 'completed' ? 'completed' : 'running'
}

export function childNoted(row: SessionRow | NativeAgent, noted: readonly string[]) {
  const { key } = attentionFor(row, noted)
  return !!key && noted.includes(key)
}

export function childState(row: SessionRow) {
  return row.state === 'unknown' || row.state === 'stopped' ? 'stopped' : childPhase(row)
}

// Newest runs come first. A live assignment supersedes its reused history.
export function childrenOf(master?: Master) {
  const children = new Map<string, SessionRow>()
  for (const run of master?.runs ?? []) for (const row of run.rows) {
    if (row.session === master!.id) continue
    const prior = children.get(row.session)
    if (!prior || prior.reused && !row.reused) children.set(row.session, row)
  }
  return [...children.values()]
}

export function compactTokens(value?: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0) return '—'
  let unit = 0
  while (unit < 3 && value >= (unit ? 999.95 : 1000)) { value /= 1000; unit++ }
  return String(Math.round(value * 10) / 10) + ['', 'k', 'm', 'b'][unit]
}

export function duration(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms)) return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}

export function external(master?: Master) {
  return !!master && !master.row && master.source !== 'Clef' && master.source !== 'Mobile'
}

export function chatRun(id: string) { return 'clef-external/' + encodeURIComponent(id) + '/' }
export function continuation(row: SessionRow) {
  return /^clef-external\/[^/]+\/[a-f0-9-]{36}$/.test(row.run)
}

export type AgentRow = NativeAgent & { owner: SessionRow; step?: TurnActivity['steps'][number] }
export type SidebarAgent = ExternalAgent & { source?: AgentRow; local?: boolean }

export function agentTree(rootId: string, history: ExternalAgent[], agents: AgentRow[]) {
  const nodes = new Map<string, SidebarAgent>(history.map(a => [a.nativeId, a]))
  for (const source of agents) {
    const { agentId, title, state, step, owner } = source
    let nativeId = step?.nativeId ?? agentId.replace(/^agy:/, '')
    // Claude uses a tool call ID until its result supplies the native ID.
    if (owner.provider === 'claude' && !step?.nativeId) {
      const match = history.find(a => a.parentId === rootId && a.name === title && !nodes.get(a.nativeId)?.source)
      if (match) nativeId = match.nativeId
    }
    const prior = nodes.get(nativeId)
    if (prior && prior.status !== 'missing') {
      const finished = prior.status === 'running' && state !== 'running'
      nodes.set(nativeId, { ...prior, source, status: finished ? state : prior.status,
        startedAt: prior.startedAt ?? step?.startedAt, endedAt: prior.endedAt ?? step?.endedAt })
    } else {
      nodes.set(nativeId, { nativeId, source, local:true, parentId: prior?.parentId ?? rootId, name: title,
        status: state, startedAt: step?.startedAt, endedAt: step?.endedAt, operations: 0 })
    }
  }
  return [...nodes.values()]
}
