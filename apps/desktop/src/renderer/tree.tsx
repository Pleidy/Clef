import { attentionFor } from '@clef/contracts'
import { ArrowUpRight, GitMerge, Smartphone, Tag, Terminal, type DotState } from '@clef/desktop-ui'
import type { Route, SessionRow } from '../ports'
import { type Master, type Overview, type TreeRun, status } from './model'
import { childrenOf, continuation, chatRun } from './child-model'
import { t } from './language'

export function dot(row: SessionRow): DotState {
  return status(row.state)
}

export function MergeTag() {
  return <Tag tone="accent"><GitMerge size={12}/>{t('待合并', 'Merge')}</Tag>
}

export function newRunNumber(master: Master) {
  return String(Number(master.runs[0].number) + 1).padStart(2, '0')
}

export function runName(run: TreeRun) {
  return 'Run ' + run.number + (run.title ? '  ·  ' + run.title : '')
}

export function sessionRoute(row: SessionRow): Route {
  return { panel: 'session', sessionId: row.session, runId: row.run }
}

export function mainRoute(master: Master): Route {
  return master.row ? sessionRoute(master.row) : { panel: 'master', masterSessionId: master.id }
}

export function Source({ source }: Pick<Master, 'source'>) {
  return source && <span className="source">
    {source === 'Mobile' ? <Smartphone size={12}/> : source === 'CLI' ? <Terminal size={12}/> : source !== 'Clef' && <ArrowUpRight size={12}/>}
    {source === 'Mobile' ? t('手机', 'Mobile') : source}
  </span>
}

export type Root = { creation: number; waiting: boolean; stalled?: SessionRow; id: string; title: string; row: SessionRow; route: Route; running: boolean; master?: Master; at: number }

export function descendants(tree: ReturnType<Overview['tree']>, id: string) {
  const rows = new Map<string, SessionRow>()
  const parents = new Set([id])
  for (const parent of parents) for (const child of childrenOf(tree.masters.get(parent))) {
    if (!child.reused && !parents.has(child.session)) {
      rows.set(child.session, child)
      parents.add(child.session)
    }
  }
  return [...rows.values()]
}

export function navigationRoots(tree: ReturnType<Overview['tree']>, noted: readonly string[] = [], activeExternalIds?: ReadonlySet<string>) {
  const items: Root[] = []
  const running = (r: SessionRow) => !r.reused && ['running', 'queued'].includes(status(r.state))
  const waiting = (r: SessionRow) => !r.reused && r.state === 'waiting' && attentionFor(r, noted).phase === 'waiting'
  const borrowed = Map.groupBy(tree.standalone.filter(continuation), r => r.run.slice(0, r.run.lastIndexOf('/') + 1))
  for (const master of tree.masters.values()) {
    if (master.row?.masterSessionId || master.row?.origin === 'provider') continue
    const children = descendants(tree, master.id)
    const replies = borrowed.get(chatRun(master.id)) ?? []
    const provider = replies.at(-1)?.provider
    if (!master.row && (!master.source || master.source === 'MCP' || master.source === 'CLI') && (provider === 'codex' || provider === 'claude')) master.source = provider === 'codex' ? 'Codex' : 'Claude Code'
    const active = master.runs.find(run => run.rows.some(running))
    const run = active ?? master.runs[0]
    const row = master.row ?? run.rows.find(running) ?? run.rows[0]
    items.push({ id: master.id, creation: tree.creation.get(master.id) ?? 0,
      stalled: row.stalled ? row : children.find(r => r.stalled) ?? replies.find(r => r.stalled),
      waiting: waiting(row) || replies.some(waiting) || children.some(waiting), title: master.title, row, master,
      running: !!activeExternalIds?.has(master.id) || children.some(running) || running(row) || replies.some(running),
      at: master.runs.reduce((last,r) => r.rows.reduce((v,s) => Math.max(v,s.updatedAt ?? s.startedAt ?? 0),last),
        replies.reduce((v,r) => Math.max(v,r.updatedAt ?? r.startedAt ?? 0),row.updatedAt ?? row.startedAt ?? 0)),
      route: master.row ? mainRoute(master) : { ...mainRoute(master), runId: run.run } })
  }
  for (const row of tree.standalone) if (row.origin === 'main' && !row.parentSessionId && !continuation(row)) items.push({ id:row.session, creation: tree.creation.get(row.session) ?? 0, waiting: waiting(row), title:row.title, row, route:sessionRoute(row),
    stalled: row.stalled ? row : undefined, running: running(row), at:row.updatedAt ?? row.startedAt ?? 0 })
  return items.sort((a,b) => b.at-a.at)
}
