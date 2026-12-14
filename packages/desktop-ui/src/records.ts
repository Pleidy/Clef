import type { Session } from '@clef/contracts'

export interface SessionRecord extends Pick<Session, 'sessionId' | 'origin' | 'status' | 'projectId' | 'parentSessionId'> {
  title: string
  updatedAt?: number
  projectName?: string
  provider: string
  pinned?: boolean
  external?: boolean
  unmerged?: boolean
  activeChildren?: number
  failed?: boolean
}
export type Management =
  | { action: 'rename'; sessionId: string; title: string }
  | { action: 'pin' | 'archive'; sessionId: string; value: boolean }
  | { action: 'delete'; sessionId: string }
  | { action: 'undo'; sessionId: string; undoId: string }
export interface Undo {
  undoId: string
  expiresAt: number
}
export type Grouping = 'project' | 'origin' | 'date'
export type Filter = 'all' | 'attention' | 'active' | 'idle' | 'archived'
export interface Group {
  key: string
  name: string
  records: SessionRecord[]
}

export function deletionBlock(row: SessionRecord) {
  if (row.status === 'active' || row.status === 'waiting') return 'busy'
  if (row.activeChildren) return 'children'
  if (row.unmerged) return 'unmerged'
}

export function groupSessions(records: readonly SessionRecord[], query: string, filter: Filter, by: Grouping,
  labels: Record<SessionRecord['origin'] | 'pinned' | 'project', string>, locale: string) {
  const q = query.trim().toLowerCase()
  const groups = new Map<string, Group>()
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const shown = records.filter(row => {
    if (filter === 'all' ? row.status === 'archived' : filter === 'attention'
      ? row.status === 'archived' || !(row.status === 'waiting' || row.failed || row.unmerged)
      : row.status !== filter) return false
    return !q || [row.title, row.sessionId, row.provider, row.projectName, row.projectId, labels[row.origin]]
      .some(s => s?.toLowerCase().includes(q))
  })
  shown.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.updatedAt ?? -1) - (a.updatedAt ?? -1))
  for (const row of shown) {
    const date = by === 'date' && row.updatedAt != null ? dates.format(row.updatedAt) : '—'
    const [key, name] = row.pinned ? ['pinned', labels.pinned] : by === 'project'
      ? ['project:' + (row.projectId ?? ''), row.projectName ?? row.projectId ?? labels.project]
      : by === 'origin' ? [row.origin, labels[row.origin]] : [date, date]
    let group = groups.get(key)
    if (!group) {
      group = { key, name, records: [] }
      groups.set(key, group)
    }
    group.records.push(row)
  }
  return [...groups.values()]
}
