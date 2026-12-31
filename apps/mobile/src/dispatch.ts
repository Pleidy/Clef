import { phoneNeeds } from './attention'
import { attentionFor } from '@clef/contracts'
import type { Catalog, PhoneSummary } from '@clef/contracts'
import { routeName, type Session } from './tasks'
import type { NativeThread, Timeline } from './timeline'

export const filters = ['待处理', '进行中', '已完成', '失败'] as const
export type Filter = typeof filters[number]
export type Dispatch = {
  driver?:string, noteId?: string, key: string, title: string, route: string, model: string, effort?: string, tokens?: number,
  state: Filter, issue?: string, startedAt?: number, endedAt?: number, native?: NativeThread, session?: Session,
}
export type TaskList = { parent: string, expanded: boolean, query: string, offset: number, searching: boolean }
export function openList(parent: string, tasks: Dispatch[]): TaskList {
  return { parent, expanded: tasks.length>0 && tasks.every(t=>t.state==='已完成'), query: '', offset: 0, searching: false }
}
export function toggleCompleted(list:TaskList) {
  return {...list,expanded:!list.expanded}
}
export const current = (t: Dispatch) => t.state === '进行中' || (t.state === '待处理' && !t.endedAt && !t.issue)
export function compactTokens(value?: number) {
  if (value == null || !Number.isFinite(value) || value < 0) return '—'
  let unit = 0
  while (unit < 3 && value >= (unit ? 999.95 : 1000)) { value /= 1000; unit++ }
  return String(Math.round(value * 10) / 10) + ['', 'k', 'm', 'b'][unit]
}
export function elapsed(t: Dispatch, now: number) {
  if (t.startedAt == null || (!current(t) && t.endedAt == null)) return '—'
  const n = Math.max(0, Math.floor(((t.endedAt ?? now) - t.startedAt) / 1000))
  const pad = (v: number) => String(v).padStart(2, '0')
  return (n >= 3600 ? pad(Math.floor(n / 3600)) + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60)
}

export function dispatches(parent: Session, summary: PhoneSummary, catalog: Catalog, timeline?: Timeline, noted: string[] = [],readOnly=false) {
  const needs=phoneNeeds(summary,noted,readOnly)
  const tasks: Dispatch[] = []
  const names = { waiting: '待处理', running: '进行中', completed: '已完成', failed: '失败', quiet: '已完成' } as const
  for (const session of summary.sessions) {
    if (session.continuation || session.parentSessionId !== parent.session || session.session === parent.session) continue
    const status = attentionFor(session, noted)
    const pending=needs.sessions.has(session.session)
    tasks.push({ noteId: pending && status.phase==='waiting' ? status.key : undefined, key: 'session/' + session.session, session, title: session.title,
      driver:catalog.routes?.find(r=>r.id===session.execution?.routeId)?.driver ?? session.provider,
      route: routeName(catalog, session.execution?.routeId ?? session.provider), model: session.execution?.model ?? '—', effort: session.execution?.effort, tokens: session.tokens,
      startedAt: session.startedAt, endedAt: session.endedAt,
      issue: status.phase === 'quiet' ? '已了解，仍可处理' : session.state === 'stopped' ? '已停止' : undefined,
      state: pending ? '待处理' : session.state==='failed' ? '失败' :
        status.phase==='waiting' ? (session.state==='waiting'?'进行中':'已完成') : names[status.phase] })
  }
  if (timeline) for (const [key, native] of timeline.children) {
    const { info } = native
    const status = attentionFor(info, noted)
    tasks.push({ key: 'native/' + key, native, title: info.title,
      driver:catalog.routes?.find(r=>r.id===(info.routeId ?? parent.execution?.routeId))?.driver,
      route: routeName(catalog, info.routeId ?? parent.execution?.routeId ?? parent.provider),
      model: info.model || '—', effort: info.effort, tokens: info.tokens,
      startedAt: info.startedAt, endedAt: info.endedAt,
      issue: info.state === 'stopped' ? '已停止' : undefined,
      state: names[status.phase] })
  }
  return tasks.sort((a, b) => Number(b.state === '待处理') - Number(a.state === '待处理') ||
    Number(current(b)) - Number(current(a)) || (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0))
}
export function filterTasks(tasks: Dispatch[], list: TaskList) {
  const query = list.query.trim().toLowerCase()
  return tasks.filter(t => (!query || [t.title, t.route, t.model, t.effort].join(' ').toLowerCase().includes(query)))
}

type Agent = import('@clef/contracts').ExternalAgent
export type AgentTree = {rootId?:string,agents:Agent[]}
export type TurnChild = {agent?:Agent,task?:Dispatch}
export function turnChildren(tasks:Dispatch[],tree:AgentTree,turns:{id:string,startedAt?:number}[]) {
  const groups=new Map<string,TurnChild[]>()
  const pending=new Set(tasks)
  function add(child:TurnChild){
    const at=child.agent?.startedAt ?? child.task?.startedAt
    const turn=child.task?.native?.info.turnId ??
      (at!=null && turns.findLast(t=>t.startedAt!=null && t.startedAt<=at)?.id || turns.at(-1)?.id)
    if(!turn)return
    const group=groups.get(turn)??[]
    group.push(child)
    groups.set(turn,group)
  }
  for(const agent of tree.agents) {
    const task=tasks.find(t=>t.native?.info.childId===agent.nativeId || t.native?.info.childId==='agy:'+agent.nativeId) ??
      [...pending].find(t=>t.native && t.title===agent.name)
    if(task)pending.delete(task)
    if(agent.parentId===tree.rootId)add({agent,task})
  }
  for(const task of pending)add({task})
  const priority=({agent,task}:TurnChild)=>agent ? (agent.status==='running'?0:agent.status==='failed'?2:3) :
    ({'进行中':0,'待处理':1,'失败':2,'已完成':3})[task!.state]
  for(const group of groups.values())group.sort((a,b)=>priority(a)-priority(b))
  return groups
}

export function runningChildren(items:TurnChild[]) {
  const running=items.filter(c=>c.agent ? c.agent.status==='running' : c.task && current(c.task))
  const agents=running.filter(c=>c.agent || c.task?.native).length
  const sessions=running.length-agents
  return {running,label:[agents && agents+' 个子代理',sessions && sessions+' 个子会话'].filter(Boolean).join('、')+'进行中'}
}
export function pollAgents(foreground:boolean, parentRunning:boolean, tree:AgentTree) {
  return foreground && (parentRunning || tree.agents.some(a=>a.status==='running'))
}
