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
import { classify, isImpact, summarize } from './summary'
import './process.css'

type FileActions = Pick<MessageProps,'onOpenFile'|'onRevealFile'>
export type Action = ProcessAction & {
  target?:boolean; category?: string; paths?: string[]; startedAt?:number; images?:TurnImage[]
  card?: ReactNode; approvals?: Decision[]; open?():void; error?: string; exitCode?: number
}
export type Part = Action | { body: ReactNode; text?: string }

export function elapsed(ms: number) {
  const s = Math.floor(ms / 1000)
  return (s >= 60 ? Math.floor(s / 60) + t(' 分 ', 'm ') : '') + s % 60 + t(' 秒', 's')
}

export function operationLabel(action: Action) {
  switch (classify(action)) {
    case 'read': return t('正在读取文件','Reading files')
    case 'edit': return t('正在编辑文件','Editing files')
    case 'search': return /web/i.test(action.name) ? t('正在搜索网页','Searching the web') : t('正在搜索','Searching')
    case 'agent': return t('正在等待子代理','Waiting for subagents')
    case 'delete': return t('正在删除','Deleting')
    case 'push': return t('正在推送','Pushing')
    case 'publish': return t('正在发布','Publishing')
    case 'stop': return t('正在停止','Stopping')
    default: return t('正在运行命令','Running command')
  }
}

function description(a: Action) {
  if (a.category === 'thinking') return t('思考过程','Thinking') + ' · ' + a.value.slice(0,80)
  if (a.category === 'plan') return t('进度清单','Progress')
  const kind = classify(a)
  const label = kind === 'agent' ? t('子代理','Subagent') : kind === 'read' ? t('读取','Read') :
    kind === 'edit' ? t('编辑','Edit') : kind === 'search' ? t('搜索','Search') :
    kind === 'background' ? t('后台命令','Background command') :
    kind === 'delete' ? t('删除','Delete') : kind === 'push' ? t('推送','Push') :
    kind === 'publish' ? t('发布','Publish') : kind === 'stop' ? t('停止','Stop') :
    /^git (diff|status|log)\b/.test(a.command ?? '') ? t('查看 Git 记录','View Git history') :
    a.command?.startsWith('ssh ') ? t('远程命令','Remote command') : t('运行','Run')
  return label + ' · ' + (a.paths?.join(t('、',', ')) || a.value || a.command || a.name)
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
      <span className="clip">{description(action)}</span>{ms != null && ms >= 1000 && <time>{elapsed(ms)}</time>}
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
      let visible = items
      text.textContent = label
      for (const key of ['background','search','read','command','edit','agent']) {
        if (line.scrollWidth <= line.clientWidth || visible.length===1) break
        if (!visible.some(item=>item.category===key)) continue
        visible = visible.filter(item=>item.category!==key)
        text.textContent = visible.map(item=>item.text).join(comma)+'…'
      }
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

export function finalStart(parts: Part[]) {
  const last = parts.findLastIndex(p=>!('body' in p) && p.category !== 'thinking' && p.category !== 'plan' && p.category !== 'internal')
  if (last < 0) return -1
  let length = 0
  for (let i=last+1;i<parts.length;i++) {
    const p = parts[i]
    if ('body' in p && p.text) length += p.text.trim().length
  }
  if (!length || length < 60 && parts.some((p,i)=>i<last && 'body' in p && (p.text?.trim().length ?? 0)>=200)) return -1
  return last+1
}

export function Process({ parts, completed, ms, files, reveal=false }: {
  parts:Part[]; completed:boolean; files?:FileActions; ms?:number|null; reveal?:boolean
}) {
  const reading = useContext(ReadingPosition)
  const jumping = useContext(Reveal)
  const [manual,toggle] = useState<boolean>()
  const start = completed ? finalStart(parts) : -1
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
  const heading = ms != null ? t('已处理 ','Processed in ') + elapsed(ms) : t('处理过程','Activity')
  return <div className="turn-process" ref={root}>
    {start >= 0 && !transition && !kept && <SummaryLine round expanded={show} toggle={()=>toggle(!show)}
      items={[{category:'time',text:heading},...summarize(actions,en()).filter(a=>isImpact(a.category))]}/>}
    {content}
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
export function Running({ active, start, label, operation, waiting }: {
  active?: boolean; start?: number; label?: string; operation?: { label:string; startedAt?:number }; waiting:number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(ref, !!active || waiting > 0)
  if (!active && !waiting) return null
  const duration = operation?.startedAt != null ? now-operation.startedAt : 0
  return <div ref={ref} className="running-line" role="status">
    <span className="clip">{operation?.label || (waiting ? t('等待子会话','Waiting for children') : label || t('思考中', 'Thinking'))}
      {duration > 60000 && ' '+elapsed(duration)}
    {active && start != null && ' · ' + t('本轮 ', 'This turn ') + elapsed(Math.max(0, now - start))}</span>
  </div>
}

export function dispatched(action: Action, rows: SessionRow[]) {
  if (!action.output || action.status === 'failed' || !(/(?:^|__)agent_(?:start|review|run|batch)$/.test(action.name) ||
    /\bclef\s+(?:agent[_ -])?(?:start|run|review|batch)\b/.test(action.command ?? ''))) return []
  const ids = new Set(Array.from(action.output.matchAll(/\bsession(?:_id|Id)?["']?\s*[:=]\s*["']?([\w.-]+)/g), m => m[1]))
  return rows.filter(row => ids.has(row.session))
}
