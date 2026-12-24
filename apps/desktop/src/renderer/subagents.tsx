import { recordedTurns } from '@clef/provider-admin/turns'
import { useEffect, useRef, useState } from 'react'
import type { AdminResult, ExternalAgent } from '@clef/contracts'
import { ArrowLeft, ChevronRight, useVisibleClock } from '@clef/desktop-ui'
import type { Route, SessionRow } from '../ports'
import { compactTokens, duration } from './child-model'
import { type Master } from './model'
import { mainRoute, sessionRoute } from './tree'
import { t } from './language'
import { Virtual } from './ui'
import { recordedItems } from './recorded'
import { PanelResizer } from './layout'
import './external-chat.css'

type Tree = Extract<AdminResult, {kind:'subagents'}>
type Page = Extract<AdminResult, {kind:'detail'}>
type Navigate = (route: Route) => void
function useAgents(row: SessionRow, visible: boolean, id?: string) {
  const [tree, set] = useState<Tree>()
  const [page, show] = useState<Page>()
  const [error, fail] = useState(false)
  useEffect(() => {
    if (!visible) return
    let done = false, timer: number, revision: string | undefined
    async function load() {
      let offset: number | undefined
      do {
        const data = await window.clef.providerAdmin({kind:'subagents', sessionId:row.session, watch:id ? [{nativeId:id,revision,offset}] : []})
        if (done) return
        if (data.kind !== 'subagents') { fail(true); return }
        set(data)
        const update = data.updates[0]
        if (update) {
          const { detail, replaceFrom } = update
          show(old => ({...detail, messages:(old?.messages ?? []).slice(0,replaceFrom).concat(detail.messages)}))
          revision = update.revision
        }
        offset = update?.detail.next ?? undefined
        if (offset == null && (['starting','running','responding'].includes(row.state) || data.agents.some(a => a.status === 'running')))
          timer = window.setTimeout(read, 2000)
      } while (offset != null)
    }
    function read() { void load().catch(() => { if (!done) fail(true) }) }
    read()
    return () => { done=true; window.clearTimeout(timer) }
  }, [row.session,row.state,visible,id])
  return {tree,page,error}
}

