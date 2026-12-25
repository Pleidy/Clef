import type { Checklist } from '@clef/provider-admin/turns'
import { currentStep } from '../ports'
import { ChecklistCard } from './checklist'
import type { Decision } from '@clef/contracts'
import { Result } from './decision'
import { OpenBeside } from './alongside'
import { FindText, Reveal, ReadingPosition } from './reading'
import { Fragment, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, ArrowUpRight, displayModel, useVisibleClock, type MessageProps, type TurnImage } from '@clef/desktop-ui'
import { Gallery } from '@clef/desktop-ui/messages'
import { requestText, type ProcessAction, type Route, type SessionRow } from '../ports'
import { childState } from './child-model'
import { sessionRoute } from './tree'
import { t, summary } from './language'
import { runningLabel, description, fitSummary, isImpact, processElapsed, processHeading, summarize, finalStart, dispatchIds } from '../ports'
export { finalStart }
import './process.css'

type FileActions = Pick<MessageProps,'onOpenFile'|'onRevealFile'>
export type Action = ProcessAction & {
  target?:boolean; category?: string; paths?: string[]; startedAt?:number; images?:TurnImage[]
  card?: ReactNode; approvals?: Decision[]; open?():void; error?: string; exitCode?: number
}
export type Part = Action | { body: ReactNode; text?: string }

export function elapsed(ms: number) {
  return processElapsed(ms, t)
}

export function operationLabel(action: Action) {
  return runningLabel(action, t)
}

function StepRow({ action, query }: { action: Action; query:string }) {
  const { value, command, output, ms, card, approvals, error, exitCode } = action
  const [open,set] = useState(false)
  const row = useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    if (!action.target) return
    set(true)
    const frame = requestAnimationFrame(()=>row.current?.scrollIntoView({block:'center'}))
    return ()=>cancelAnimationFrame(frame)
  },[action.target])
  const expanded = open || !!query && [command,value,output,error].some(s=>s?.toLowerCase().includes(query))
  return <>
    <button ref={row} className="step-row" onClick={action.open ?? (()=>set(!open))} aria-expanded={action.open ? undefined : expanded}>
      <span className="clip">{description(action, t)}</span>{ms != null && ms >= 1000 && <time>{elapsed(ms)}</time>}
    </button>
    {expanded && <div className="op-detail">
      {approvals?.map(d => d.state.status === 'delivered' && <div className="decision-history" key={d.requestId}>
        <code>{requestText(d)}</code><Result result={d.state.result}/>
      </div>)}
      {command && command !== value && query && <span>{value}</span>}
      <pre>{command ? '$ '+command : value}{output && '\n'+output}</pre>
      {card}
      {exitCode != null && <small>{t('退出码 ', 'Exit code ')}{exitCode}</small>}
      {error && <pre>{error}</pre>}
      {action.status === 'stopped' && <small>{t('没有返回结果','No result returned')}</small>}
    </div>}
  </>
}

