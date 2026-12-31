import type { Direct, ChatIndex } from './direct'
import { phoneNeeds } from './attention'
import type { PhoneSummary, SearchHit } from '@clef/contracts'
import { hiddenSession, active, routeName, type Local, type Session } from './tasks'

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
export const filters=['全部','需要你','进行中','已结束'] as const
type Filter=typeof filters[number]
export const stateLabel=(state?:string)=>!state?'':({
  succeeded:'已完成',running:'进行中',failed:'失败',interrupted:'已中断',stopped:'已停止',
  queued:'排队中',starting:'启动中',waiting:'需要你确认',responding:'正在送达',ended:'已结束',archived:'已归档',
  completed:'已完成',pending:'待处理',cancelled:'已取消',skipped:'已跳过',
} as Record<string,string>)[state]??'状态待确认'

export function activityLabel({row,waiting,running}:ListChat){
  if(row.external)return stateLabel(row.state)
  if(row.state==='failed')return '执行失败'
  if(waiting)return row.mergeState?'等待审阅':'需要你确认'
  if(!running)return stateLabel(row.state)
  if(!row.activity)return row.state==='queued' || row.state==='starting'?stateLabel(row.state):'处理中'
  const step=row.activity.toLowerCase()
  if(/^(commandexecution|bash|exec_command|run_command|shell|run_shell_command)$/.test(step))return '正在运行命令'
  if(/^(filechange|edit|write|multiedit|apply_patch|write_file|replace_file_content)$/.test(step))return '正在修改文件'
  if(/^(read|read_file|view_file|imageview)$/.test(step))return '正在查看文件'
  if(/search|grep|glob/.test(step))return '正在搜索'
  return ({reasoning:'思考中',agentmessage:'正在回复',waitingforagents:'等待子任务',imagegeneration:'正在生成图片',
    plan:'正在制定计划',mcptoolcall:'正在调用工具',dynamictoolcall:'正在调用工具'} as Record<string,string>)[step]??'处理中'
}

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
  direct?:ChatIndex
  match?:string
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
  filter: Filter = '全部', readOnly=false, direct?:Direct) {
  const folded=new Set(local.folded)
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
  const needs = phoneNeeds(summary,local.noted,readOnly)
  const all = new Map<string, ListChat>()
  let hidden = 0
  for (const row of summary.sessions) {
    if (hiddenSession(local,row.session)) continue
    const prefs = chats[row.session]
    if (!row.parentSessionId && !row.continuation) {
      if (prefs?.archived) hidden++
    }
    const project = prefs?.folder && known.has(prefs.folder) ? prefs.folder : row.projectId || 'other'
    const waiting = needs.sessions.has(row.session)
    all.set(row.session, {
      row, project: known.has(project) ? project : 'other', title: row.external && prefs?.name || row.title,
      at: Math.max(row.updatedAt ?? 0, row.endedAt ?? row.startedAt ?? 0, prefs?.activityAt ?? 0), waiting, running: !waiting && active(row) && row.state!=='waiting',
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
    if(!item.row.discovered)counts.set(item.project, (counts.get(item.project) ?? 0) + 1)
    roots.push(item)
  }
  // The engine emits sessions in first-creation order, even after a resume.
  roots.reverse()
  const rank = new Map(view.order.map((id, i) => [id, i]))
  const manual = roots.slice().sort((a, b) => (rank.get(a.row.session) ?? -1) - (rank.get(b.row.session) ?? -1))
  const order = manual.filter(item=>!item.row.discovered).map(item => item.row.session)
  const sort = effectiveSort(view)
  const rows = sort === 'manual' ? manual : roots
  if (sort === 'created' && rows.some(item => item.row.createdAt))
    rows.sort((a,b) => (b.row.createdAt ?? 0) - (a.row.createdAt ?? 0))
  if (sort === 'updated') rows.sort((a, b) => b.at - a.at)
  if (sort === 'title') rows.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }))
  if(direct)for(const chat of direct.chats){
    if(chat.archived!==archived)continue
    const running=direct.requests.has(chat.id)
    const provider=direct.models.find(m=>m.id===chat.modelId)?.name ?? '模型服务'
    rows.push({direct:chat,title:chat.title,at:chat.updatedAt,waiting:false,running,project:'other',
      row:{session:chat.id,title:chat.title,provider,attempt:'',run:'',updatedAt:chat.updatedAt,state:running?'running':'succeeded'}})
  }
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
  const matching=new Set<string>()
  for (const item of rows) {
    if(filter!=='全部' && filter!==(item.waiting?'需要你':item.running?'进行中':'已结束'))continue
    if(!item.direct)matching.add(item.row.session)
    const { row, project, title } = item
    if(query && item.direct)item.match=direct?.messagesFor(item.direct).find(m=>m.text.toLowerCase().includes(query))?.id
    if (query && !linked.has(row.session) && ![name(project), title, routeName(catalog, row.execution?.routeId ?? row.provider), row.execution?.model]
      .some(value => value?.toLowerCase().includes(query)) && !item.match) continue
    if(row.discovered){add('external','外部会话').rows.push(item);continue}
    if (!archived && (item.direct?.pinned ?? chats[row.session]?.pinned)) {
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
        : mode === 'environment' ? environments[isTemporary(item) ? 2 : row.isolation === 'worktree' ? 1 : 0]
        : '全部会话'
      add(mode + '/' + group, group).rows.push(item)
    }
  }
  for(const group of sections.values())if(group.rows.some(r=>r.direct))group.rows.sort((a,b)=>b.at-a.at)
  sections.get('external')?.rows.sort((a,b)=>b.at-a.at)
  const groups = [...sections.values()].filter(g => g.rows.length ||
    (g.project && g.project !== 'other' && filter==='全部' && !query && !archived && !counts.get(g.project)))
  const hint = mode === 'repo' && rows.some(item => !item.row.repositoryKnown) ? '缺少仓库信息的会话暂按原项目显示。'
    : sort === 'updated' && mode !== 'time' && rows.some(item => !item.at) ? '更新时间未知的会话排在组内末尾。' : ''
  return { view, sort, ids, name, matching, hidden, counts, groups, order, hint }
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

