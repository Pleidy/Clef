import { attentionFor, reminderId } from '@clef/contracts'
import type { PhoneSummary } from '@clef/contracts'
import { routeName, type Local, type Session } from './tasks'

export const modes = ['project', 'repo', 'environment', 'status', 'time', 'none'] as const
export const sorts = ['manual', 'updated', 'created', 'title'] as const
export const labels = {
  project: '项目', repo: '仓库', environment: '环境', status: '状态', time: '时间', none: '不分组',
  manual: '手动排序', updated: '最近更新', created: '创建时间', title: '标题名称',
}
export type ListView = {
  mode: typeof modes[number]
  sort: typeof sorts[number]
  order: string[]
}
export const defaultView: ListView = { mode: 'project', sort: 'manual', order: [] }
export function effectiveSort(view: ListView) {
  return view.mode === 'time' || view.mode === 'status' ? 'updated' : view.sort
}

// Older engines only include timestamps on child summaries and subscribed turn activity.
// Never treat a synchronization or opening a conversation as an update.
export function rememberActivity(local: Local, session: string, at: number | undefined) {
  if (!at || at <= (local.chats?.[session]?.activityAt ?? 0)) return false
  const chats = local.chats ??= {}
  chats[session] = { ...chats[session], activityAt: at }
  return true
}

const periods = ['今天', '昨天', '近 7 天', '近 30 天', '更早', '时间未知']
const statuses = ['进行中', '待处理', '空闲']
const environments = ['本机', '工作树', '临时工作区']
const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000
export function calendar(at: number, now: Date) {
  if (!at) return { period: 5, stamp: '' }
  const date = new Date(at), age = Math.max(0, day(now) - day(date))
  const two = (n: number) => String(n).padStart(2, '0')
  return {
    period: age === 0 ? 0 : age === 1 ? 1 : age < 7 ? 2 : age < 30 ? 3 : 4,
    stamp: age < 2 ? two(date.getHours()) + ':' + two(date.getMinutes()) : (date.getMonth() + 1) + '月' + date.getDate() + '日',
  }
}

export type ListChat = {
  row: Session
  title: string
  at: number
  running: boolean
  waiting: boolean
  project: string
}
export type Section = {
  key: string
  name: string
  project?: string
  pinned?: boolean
  collapsed: boolean
  rows: ListChat[]
}

// Keep the slots of sessions outside this group (including hidden search results) intact.
export function moveChat(order: string[], group: string[], id: string, target: string) {
  const from = group.indexOf(id), to = group.indexOf(target)
  if (from < 0 || to < 0 || from === to) return order
  const next = group.slice()
  next.splice(from, 1)
  next.splice(to, 0, id)
  const members = new Set(group)
  let i = 0
  return order.map(key => members.has(key) ? next[i++] : key)
}