const en = () => t('zh','en') === 'en'
function SummaryLine({ items, round, expanded, toggle, images, files }: {
  items: {category:string;text:string}[]; round?:boolean; expanded:boolean; toggle():void; images?:TurnImage[]; files?:FileActions
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const comma = t('，',', ')
  const label = items.map(item=>item.text).join(comma)
  useLayoutEffect(()=>{
    const line = ref.current!
    const text = line.querySelector('span')!
    function fit() {
      text.textContent = fitSummary(items, {
        order: ['background','search','read','command','edit','agent'], ellipsis: true
      }, candidate => {
        text.textContent = candidate
        return line.scrollWidth <= line.clientWidth
      }, en())
    }
    if (items.length===1) return
    const observer=new ResizeObserver(fit)
    observer.observe(line)
    fit()
    return ()=>observer.disconnect()
  },[label])
  return <div className="summary-line">
    <button ref={ref} className={round?'round-summary':'segment-summary'} aria-expanded={expanded} aria-label={label} onClick={toggle}>
      <span>{label}</span><ChevronRight size={14}/>
    </button>
    {!!images?.length && <Gallery compact {...files} images={images} locale={en()?'en':'zh-CN'}/>}
  </div>
}

function Segment({ items, touch, files }: {items:Action[]; files?:FileActions; touch():void}) {
  const query = useContext(FindText).toLowerCase()
  const [open,set] = useState(false)
  const target = items.findIndex(a=>a.target)
  useLayoutEffect(()=>{ if (target>=0) set(true) },[target])
  const expanded = open || !!query && items.some(a=>[a.name,a.value,a.output,a.command,a.error].some(s=>s?.toLowerCase().includes(query)))
  const labels = summarize(items,en())
  if (!labels.length && !expanded) return null
  return <div className="segment">
    <SummaryLine files={files} items={labels} expanded={expanded} images={items.flatMap(a=>a.images ?? [])}
      toggle={()=>{ touch(); set(!open) }}/>
    {expanded && <div className="step-list">{items.map((a,i)=><StepRow key={i} action={a} query={query}/>)}</div>}
  </div>
}

export function Process({ parts, completed, ms, files, reveal=false, plan, answer }: {
  plan?:Checklist; answer?:boolean; parts:Part[]; completed:boolean; files?:FileActions; ms?:number|null; reveal?:boolean
}) {
  const reading = useContext(ReadingPosition)
  const jumping = useContext(Reveal)
  const [manual,toggle] = useState<boolean>()
  const [open,setOpen] = useState(false)
  let start = completed ? finalStart(parts) : -1
  if (plan && start>=0) start=parts.findIndex((p,i)=>i>=start && 'body' in p)
  else if (completed && plan && answer && parts.every(p=>'body' in p || p.category==='thinking'))
    start=parts.findLastIndex(p=>'body' in p)
  const root = useRef<HTMLDivElement>(null)
  const [finishing, finish] = useState(false)
  const transition = start>=0 && reading?.live && !finishing
  useLayoutEffect(()=>{
    if (!transition) return
    if (reading.away) reading.keep.add(reading.id)
    else if (!reading.keep.has(reading.id)) {
      const result = root.current!.querySelector<HTMLElement>('.final-text')
      if (result) reading.anchor(result)
    }
    finish(true)
  },[transition])
  const kept = reading?.keep.has(reading.id)
  const show = start < 0 || transition || !!kept || jumping || (manual ?? reveal)
  const content:ReactNode[] = []
  const actions:Action[] = []
  let ops:Action[] = []
  function flush() {
    if (ops.length) content.push(<Segment files={files} key={'s'+content.length} items={ops} touch={()=>{ if (reading?.live) reading.keep.add(reading.id) }}/>)
    ops=[]
  }
  for (const [i,part] of parts.entries()) {
    if (i===start && show && plan) {
      flush()
      content.push(<ChecklistCard key="plan" plan={plan} still/>)
    }
    if ('body' in part) {
      if (!show && i<start && part.text != null) continue
      flush()
      content.push(i===start ? <div className="final-text" key={i}>{part.body}</div> : <Fragment key={i}>{part.body}</Fragment>)
    } else {
      if (part.command && part.category !== 'internal') actions.push(part)
      if (show && part.category !== 'internal' && part.category !== 'image' && part.status !== 'running' && part.status !== 'waiting') ops.push(part)
    }
  }
  flush()
  const heading = processHeading(ms, t)
  return <div className="turn-process" ref={root}>
    {start >= 0 && !transition && !kept && <SummaryLine round expanded={show} toggle={()=>toggle(!show)}
      items={[{category:'time',text:heading},...summarize(actions,en()).filter(a=>isImpact(a.category))]}/>}
    {content}
    {plan && start<0 && <>
      <SummaryLine items={[{category:'plan',text:t('任务清单 · 已完成 ','Checklist · Completed ')+
        plan.steps.filter(s=>s.status==='done').length+'/'+plan.steps.length}]} expanded={open} toggle={()=>setOpen(!open)}/>
      {open && <ChecklistCard plan={plan} still full/>}
    </>}
  </div>
}
export function Dispatch({ rows, navigate }: { rows: SessionRow[], navigate(route: Route): void }) {
  const labels = {running:t('进行中','Running'),completed:t('已完成','Completed'),waiting:t('待处理','Needs attention'),
    stopped:t('已中断','Interrupted'),failed:t('失败','Failed')}
  return <section className="dispatch-list"><b><ArrowUpRight size={16}/>{t('派出了 ' + rows.length + ' 个任务', 'Dispatched ' + rows.length + ' tasks')}</b>
    {rows.map(r => <div className="flex" key={r.session}><button onClick={() => navigate(sessionRoute(r))}>
      <i data-state={childState(r)}/><strong className="clip">{summary(r.title)}</strong>
      <span className="stretch clip">{[r.provider, r.model && displayModel(r.model), r.effort].filter(Boolean).join(' · ')}</span>
      {labels[childState(r)]} <ChevronRight size={14}/>
    </button><OpenBeside row={r}/></div>)}</section>
}
export function Running({ active, start, label, operation, waiting, plan }: {
  plan?:Checklist
  active?: boolean; start?: number; label?: string; operation?: { label:string; startedAt?:number }; waiting:number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(ref, !!active || waiting > 0)
  if (!active && !waiting) return null
  const duration = operation?.startedAt != null ? now-operation.startedAt : 0
  const index=plan ? currentStep(plan) : -1
  if (plan && index>=0) return <div ref={ref} className="running-line planned" role="status">
    <span>{index+1}/{plan.steps.length} ·&nbsp;</span><span className="clip">{plan.steps[index].title}</span>
    {active && start != null && <span>&nbsp;· {t('本轮 ', 'This turn ')}{elapsed(Math.max(0,now-start))}</span>}
  </div>
  return <div ref={ref} className="running-line" role="status">
    <span className="clip">{operation?.label || (waiting ? t('等待子会话','Waiting for children') : label || t('思考中', 'Thinking'))}
      {duration > 60000 && ' '+elapsed(duration)}
    {active && start != null && ' · ' + t('本轮 ', 'This turn ') + elapsed(Math.max(0, now - start))}</span>
  </div>
}

export function dispatched(action: Action, rows: SessionRow[]) {
  const ids = new Set(dispatchIds(action))
  return rows.filter(row => ids.has(row.session))
}