export function groupHits(hits:SearchHit[]) {
  const sessions=new Map<string,SearchHit[]>()
  for(const hit of hits){
    const group=sessions.get(hit.sessionId)
    if(group)group.push(hit)
    else sessions.set(hit.sessionId,[hit])
  }
  return sessions
}

const IDLE_MS = 24 * 60 * 60 * 1000

export function homeSections(groups:Section[], mode:ListView['mode'], autoCollapse=true, now?:Date) {
  const sections:Section[]=[]
  const idle:ListChat[]=[]
  for(const group of groups){
    const rows=now && !group.pinned ? group.rows.filter(item=>{
      if(!item.running && !item.waiting && (!item.at || now.getTime()-item.at>=IDLE_MS)){
        idle.push(item)
        return false
      }
      return true
    }) : group.rows
    if(!rows.length)continue
    const recent=now && mode==='status' && group.key==='status/'+statuses[2]
    const today=mode==='time' && group.key==='time/今天'
    sections.push({...group,rows,name:recent?'':group.name,
      collapsed:!recent && !today && autoCollapse && mode!=='none' && !group.pinned && rows.length>3})
  }
  if(idle.some(r=>r.direct))idle.sort((a,b)=>b.at-a.at)
  if(idle.length)sections.push({key:'idle',name:'空闲',rows:idle,collapsed:true})
  return sections
}

export const isExternal=(row:Session)=>!!(row.external || row.discovered)

export const isTemporary=({row,direct}:ListChat)=>row.temporary ??
  (!row.projectId && !isExternal(row) && !direct && row.isolation!=='worktree')

export const canClassify = (row:Session) => !row.discovered
