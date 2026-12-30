import '../../renderer/csp'
import { Fragment, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { recordedTurns } from '@clef/provider-admin/turns'
import { t } from '../../renderer/language'
import { recordedItems, recordedOperation } from '../../renderer/recorded'
import { Dispatch, Running } from '../../renderer/process'
import { TurnContent } from '../../renderer/turn-content'
import { ChecklistCard } from '../../renderer/checklist'
import { fileResolver } from '../../renderer/turn-files'
import type { Route } from '../../ports'
import type { CardBody } from './gauge-feed'
import type { Card } from './gauge-model'
import '../../renderer/style.css'
import '../../renderer/session.css'
import '../../renderer/external-chat.css'
import panel from './gauge-panel.html?raw'

declare global {
  interface Window {
    gauge: {
      bind(render:(cards:Card[],en:boolean)=>void):void
      open(key:number, child?:string):void
    }
  }
}

const Conversation=memo(function Conversation({body,card,pending}: {body:CardBody; bodyRev:number; card:number; en:boolean; pending:boolean}) {
  const cache=useMemo(()=>new Map(),[])
  const navigate=(route:Route)=>window.gauge.open(card,route.sessionId)
  const {children}=body
  const waiting=children.filter(row=>row.state==='running').length
  const open=window.clef.openLink
  if ('history' in body) {
    const {id,driver,workspace,history}=body
    const {messages,clearedAt,live,files,revision}=history
    const turns=recordedTurns(messages,clearedAt,live?.active,driver,workspace)
    const items=recordedItems({id,turns,
      running:!pending && live?.active ? {label:recordedOperation(live),start:live.startedAt ?? turns.at(-1)?.startedAt} : undefined,
      waiting:!pending && !live?.active && waiting>0,rows:children,navigate,workspace,open,revision,deliveryCache:cache,
      resolveFile:workspace ? fileResolver(workspace,workspace,files ?? []) : undefined,
      preview:(ref,original)=>window.clef.previewExternalImage(driver==='agy' ? history.priorIds?.[1] ?? id : id,ref,original)})
    return <Body>{items.map(item=><Fragment key={item.key}>{item.content}</Fragment>)}</Body>
  }
  const {row,turn,info,activity,messages,decisions}=body
  const active=row.state==='running' && !row.pending
  const dispatch=!!children.length && <Dispatch rows={children} navigate={navigate}/>
  return <Body>
    <TurnContent row={row} turn={turn} detail={{info,checkoutRoot:info.workspaceId}} messages={messages}
      currentActivity={activity} running={active} dispatch={dispatch} visible={false} compact pending={!!row.pending}
      records={decisions} outputs={new Map()} onLink={open}/>
    {!active && dispatch}
    {!active && !!activity?.plan?.steps.length && <ChecklistCard plan={activity.plan}/>}
    {!active && !row.pending && row.state!=='waiting' && waiting>0 && <Running label={t('等待子会话','Waiting for children')}/>}
  </Body>
},(a,b)=>a.en===b.en && a.pending===b.pending && a.bodyRev===b.bodyRev)

function Body({children}:{children:ReactNode}) {
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const el=ref.current!
    let previous=0
    const follow=()=>{
      if (!el.hasAttribute('data-paused')) el.scrollTop=el.scrollHeight
      previous=el.scrollTop
    }
    const resize=new ResizeObserver(follow)
    resize.observe(el)
    resize.observe(el.firstElementChild!)
    el.onscroll=()=>{
      if (el.scrollHeight-el.clientHeight-el.scrollTop<4) el.removeAttribute('data-paused')
      else if (el.scrollTop<previous) el.setAttribute('data-paused','')
      previous=el.scrollTop
    }
    follow()
    return ()=>{resize.disconnect();el.onscroll=null}
  },[])
  return <div ref={ref} className="body" onClickCapture={e=>{
    if ((e.target as Element).closest('summary,.running-toggle,.segment-summary,.round-summary,.step-row,.more-steps'))
      e.currentTarget.setAttribute('data-paused','')
  }}>
    <div className="session">{children}</div>
  </div>
}

const SessionCard=memo(function SessionCard({card:a,en}:{card:Card;en:boolean}) {
  if (!a.body && !a.placeholder) return <article data-key={a.key} aria-hidden="true"/>
  return <article data-phase={a.phase} data-key={a.key} role={a.open?'button':undefined} tabIndex={a.open?0:undefined}
    onClick={e=>{
      if (a.open && !(e.target as Element).closest('button,a,summary,input,select,img,dialog') && !window.getSelection()?.toString())
        window.gauge.open(a.key)
    }}
    onKeyDown={e=>{
      if (e.target!==e.currentTarget) return
      if (e.key==='ArrowDown' || e.key==='ArrowUp') {
        e.preventDefault()
        e.currentTarget.querySelector('.body')!.scrollTop+=e.key==='ArrowDown'?48:-48
      }
      if (e.key==='Enter'||e.key===' ') {e.preventDefault();e.currentTarget.click()}
    }}>
    <div className="head">
      <div className="row"><b className="clip title" title={a.title}>{a.title}</b>
        <span className="phase"><i className="dot"/><span>{a.status}</span></span>
      </div>
      <div className="row meta"><span className="clip" title={a.source}>{a.source}</span></div>
    </div>
    <div className="progress clip" title={a.progress}>{a.progress}</div>
      {a.body ? <Conversation card={a.key} bodyRev={a.bodyRev} body={a.body} en={en} pending={a.phase==='waiting'}/> : <Body>{a.placeholder}</Body>}
      <footer><span className="clip" title={a.model}>{a.model}</span><strong>{a.rate}</strong><span>{a.elapsed}</span></footer>
  </article>
},(a,b)=>a.en===b.en && a.card.rev===b.card.rev && a.card.bodyRev===b.card.bodyRev && a.card.detail===b.card.detail)

document.body.innerHTML=panel
const root=createRoot(document.getElementById('sessions')!)
let bodies=new Map<number,CardBody>()
window.gauge.bind((cards,en)=>{
  const next=new Map<number,CardBody>()
  root.render(cards.map(update=>{
    const card=update.reuseBody ? {...update,body:bodies.get(update.key)} : update
    if (card.body) next.set(card.key,card.body)
    return <SessionCard key={card.key} card={card} en={en}/>
  }))
  bodies=next
})
