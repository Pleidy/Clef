import type { ExternalTurn, ExternalImage, MessageBlock, PhoneActivity, PhoneSteer, QuickQuestion } from '@clef/contracts'
import { fitSummary, tally, mobileOmission, ProcessLog, recordedProcess, toolCategory, type ProcessSegment, type ProcessStep, type TurnProcess } from '@clef/product/process'
import type { NativeThread, Timeline, PhoneProcess } from './timeline'
import { prependProcess, type TurnPage, groupFiles, stopReceipt } from './reading'
import { active, type Session } from './tasks'
import type { Client } from './client'

export function exceedsLines(text:string,maxLines:number,width:number){
  let lines=1, used=0
  for(const ch of text){
    if(ch==='\n'){lines++;used=0}
    else {
      const size=ch==='\t'?32:ch.charCodeAt(0)>255?16:8
      if(used && used+size>width){lines++;used=0}
      used+=size
    }
    if(lines>maxLines)return true
  }
  return false
}

export type TurnInfo = {
  turnId:string, input?:string, status:string, checkpoint?:string, fileCount?:number, canUndo?:boolean, restored?:boolean
}

export function turnOptions(client:Client,row:Session|undefined,focus?:string,hasFiles=false,turns:TurnInfo[]=[]){
  const index=turns.findIndex(t=>t.turnId===focus)
  const t=turns[index]
  const connected=client.online && client.enhanced && !row?.external
  const editable=connected && client.canDecide && row && !row.continuation && !row.closed && !active(row) && t?.status==='ended'
  const routeId=row?.execution?.routeId || row?.provider || ''
  const driver=routeId && (client.local.catalog.routes?.find(r=>r.id===routeId)?.driver || row?.provider || routeId)
  const native=driver==='codex'||driver==='claude'
  const files=t?.checkpoint==='committed' ? (t.fileCount ?? Number(hasFiles))>0 : hasFiles
  const undo=editable && files && t.canUndo && !t.restored
  const rewind=editable && (index===0||native) && turns.slice(index).every(item=>item.checkpoint==='committed'&&item.status==='ended')
  const insert=row && client.device?.access==='control' && !row.closed && !row.external && !row.continuation &&
    !client.summary.decisions.some(d=>d.sessionId===row.session && d.decision.prompt.kind==='worktree') ? (text:string)=>{
      const draft=(client.activeEphemeral?.drafts ?? client.local.drafts)[row.session] ?? {text:''}
      client.draft(row.session,{...draft,text:[draft.text,text].filter(Boolean).join('\n')})
    } : undefined
  return {t,routeId,insert,availableDiff:files && connected,fork:editable && native,undo,rewind}
}

export type Group = NonNullable<PhoneActivity['questions']>[number]
export type Question = { turnId: string, group: Group, body: string }

export function liveQuestionBody(history: Timeline, turnId: string, group: Group) {
  return [...history.blocks.values()].filter(b => b.kind === 'text' && b.turnId === turnId && b.messageId === group.id)
    .map(b => b.text).join('')
}

export function questionText(item: QuickQuestion, answer: string) {
  if (item.title) return item.title
  const paragraph = answer.trim().split(/\r?\n[ \t]*\r?\n/).at(-1) ?? ''
  return Array.from(paragraph.trim()).slice(0, 120).join('')
}

export function numberedOption(text: string, group?: Group) {
  if (group?.items.length !== 1) return
  const number = text.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10))
  const match = /^([1-9]\d*)[.．]?$/.exec(number)
  return match ? group.items[0].options[Number(match[1]) - 1] : undefined
}

export function numberedAnswer(text: string, group?: Group) {
  return numberedOption(text, group) ?? text
}

export function sendMode(pending: boolean, canSteer: boolean) {
  return pending && canSteer ? 'steer' : 'queue'
}

export function primaryAction(running: boolean, ready: boolean, stopping: boolean) {
  if (stopping) return 'stopping'
  if (running) return ready ? 'queue' : 'stop'
  return ready ? 'send' : 'disabled'
}