export function sessionList(local: Local, summary: PhoneSummary, search: string, archived: boolean, now: Date,
  folded: ReadonlySet<string> = new Set()) {
  const { folders = {}, chats = {}, catalog } = local
  const view = archived ? defaultView : local.listView ?? defaultView
  const { mode } = view
  const names = new Map(catalog.projects.map(p => [p.id, p.name]))
  const ids = [...new Set([...names.keys(), ...Object.keys(folders).filter(id => id.startsWith('local/') && !folders[id]?.removed), 'other'])]
    .sort((a, b) => Number(!!folders[b]?.pinned) - Number(!!folders[a]?.pinned) ||
      (folders[a]?.order ?? 0) - (folders[b]?.order ?? 0))
  const name = (id: string) => folders[id]?.name || names.get(id) || '无文件夹'
  const known = new Set(ids)
  const query = search.trim().toLowerCase()
  const decisions = new Set(summary.decisions
    .filter(d => !d.decision || !local.noted?.includes(reminderId(d.decision)))
    .map(d => d.sessionId))
  const all = new Map<string, ListChat>()
  let hidden = 0
  for (const row of summary.sessions) {
    const prefs = chats[row.session]
    if (!row.parentSessionId && !row.continuation) {
      if (prefs?.archived) hidden++
    }
    const project = prefs?.folder && known.has(prefs.folder) ? prefs.folder : row.projectId || 'other'
    const { phase } = attentionFor(row, local.noted)
    const waiting = phase === 'waiting' || decisions.has(row.session)
    all.set(row.session, {
      row, project: known.has(project) ? project : 'other', title: row.external && prefs?.name || row.title,
      at: Math.max(row.updatedAt ?? 0, row.endedAt ?? row.startedAt ?? 0, prefs?.activityAt ?? 0), waiting, running: !waiting && phase === 'running',
    })
  }
  const counts = new Map<string, number>()
  const roots: ListChat[] = []
  const linked = new Set<string>()
  // A child changes the visible parent's activity without getting its own duplicate row.
  for (const item of all.values()) {
    const entry = chats[item.row.session]
    const section = !!entry?.archived
    if (!item.row.parentSessionId && (section !== archived || item.row.continuation)) continue
    if (item.row.parentSessionId && (entry?.archived)) continue
    let parent = item
    const seen = new Set<string>()
    while (parent.row.parentSessionId) {
      const id = parent.row.parentSessionId
      const next = all.get(id)
      if (!next || seen.has(id)) break
      seen.add(id)
      parent = next
    }
    if (item.row.parentSessionId) {
      if (parent.row.parentSessionId || parent === item) continue
      if (query && item.title.toLowerCase().includes(query)) linked.add(parent.row.session)
      parent.at = Math.max(parent.at, item.at)
      parent.waiting ||= item.waiting
      parent.running = !parent.waiting && (parent.running || item.running)
      continue
    }
    counts.set(item.project, (counts.get(item.project) ?? 0) + 1)
    roots.push(item)
  }
  // The engine emits sessions in first-creation order, even after a resume.
  roots.reverse()
  const rank = new Map(view.order.map((id, i) => [id, i]))
  const manual = roots.slice().sort((a, b) => (rank.get(a.row.session) ?? -1) - (rank.get(b.row.session) ?? -1))
  const order = manual.map(item => item.row.session)
  const sort = effectiveSort(view)
  const rows = sort === 'manual' ? manual : roots
  if (sort === 'created' && rows.some(item => item.row.createdAt))
    rows.sort((a,b) => (b.row.createdAt ?? 0) - (a.row.createdAt ?? 0))
  if (sort === 'updated') rows.sort((a, b) => b.at - a.at)
  if (sort === 'title') rows.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }))
  const sections = new Map<string, Section>()
  function add(key: string, title: string, project?: string, pinned = false) {
    if (!sections.has(key)) sections.set(key, {
      key, name: title, project, pinned, rows: [],
      collapsed: !pinned && mode !== 'none' && !query && folded.has(key),
    })
    return sections.get(key)!
  }
  const pins = add('pins', '置顶', undefined, true)
  if (mode === 'project') for (const id of ids) add('project/' + id, name(id), id)
  if (mode === 'status') statuses.forEach(title => add('status/' + title, title))
  if (mode === 'time') periods.forEach(title => add('time/' + title, title))
  if (mode === 'environment') environments.forEach(title => add('environment/' + title, title))
  for (const item of rows) {
    const { row, project, title } = item
    if (query && !linked.has(row.session) && ![name(project), title, routeName(catalog, row.execution?.routeId ?? row.provider), row.execution?.model]
      .some(value => value?.toLowerCase().includes(query))) continue
    if (!archived && chats[row.session]?.pinned) {
      pins.rows.push(item)
      continue
    }
    if (mode === 'project') add('project/' + project, name(project), project).rows.push(item)
    else if (mode === 'repo') {
      const id = row.repositoryKnown ? row.repoId : row.projectId
      const title = row.repositoryKnown ? row.repoName || '无仓库' : (id && names.get(id)) || '未关联项目'
      add('repo/' + (row.repositoryKnown ? 'git/' : 'project/') + (id ?? ''), title).rows.push(item)
    } else {
      const group = mode === 'status' ? statuses[item.waiting ? 1 : item.running ? 0 : 2]
        : mode === 'time' ? periods[calendar(item.at, now).period]
        : mode === 'environment' ? environments[row.isolation === 'worktree' ? 1 : row.temporary === false || row.projectId ? 0 : 2]
        : '全部会话'
      add(mode + '/' + group, group).rows.push(item)
    }
  }
  const groups = [...sections.values()].filter(g => g.rows.length ||
    (g.project && g.project !== 'other' && !query && !archived && !counts.get(g.project)))
  const hint = mode === 'repo' && rows.some(item => !item.row.repositoryKnown) ? '缺少仓库信息的会话暂按原项目显示。'
    : sort === 'updated' && mode !== 'time' && rows.some(item => !item.at) ? '更新时间未知的会话排在组内末尾。' : ''
  return { view, sort, ids, name, hidden, counts, groups, order, hint }
}

export function stamp(at: number, now: Date, byDate: boolean) {
  if (!at) return ''
  if (byDate) return calendar(at, now).stamp
  const days = day(now) - day(new Date(at))
  const minutes = Math.floor((now.getTime() - at) / 60000)
  if (days <= 0) return minutes < 1 ? '刚刚' : minutes < 60 ? minutes + ' 分钟' : Math.floor(minutes / 60) + ' 小时'
  if (days === 1) return '昨天'
  if (days < 30) return days + ' 天'
  return days < 365 ? Math.floor(days / 30) + ' 个月' : Math.floor(days / 365) + ' 年'
}
