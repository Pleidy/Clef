import type { Root } from './tree'
import type { Flags } from './workspace'
import { t } from './language'

export const modes = ['project', 'repo', 'environment', 'status', 'time', 'none'] as const
export const sorts = ['manual', 'updated', 'created', 'title'] as const
export type Mode = typeof modes[number]
export type Sort = typeof sorts[number]
export type ListView = { mode: Mode; sort: Sort; order: string[]; folded: string[] }

export function labels() {
  return {
    project: t('项目', 'Project'), repo: t('仓库', 'Repository'), environment: t('环境', 'Environment'),
    status: t('状态', 'Status'), time: t('时间', 'Time'), none: t('不分组', 'None'),
    manual: t('手动排序', 'Manual order'), updated: t('最近更新', 'Last updated'),
    created: t('创建时间', 'Date created'), title: t('标题名称', 'Title'),
    running: t('进行中', 'Running'), waiting: t('待处理', 'Needs attention'), idle: t('空闲', 'Idle'),
    today: t('今天', 'Today'), yesterday: t('昨天', 'Yesterday'), week: t('近 7 天', 'Last 7 days'),
    month: t('近 30 天', 'Last 30 days'), older: t('更早', 'Earlier'),
    local: t('本机', 'Local'), worktree: t('工作树', 'Worktree'), temporary: t('临时工作区', 'Temporary'),
  }
}
export function readView(raw: string | null): ListView {
  let value
  try { value = JSON.parse(raw || '{}') } catch { value = null }
  const strings = (items: unknown) => Array.isArray(items) ? [...new Set(items.filter(i => typeof i === 'string'))] : []
  return {
    mode: modes.includes(value?.mode) ? value.mode : 'project',
    sort: sorts.includes(value?.sort) ? value.sort : 'manual',
    order: strings(value?.order), folded: strings(value?.folded)
  }
}
export function effectiveSort({ mode, sort }: ListView) {
  return mode === 'status' || mode === 'time' ? 'updated' : sort
}
export function moveBeforeOrAfter(order: string[], id: string, target: string) {
  const from = order.indexOf(id), to = order.indexOf(target)
  if (from < 0 || to < 0 || from === to) return order
  const next = order.slice()
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}

function day(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
}
export function age(at: number, now: Date) {
  return Math.max(0, day(now) - day(new Date(at)))
}
export function stamp(at: number, now: Date, calendar: boolean) {
  if (!at) return ''
  const days = age(at, now), date = new Date(at)
  if (calendar) {
    const two = (n: number) => String(n).padStart(2, '0')
    if (days < 2) return two(date.getHours()) + ':' + two(date.getMinutes())
    if (t('zh', 'en') === 'en') return date.toLocaleDateString('en', { month:'short', day:'numeric' })
    return (date.getMonth()+1)+'月'+date.getDate()+'日'
  }
  const mins = Math.floor((now.getTime() - at) / 60000)
  if (days === 0) {
    if (mins < 1) return t('刚刚', 'now')
    if (mins < 60) return mins + t(' 分钟', 'm')
    return Math.floor(mins/60) + t(' 小时', 'h')
  }
  if (days === 1) return t('昨天', 'Yesterday')
  if (days < 30) return days + t(' 天', 'd')
  if (days < 365) return Math.floor(days/30) + t(' 个月', 'mo')
  return Math.floor(days/365) + t(' 年', 'y')
}

export function projectOf({ row }: Root) {
  const path = row.projectRoot ?? row.projectId
  return path.includes('/scratch/') ? '' : path
}
export function activity(item: Root) {
  return item.waiting ? 'waiting' : item.running ? 'running' : 'idle'
}
const statuses = ['running', 'waiting', 'idle']
const periods = ['today', 'yesterday', 'week', 'month', 'older']
function groupKey(item: Root, mode: Mode, repos: Map<string, string>, now: Date) {
  const project = projectOf(item)
  switch (mode) {
    case 'project': return project
    case 'repo': return repos.get(project) ?? ''
    case 'environment': return !project ? 'temporary' : item.row.projectRoot || item.row.branch ? 'worktree' : 'local'
    case 'status': return activity(item)
    case 'time': {
      const days = age(item.at, now)
      return days === 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? 'week' : days < 30 ? 'month' : 'older'
    }
    case 'none': return ''
  }
}
export function sections(roots: Root[], view: ListView, flags: Record<string, Flags>, repos: Map<string, string>, now: Date, groupProject = projectOf, showArchived = false) {
  const list = roots.filter(item => showArchived || !flags[item.id]?.archived)
  switch (effectiveSort(view)) {
    case 'manual': {
      const order = new Map(view.order.map((id, i) => [id, i]))
      list.sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1))
      break
    }
    case 'updated': list.sort((a, b) => b.at - a.at); break
    case 'created': list.sort((a, b) => b.creation - a.creation); break
    case 'title': list.sort((a, b) => a.title.localeCompare(b.title, t('zh-CN', 'en'), { numeric: true })); break
  }
  const pins = list.filter(item => flags[item.id]?.pinned)
  const rest = list.filter(item => !flags[item.id]?.pinned)
  const groups = [...Map.groupBy(rest, item => view.mode === 'project' ? groupProject(item) : groupKey(item, view.mode, repos, now))]
  const rank = view.mode === 'status' ? statuses : view.mode === 'time' ? periods : undefined
  if (rank) groups.sort(([a], [b]) => rank.indexOf(a) - rank.indexOf(b))
  return { pins, groups }
}

export function heldSections(previous: ReturnType<typeof sections>, next: ReturnType<typeof sections>) {
  const latest = new Map([...next.pins, ...next.groups.flatMap(([, rows]) => rows)].map(row => [row.id, row]))
  function refresh(rows: Root[]) {
    return rows.flatMap(row => {
      const value = latest.get(row.id)
      latest.delete(row.id)
      return value ?? []
    })
  }
  const pins = refresh(previous.pins)
  const groups = previous.groups.map(([key, rows]): [string, Root[]] => [key, refresh(rows)])
  return { pins, groups, added: [...latest.values()] }
}