// Rebuild associations from shared history. A turn's opening message answers
// the previous question and its steers may revise that answer until it ends.
export function replyContext(history: Timeline) {
  const bubbles = new Map<string, string>()
  const headings = new Map<string, string>()
  const bodies = new Map<string, string>()
  let turn = ''
  for (const row of history.rows.values()) {
    if (row.kind === 'state') turn = row.id
    else if (row.state === 'completion' && row.text) bodies.set(turn,row.text)
  }
  function questionBody(turnId: string, group: Group) {
    return bodies.get(turnId) ?? liveQuestionBody(history,turnId,group)
  }
  const shown = new Set<Group>()
  function heading(id: string, turnId: string, group: Group) {
    if (shown.has(group)) return
    shown.add(group)
    const body = questionBody(turnId, group)
    const missing = group.items.map(item => item.title).filter(title => title && !body.includes(title))
    if (missing.length) headings.set(id, missing.join('\n'))
  }
  let pending: Question | undefined
  let recent: Group | undefined
  function label(id: string, text?: string, group?: Group) {
    if (!text || !group) return
    for (const item of group.items) {
      const index = item.options.indexOf(text)
      if (index >= 0) {
        bubbles.set(id, (index + 1) + ' · ' + text)
        return
      }
    }
  }
  for (const row of history.rows.values()) {
    if (row.kind !== 'state') continue
    if (pending) heading(row.id, pending.turnId, pending.group)
    recent = pending?.group
    label(row.id, row.text, recent)
    const groups = history.activity.get(row.id)?.questions
    const group = groups?.at(-1)
    pending = group && { turnId: row.id, group, body: questionBody(row.id,group) }
    for (const steer of history.steers.get(row.id) ?? []) {
      const id = steer.afterQuestionId ?? steer.afterMessageId
      const answered = id ? groups?.find(g => g.id === id)
        : groups?.findLast(g => g.items.some(item => item.options.includes(steer.prompt)))
      if (answered) {
        heading(steer.messageId, row.id, answered)
        recent = answered
        if (answered === group) pending = undefined
      }
      label(steer.messageId, steer.prompt, recent)
    }
  }
  return { pending, recent, bubbles, headings }
}

type Segment = { kind: 'answer', text: string } | { kind: 'steer', message: PhoneSteer }

export function splitTurn(body: string, steers: PhoneSteer[], blocks: MessageBlock[] = [], messageBreaks: number[] = []) {
  const ends = new Map<string, number>()
  if (blocks.length) {
    body = ''
    messageBreaks = []
    let last: string | undefined
    for (const block of blocks) {
      if (block.kind !== 'text') continue
      if (last && block.messageId !== last) messageBreaks.push(body.length)
      last = block.messageId
      body += block.text
      ends.set(block.messageId, body.length)
    }
  }
  const parts: Segment[] = []
  let start = 0
  function answer(end: number) {
    if (end > start) {
      const cuts = messageBreaks.filter(at => start < at && at < end)
      const text = [...cuts, end].map((at, i) => body.slice(cuts[i - 1] ?? start, at)).join('\n\n')
      parts.push({ kind: 'answer', text })
    }
    start = end
  }
  const positions = steers.map(message => ({
    message, at: message.offset ?? ends.get(message.afterMessageId ?? '') ?? 0,
  }))
  for (const { message, at } of positions.sort((a, b) => a.at - b.at)) {
    answer(at)
    parts.push({ kind: 'steer', message })
  }
  answer(body.length)
  return parts
}

