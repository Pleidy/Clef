import { attentionFor } from '@clef/contracts'
import { ArrowUpRight, GitMerge, Smartphone, Tag, Terminal, type DotState } from '@clef/desktop-ui'
import type { Flags } from './workspace'
import type { ExternalFeed, Route, SessionRow } from '../ports'
import { type Master, type Overview, type TreeRun, rowKey, status } from './model'
import { childrenOf, external, continuation, chatRun } from './child-model'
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

const running = (r: SessionRow) => !r.reused && ['running', 'queued'].includes(status(r.state))

export function navigationRoots(tree: ReturnType<Overview['tree']>, noted: readonly string[] = [], activeExternalIds?: ReadonlySet<string>) {
  const items: Root[] = []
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

export type LiveSession = {
  id: string; key: string; title: string; route: Route; waiting: number
  row?: SessionRow; master?: Master; driver?: string
}

export function liveSessions(tree: ReturnType<Overview['tree']>, rows: SessionRow[], flags: Record<string, Flags>,
  feed: ExternalFeed['rows'], active: ReadonlySet<string>) {
  const groups = new Map<string | undefined, LiveSession[]>()
  function group(id?: string) {
    if (!groups.has(id)) groups.set(id, [])
    return groups.get(id)!
  }
  const roots = navigationRoots(tree, [], active)
  const masters = new Map(roots.filter(r => r.master && !flags[r.id]?.archived).map(r => [r.id, r]))
  for (const row of rows) {
    if (row.reused || masters.has(row.session) || continuation(row) && masters.has(row.masterSessionId!)) continue
    if (!running(row) && row.state !== 'waiting') continue
    group(row.masterSessionId).push({ id:row.session, key:rowKey(row), title:row.title, route:sessionRoute(row), row, waiting:0 })
  }
  for (const { id, master, route } of masters.values()) {
    const row = master!.row
    if (row) {
      if (row.state !== 'waiting' && (!running(row) || row.activity === 'waitingForAgents' && descendants(tree, id).some(running))) continue
    } else if (!external(master) || !active.has(id)) continue
    const title = flags[id]?.name || feed.find(r=>r.session===id)?.title || master!.title
    const waiting = row ? descendants(tree, id).filter(running).length : 0
    group(id).unshift({ id, key:row ? rowKey(row) : id, title, route, row, master:{...master!, title}, waiting })
  }
  for (const {session:id, title, driver} of feed) {
    if (!title || !active.has(id) || tree.masters.has(id) || flags[id]?.archived) continue
    const name = flags[id]?.name || title
    group(id).push({ id, key:id, title:name, driver, waiting:0, master:{ id, title:name, runs:[] },
      route:{ panel:'master', masterSessionId:id, externalTitle:name } })
  }
  return [...groups.values()].flatMap(group => group.map((item, index) => ({ item, index })))
    .sort((a, b) => a.index - b.index).map(({ item }) => item)
}