function label(agent: ExternalAgent) {
  return {running:t('进行中','Running'),completed:t('已完成','Completed'),stopped:t('已停止','Stopped'),
    failed:t('失败','Failed'),missing:t('没有留下记录','No record available')}[agent.status]
}
function clock(a: ExternalAgent, now: number) {
  return duration(a.startedAt == null ? undefined : (a.endedAt ?? now) - a.startedAt)
}
function link(row: SessionRow, agent: ExternalAgent): Route {
  return { ...sessionRoute(row), agentId:'history/' + agent.nativeId }
}
function TreeRows({ tree, row, navigate, selected }: { tree: Tree; row: SessionRow; navigate: Navigate; selected?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(ref, tree.agents.some(a=>a.status==='running'))
  const children = Map.groupBy(tree.agents, a => a.parentId)
  const active = new Set<string>()
  for (const a of tree.agents.toReversed()) if (a.status === 'running' || a.nativeId === selected || active.has(a.nativeId)) {
    active.add(a.nativeId)
    active.add(a.parentId)
  }
  function branch(parent: string) {
    const list = children.get(parent) ?? []
    const rest = list.filter(a => !active.has(a.nativeId))
    function entry(a: ExternalAgent) {
      return <div key={a.nativeId}>
        <button aria-current={selected === a.nativeId} onClick={() => navigate(link(row,a))}>
          <strong className="clip"><i data-state={a.status}/>{a.name}</strong>{a.status !== 'missing' && <time>{clock(a,now)}</time>}
          <span className="clip">{label(a)}{a.status !== 'missing' && <> · {a.operations}{t(' 项操作',' actions')}{a.tokens != null && ' · '+compactTokens(a.tokens)+' tokens'}</>}</span>
        </button>
        {children.has(a.nativeId) && <details open={active.has(a.nativeId)}>
          <summary>{t('子代理','Subagents')} {children.get(a.nativeId)!.length}</summary>{branch(a.nativeId)}</details>}
      </div>
    }
    return <div className="agent-tree">{list.filter(a=>active.has(a.nativeId)).map(entry)}
      {tree.agents.length > 4 && rest.length ? <details><summary>{t('其余子代理','Other subagents')} {rest.length}</summary>{rest.map(entry)}</details> : rest.map(entry)}
    </div>
  }
  return <div ref={ref}>{branch(tree.rootId)}</div>
}
export function Descendants({row, visible, navigate}: {row:SessionRow;visible:boolean;navigate:Navigate}) {
  const {tree} = useAgents(row,visible)
  return tree?.agents.length ? <TreeRows {...{row,tree,navigate}}/> : null
}
export function AgentPage({row,master,navigate,id,right,visible}: {
  row:SessionRow;master?:Master;navigate:Navigate;id:string;right:boolean;visible:boolean
}) {
  const {tree,page,error} = useAgents(row,visible,id)
  const agent = tree?.agents.find(a=>a.nativeId===id)
  const parent = tree?.agents.find(a=>a.nativeId===agent?.parentId)
  const back = () => navigate(parent ? link(row,parent) : sessionRoute(row))
  const position = useRef({})
  const ref = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(ref, agent?.status==='running')
  const path: ExternalAgent[] = []
  for (const a of tree?.agents.toReversed() ?? []) if (a.nativeId === (path[0] ?? agent)?.parentId) path.unshift(a)
  const items = recordedItems({ id, turns:recordedTurns(page?.messages ?? [],undefined,agent?.status==='running'), rows:[], navigate, open:window.clef.openLink })
  const provider = page?.session.driver ?? row.provider
  return <section className="session external-chat"><div className="split">
    <div className="session-column"><section className="live">
      <nav className="agent-path"><button aria-label={t('返回上一级','Back to parent')} onClick={back}><ArrowLeft size={16}/></button>
        {master && <><button className="clip" onClick={()=>navigate(mainRoute(master))}>{master.title}</button><ChevronRight size={13}/></>}
        <button className="clip" onClick={()=>navigate(sessionRoute(row))}>{row.title}</button>
        {path.map(a=><button className="clip" key={a.nativeId} onClick={()=>navigate(link(row,a))}>› {a.name}</button>)}
        <ChevronRight size={13}/><b className="clip">{agent?.name}</b><small>{t('子代理 · 仅查看','Subagent · View only')}</small>
      </nav>
      {agent && agent.status !== 'missing' && <div className="agent-brief" ref={ref}>
        <span className="stretch clip">{[provider,agent.model].filter(Boolean).join(' · ')}</span>
        <span>{agent.operations}{t(' 项操作',' actions')}</span>{clock(agent,now)}
        {agent.tokens != null && <span>{compactTokens(agent.tokens)} tokens</span>}
        <b className={agent.status}>{label(agent)}</b>
      </div>}
      {error || !tree || agent?.status === 'missing' || !items.length ? <p className="stretch external-empty">{error ? t('读取失败','Unable to load') :
        tree ? t('没有留下记录','No record available') : t('读取中…','Loading…')}</p> :
        <Virtual className="timeline" items={items} position={position.current} arrivals={{replies:items.map(i=>i.key),requests:new Set()}} follow/>}
      <footer className="agent-brief">{t('这是 '+provider+' 自己开的子代理，只能查看。要补充要求，请发给它的上一级。',
        'This '+provider+' subagent is read-only. Send further instructions to its parent.')}
        <button onClick={back}>{t('回到上一级','Back to parent')}</button></footer>
    </section></div>
    {right && tree && <aside className="right-panel"><PanelResizer side="right"/><div className="panel-body agent-panel">
      <h3>{t('子代理','Subagents')}</h3><button className="link" onClick={()=>navigate(sessionRoute(row))}>{row.title}</button>
      <TreeRows {...{tree,row,navigate}} selected={id}/>
    </div></aside>}
  </div></section>
}