export function timeDivider(current: number, previous?: number, now = Date.now()) {
  const date = new Date(current)
  const changed = previous != null && date.toDateString() !== new Date(previous).toDateString()
  if (!changed && previous != null && current - previous < 600_000) return
  const time = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
  const today = new Date(now)
  if (date.toDateString() === today.toDateString()) return time
  const year = date.getFullYear() === today.getFullYear() ? '' : date.getFullYear() + '年'
  today.setDate(today.getDate() - 1)
  if (!year && date.toDateString() === today.toDateString()) return '昨天 ' + time
  return year + (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + time
}

export function failureReason(error='') {
  if (/401|403|authenticat|api.key|unauthorized|登录|权限/i.test(error)) return '服务拒绝了请求，请在电脑上检查登录和访问权限。'
  if (/quota|credit|billing|balance|额度|余额/i.test(error)) return '服务额度不足，请在电脑上检查账户。'
  if (/429|rate.limit|overloaded|限流/i.test(error)) return '服务繁忙，请稍后在电脑上重试。'
  if (/timeout|timed out|connection|network|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|超时|网络/i.test(error)) return '连接服务失败，请在电脑上检查网络后重试。'
  if (/context.length|context.window|too many tokens|上下文/i.test(error)) return '对话过长，请在电脑上缩短上下文后重试。'
  return '服务未能完成请求，请在电脑上查看详情并重试。'
}

type Exchange = Extract<ExternalTurn['process'][number], {kind:'steer'|'question'}> | PhoneSteer
export type ConversationSegment = ProcessSegment & {
  exchange?: Exchange
  steps?: ProcessStep[]
  ref?: string
}
type Status = ExternalTurn['status'] | 'queued' | 'waiting' | 'interrupted'
type Asset = PhoneActivity['assets'][number]
export type ConversationTurn = Omit<PhoneProcess, 'segments'|'from'> & {
  id: string
  user?: string
  inputs: (Asset | ExternalImage)[]
  segments: ConversationSegment[]
  result: string[]
  files: NonNullable<PhoneActivity['files']> | ExternalTurn['files']
  fileCount: number
  missing?: number
  images: Asset[]
  status: Status
  error?: string
  startedAt?: number
  endedAt?: number
  durationMs?: number
}

export function currentStep(plan:ConversationTurn['checklist']) {
  return plan?.current ?? plan?.steps.findLastIndex(step=>step.status==='in_progress') ?? -1
}

function turnData(id:string, user:string|undefined, status:Status, process:PhoneProcess, activity?:PhoneActivity):ConversationTurn {
  return {
    ...process, id, user, status, collapsible: status === 'completed' && process.collapsible,
    result: process.segments.slice(process.finalStart).flatMap(s => s.text ? [s.text] : []),
    files: activity?.files ?? [], fileCount: activity?.fileCount ?? activity?.files?.length ?? 0,
    inputs: activity?.assets.filter(a=>a.input) ?? [],
    images: activity?.assets.filter(a=>!a.input && a.purpose !== 'process') ?? [],
    startedAt: activity?.startedAt, endedAt: activity?.endedAt,
  }
}

function legacyStep(step:PhoneActivity['steps'][number]):ProcessStep {
  const {id,title,tool,detail,command,state:status,durationMs:ms,error,output,additions,deletions} = step
  const name = tool ?? title
  const category = toolCategory(name) ?? (title==='思考摘要' ? 'thinking' : title==='执行计划' ? 'plan' :
    title==='生成图片' ? 'image' : title==='查看图片' ? 'read' : title==='修改文件' ? 'edit' :
    title==='搜索' || title==='搜索网页' ? 'search' : title==='子任务' || title==='协作任务' ? 'agent' : undefined)
  const paths = detail && (category==='read' || category==='edit') ? detail.split('、') : undefined
  return { id,name,category,paths,status,value:detail ?? command ?? name,command,ms,error,output,additions,deletions }
}

// Old peers know the order of messages but not where tools ran. Keep their steps together.
function ordinary(history:Timeline,id:string,user:string|undefined,status:Status,body?:string) {
  const activity = history.activity.get(id)
  const steers = history.steers.get(id) ?? []
  const process = history.process(id)
  const log = new ProcessLog()
  if (!process) {
    if (history.processEnabled === false) {
      for (const step of activity?.steps ?? []) log.step(legacyStep(step))
    }
    const blocks = body == null ? [...history.blocks.values()].filter(b=>b.turnId===id) : []
    for (const [i,part] of splitTurn(body ?? '',steers,blocks,activity?.messageBreaks).entries()) {
      if (part.kind==='steer') log.steer(part.message.messageId)
      else log.body(String(i),part.text)
    }
  }
  const turn = turnData(id,user,status,process ?? log.snapshot(status==='completed'),activity)
  if (!process && status==='running') turn.running ??= '正在处理'
  if (process && body && !process.segments.some(s=>s.messageId || s.text)) {
    turn.segments = [...turn.segments,{text:body,counts:[]}]
    turn.result = [body]
  }
  turn.segments = turn.segments.map((s,i)=>{
    const ref = 'segment/'+i+'/'+id
    const exchange = steers.find(m=>m.messageId===s.steerId)
    return process ? {...s,exchange,ref,steps:history.details.get(ref)} : {...s,exchange,steps:log.details(i)}
  })
  // Older hosts can deliver confirmed steers without a matching process segment.
  // Insert only in the display copy, after assigning the host's detail references.
  if (process && steers.length) {
    let next = 0
    for (const exchange of steers) {
      const steerId = exchange.messageId
      const existing = turn.segments.findIndex(s=>s.steerId===steerId)
      if (existing >= 0) {
        next = existing + 1
        continue
      }
      const anchor = exchange.afterMessageId
      const index = anchor ? turn.segments.findLastIndex(s=>s.messageId===anchor) : -1
      const at = Math.max(next, index + 1)
      turn.segments.splice(at,0,{steerId,exchange,counts:[]})
      if (at < turn.finalStart) turn.finalStart++
      next = at + 1
    }
  }
  if (!process && history.processEnabled===false && turn.segments.length) {
    const first = turn.segments[0]
    if (activity?.omittedSteps) first.ref='steps/'+id
    const images = activity?.assets.filter(a=>a.purpose==='process') ?? []
    if (images.length) {
      first.images = images.slice(0,3).map(a=>a.id)
      first.imageCount = images.length
    }
  }
  return turn
}

export function streamingTurn(history:Timeline, turn:ConversationTurn) {
  const live=ordinary(history,turn.id,turn.user,turn.status)
  return {...turn,checklist:live.checklist,segments:live.segments,finalStart:live.finalStart,result:live.result,running:live.running}
}

const cachedTurns = new WeakMap<object,{key:unknown[];turn:ConversationTurn}>()
export function sessionTurns(history:Timeline, session?:Session, prompts:Record<string,string> = {}) {
  const rows = [...history.rows.values()]
  const files = groupFiles(rows)
  const queue = new Map(history.queue.map(m=>[m.messageId,m]))
  const turns: ConversationTurn[] = []
  const current = session?.currentTurn ?? rows.findLast(r=>r.kind==='state')?.id
  let id = '', user:string|undefined, body:string|undefined, error:string|undefined, status:Status = 'running'
  function flush() {
    if (!id || queue.has(id)) return
    const paths = files.get(id)
    const row = history.rows.get(id)!
    const key = [user,status,body,error,history.activity.get(id),history.processes.get(id),history.steers.get(id),
      history.processEnabled,paths && [...paths].join('\n'),id === current && history.streamVersion()]
    const cached = cachedTurns.get(row)
    if (cached && key.every((v,i)=>v===cached.key[i])) {
      turns.push(cached.turn)
      return
    }
    const turn = ordinary(history,id,user,status,body)
    cachedTurns.set(row,{key,turn})
    if (error) turn.error = error
    if (!turn.fileCount && paths) {
      turn.files = Array.from(paths,path=>({path,additions:null,deletions:null}))
      turn.fileCount = paths.size
    }
    turns.push(turn)
  }
  for (const row of rows) {
    if (row.kind==='state') {
      flush()
      id = row.id
      user = (prompts[id] ?? row.text)?.replace(/^(?:照片附件|附件) · .*$/gm,'').trim()
      body = error = undefined
      const state = id===current ? session?.state ?? row.state : row.state
      status = state==='failed' || state==='waiting' || state==='queued' || state==='interrupted' ? state :
        state==='stopped' || state==='archived' ? 'stopped' : state==='succeeded' || state==='ended' ? 'completed' : 'running'
    } else if (row.kind==='error') {
      status = stopReceipt(row) ? 'stopped' : 'failed'
      error = row.text
    } else if (row.state==='completion') {
      body = row.text
      if (status==='running') status = 'completed'
    }
  }
  flush()
  for (const {messageId,prompt} of queue.values()) {
    turns.push(turnData(messageId,prompt,'queued',{segments:[],finalStart:0,collapsible:false},history.activity.get(messageId)))
  }
  return turns
}

type Bodies = {user?:string,answer?:string,followUp?:ExternalTurn['followUp'],exchanges?:Record<number,ExternalTurn['process'][number]>}
type PageExtras = { bodies?:Record<number,Bodies>, pictures?:Record<number,Record<number,string[]>>, processes?:Record<number,TurnProcess> }
type RecordedTurn = ExternalTurn & { overview?:TurnProcess, exchanges?:Bodies['exchanges'] }

// Attach by object before prependProcess changes the page-relative indices.
export function attachProcesses(turns:RecordedTurn[], extras:PageExtras) {
  for (const turn of turns) {
    const body=extras.bodies?.[turn.number]
    if (body) Object.assign(turn,body)
    const overview = extras.processes?.[turn.number]
    if (overview) turn.overview = overview
    for (const [i,images] of Object.entries(extras.pictures?.[turn.number] ?? {})) {
      const item = turn.process[Number(i)]
      if (item?.kind==='tool') Object.assign(item.tool,{images})
    }
  }
}

const recordedCache = new WeakMap<RecordedTurn,ConversationTurn>()
export function externalTurn(source:RecordedTurn):ConversationTurn {
  const cached=recordedCache.get(source)
  if (cached) return cached
  const log = recordedProcess(source)
  const pending = [...source.process,...Object.values(source.exchanges ?? {})].some(item=>item.kind==='question' && !item.question.answer)
  const status = pending ? 'waiting' : source.status
  const visible = log.snapshot(status==='completed' && !source.error)
  const turn = turnData(String(source.number),source.user,status,source.overview ?? visible)
  const plan=source.process.findLast(item=>item.kind==='steps')
  if (plan?.steps.length) turn.checklist=plan
  const sections = new Map(visible.segments.map((s,i)=>[s.messageId ?? s.steerId,i]))
  // A page may begin in the middle of a segment, before its next message.
  if (source.overview && sections.has(undefined)) {
    const head=turn.segments.findLast(s=>Number(s.messageId ?? s.steerId ?? -1)<source.omittedProcess)
    const key=head?.messageId ?? head?.steerId
    if(key!=null) {
      sections.set(key,sections.get(undefined)!)
      sections.delete(undefined)
    }
  }
  turn.segments = turn.segments.map(s=>{
    const item = source.exchanges?.[Number(s.steerId)] ?? source.process[Number(s.steerId)-source.omittedProcess]
    const exchange = item?.kind==='question' || item?.kind==='steer' ? item : undefined
    const index = sections.get(s.messageId ?? s.steerId)
    return {...s,exchange,steps:index == null ? undefined : log.details(index)}
  })
  const {files,fileCount,error,startedAt,endedAt,durationMs} = source
  Object.assign(turn,{files,fileCount,error,startedAt,endedAt,durationMs,inputs:source.images ?? []})
  if (source.omittedOperations) turn.missing=source.omittedOperations
  recordedCache.set(source,turn)
  return turn
}

export function nativeTurn({info,lines,activity}:NativeThread):ConversationTurn {
  const grouped = new Map<string,NonNullable<typeof info.line>>()
  for (const line of lines.values()) {
    const id = line.id.replace(/\/\d+$/,'')
    const last = grouped.get(id)
    if (last) last.text += line.text
    else grouped.set(id,{...line})
  }
  const log = new ProcessLog()
  let prompt:string|undefined
  const messages = new Map<string,PhoneSteer>()
  for (const [id,{kind,text}] of grouped) {
    if (kind==='text') log.body(id,text)
    if (kind==='prompt') {
      if (!prompt) prompt = text
      else { messages.set(id,{messageId:id,prompt:text}); log.steer(id) }
    }
    if (kind==='summary') log.step({id,name:'thinking',category:'thinking',status:'done',value:text})
    if (kind==='step') log.step(legacyStep({id,title:text.replace(/( · (完成|失败)|…)$/,''),
      state:text.endsWith('…')?'running':text.endsWith(' · 失败')?'failed':'done'}))
  }
  const turn = turnData(info.childId,prompt ?? info.title,info.state,log.snapshot(info.state==='completed'),activity)
  turn.segments.forEach((s,i)=>{ s.steps = log.details(i); s.exchange = messages.get(s.steerId ?? '') })
  return {...turn, startedAt:info.startedAt, endedAt:info.endedAt}
}

export async function withEarlierSteps(turn:RecordedTurn,indices:number[],read:(turn:number,before:number)=>Promise<TurnPage|undefined>,
  display:(steps:ProcessStep[])=>boolean) {
  const initial=turn
  while(true) {
    const data=externalTurn(turn)
    const parts=indices.map(index=>data.segments[index])
    const steps=parts.flatMap(part=>part.steps ?? [])
    if (!display(steps)) return {turn:initial,missing:0}
    if (!turn.omittedProcess) break
    const complete=parts.every(part=>{
      const rows=part.steps ?? []
      const actual=tally(rows)
      return actual.length===part.counts.length && part.counts.every((c,i)=>actual[i]?.category===c.category && actual[i].count===c.count && actual[i].failed===c.failed) &&
        (!part.thinking || rows.some(s=>s.category==='thinking')) && (!part.plan || rows.some(s=>s.category==='plan')) &&
        (!part.imageCount || rows.reduce((n,s)=>n+(s.images?.length ?? 0),0)>=part.imageCount)
    })
    if (complete && (turn.overview || parts[0].messageId || parts[0].steerId)) break
    const page=await read(turn.number,turn.omittedProcess)
    const earlier=page?.turns?.[0]
    if(!earlier) throw Error('读取失败')
    if(!earlier.process.length)return {turn,missing:turn.omittedOperations}
    turn=prependProcess(turn,earlier.process,page?.next)
  }
  return {turn,missing:0}
}

export function detailGroups(segments:ConversationSegment[]) {
  const groups = new Map<number, number[]>()
  let previous:number|undefined
  const notes:number[]=[]
  for (const [i,s] of segments.entries()) {
    if (s.counts.length) {
      groups.set(i,[...notes.splice(0),i])
      previous=i
    } else if (s.thinking || s.plan) {
      if (previous == null) notes.push(i)
      else groups.get(previous)!.push(i)
    }
  }
  return groups
}

export function compactLine(items:Parameters<typeof fitSummary>[0], pictures:number, width:number, scale:number) {
  const lines=scale>1 ? 2 : 1
  // The vocabulary is fixed. Reserve a full em for CJK punctuation as well as ideographs.
  function fits(text:string,n:number,maxLines=lines) {
    const available=(width-n*44-16)/scale
    let used=0, rows=1
    for(const char of text) {
      const glyph=char===' '?4:/[0-9]/.test(char)?9:15
      if(used+glyph>available){rows++;used=0}
      used+=glyph
    }
    return rows<=maxLines
  }
  let visible=Math.min(pictures,3)
  let text=fitSummary(items,mobileOmission,line=>fits(line,visible))
  while(visible && !fits(text,visible)) visible--
  if(visible<Math.min(pictures,3))text=fitSummary(items,mobileOmission,line=>fits(line,visible))
  if(lines===2 && !fits(text,visible,1)){
    // Keep a category together when both lines fit at a comma.
    for(let i=text.lastIndexOf('，');i>0;i=text.lastIndexOf('，',i-1)){
      if(fits(text.slice(0,i+1),visible,1) && fits(text.slice(i+1),visible,1)){
        text=text.slice(0,i+1)+'\n'+text.slice(i+1)
        break
      }
    }
  }
  return {text,visible,extra:visible>1?pictures-visible:0,lines}
}

export function bodyTurns(history:Timeline,session:Session,prompts:Record<string,string>){
  return sessionTurns(history,session,prompts).filter(turn=>turn.status!=='queued' && history.rows.get(turn.id)?.kind==='state')
}

export function turnSummary(history:Timeline,turns:ConversationTurn[],decisions:{turnId:string}[]){
  const checks=new Set(decisions.map(d=>d.turnId))
  for(const row of history.rows.values()){
    if(row.kind==='check')checks.add(row.id.slice('check/'.length))
    if(row.state==='question' && row.text){
      try {checks.add(JSON.parse(row.text).turnId)} catch { /* Decision text is still loading. */ }
    }
  }
  const children=new Set([...history.children.values()].map(child=>child.info.turnId))
  return turns.map((turn,index)=>({
    turn,number:index+1,changed:turn.fileCount>0,
    decision:checks.has(turn.id) || !!history.activity.get(turn.id)?.questions?.length,
    child:children.has(turn.id),
  }))
}
