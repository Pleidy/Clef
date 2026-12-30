import type { MetricSnapshot } from './types'
import { parseSystemNotification } from '@clef/contracts'
import type { AdminResult, Decision, MessageBlock, SessionTurn, DesktopNotice, ListPatch, NativeHistorySession, ProviderAdminCommand, SessionInfo } from '@clef/contracts'
import { dialogue, commandTool, displayModel, firstSentence, displayedRequest, currentProgress, plainText, requestData, requestText, describeAction, type Route, type SessionRow, type TurnActivity } from '../../ports'
import type { Card } from './gauge-model'
import { hash } from './metrics-index'
import { activity } from '../../main/task-activity'
import { readInfo, readTurnResult } from '../../main/task-ipc'
import type { Sessions } from '../../main/sessions'

type Agent = MetricSnapshot['agents'][number]
type Query = (command:ProviderAdminCommand)=>Promise<AdminResult>
type History = Awaited<ReturnType<typeof dialogue>>
type TurnInfo = Pick<SessionInfo,'workspaceId'|'turns'|'status'>
export type CardBody = {children:SessionRow[]} & (
  | {history:History; id:string; driver:NativeHistorySession['driver']; workspace?:string}
  | {row:SessionRow; info:TurnInfo; turn:SessionTurn; messages:MessageBlock[]; activity?:TurnActivity; decisions:Decision[]}
)
type Entry = {
  key:number; agent:Agent; row?:SessionRow; start?:number; order:number; ended?:number
  phase:Card['phase']; native?:NativeHistorySession; matchAfter?:number
  header?:unknown[]; parts?:unknown[]; rev:number; bodyRev:number
  detail?:{cancel?:()=>void; info?:TurnInfo; loading?:boolean; activity?:TurnActivity; failed?:boolean
    history?:History; start?:number; readAfter?:number; readAt?:number; final?:boolean}
}
function changed(previous:unknown[]|undefined, next:unknown[]) {
  return previous?.length!==next.length || next.some((value,i)=>value!==previous[i])
}

const drivers = new Map<string,'claude'|'codex'|'agy'>([
  ['Claude Code','claude'],['Claude Desktop','claude'],['Codex','codex'],['Antigravity','agy'],
])
const providerName = (id:string) => ({codex:'Codex',claude:'Claude Code',agy:'Antigravity',gemini:'Gemini CLI'}[id] ?? id)
const sourceName = (a:Agent) => a.title.split(' · ')[0]
const clean = (s='') => plainText(s).replace(/^附件 · .*$/gm,'')
  .replace(/(?:file:\/\/)?\/[^\n"'<>]*?\/attachments\/[^\s"'<>)]*/g,'').trim()
const cut = (s='', limit=300) => s.length > limit ? s.slice(0,limit-1)+'…' : s
const preview = (text:string) => firstSentence(clean(cut(text)))
function elapsed(ms:number) {
  const seconds = Math.floor(Math.max(0,ms)/1000)
  return [Math.floor(seconds/60), seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
}

export class GaugeFeed {
  private entries = new Map<string,Entry>()
  private order:Entry[] = []
  private visible:Entry[] = []
  private serial = 0
  private finished:SessionRow[] = []
  private sentences=new Map<string,string>()
  private pending:{row:SessionRow; decision:Decision}[] = []
  private links=new Map<number,SessionRow>()
  private keys=new WeakMap<SessionRow,number>()
  private timer?:ReturnType<typeof setTimeout>
  private watching?:string[]
  notices:DesktopNotice[] = []
  masterTitles = new Map<string,string>()
  chats:ListPatch['chats']

  constructor(private rows:Map<string,SessionRow>, private query:Query,
    private watch:(ids:string[]|null)=>void, private sessions:()=>Sessions|undefined, private changed:()=>void) {}

  close() {
    clearTimeout(this.timer)
    for (const entry of this.entries.values()) { entry.detail?.cancel?.(); entry.detail=undefined }
    this.entries.clear()
    this.links.clear()
    this.finished=[]
    this.pending=[]
    this.order = this.visible = []
    this.watching = undefined
    this.watch(null)
  }

  update(s:MetricSnapshot, hover:boolean, now:number) {
    this.finished=[]
    this.pending=[]
    const excluded=new Set<string>()
    const live = new Set<string>()
    const rows = new Map<string,SessionRow>()
    const agents = new Map(s.agents.map(a=>[a.turnId ?? a.sid ?? a.title,a]))
    for (const row of this.rows.values()) {
      if (row.reused) continue
      const review=row.merge==='ready' && row.state!=='waiting'
      const silent=row.activity==='waitingForAgents' && row.state!=='waiting' && !row.pending &&
        [...this.rows.values()].some(child=>child.masterSessionId===row.session && !child.reused && ['starting','running','responding'].includes(child.state))
      if (review || silent) {
        excluded.add(row.turnId)
        agents.delete(row.turnId)
      } else if (row.pending) {
        for (const {turnId,decision} of this.notices) {
          if (turnId!==row.turnId || decision?.state.status!=='pending' || decision.prompt.kind==='worktree') continue
          this.pending.push({row,decision})
        }
      }
      const active = !review && !silent && (row.pending || ['starting','running','waiting','responding'].includes(row.state))
      if (!active && (row.state==='completed'||row.state==='failed'||row.state==='stopped')) {
        const at=row.providerEndedAt ?? row.updatedAt ?? 0
        let i=this.finished.length
        while (i && at>(this.finished[i-1].providerEndedAt ?? this.finished[i-1].updatedAt ?? 0)) i--
        if (i<3) {
          this.finished.splice(i,0,row)
          if (this.finished.length>3) this.finished.pop()
        }
      }
      if (active || this.entries.has(row.turnId) || agents.has(row.turnId)) rows.set(row.turnId,row)
      if (active && !agents.has(row.turnId)) {
        agents.set(row.turnId,{session:row.session,turnId:row.turnId,provider:row.provider,title:row.title,
          model:row.model,effort:row.effort,rate:0,start:row.startedAt,at:row.updatedAt ?? now})
      }
    }
    for (const [id,a] of agents) {
      const row = a.turnId ? rows.get(a.turnId) : undefined
      if (row && !row.pending && ['completed','stopped','failed'].includes(row.state)) continue
      const start = row?.startedAt ?? a.start
      const entry = this.entries.get(id) ?? {key:++this.serial,agent:a,start,order:start ?? a.at,phase:'generating',rev:0,bodyRev:0}
      entry.agent = a
      entry.row = row
      entry.start ??= start
      entry.ended = undefined
      entry.phase = row?.pending || row?.state==='waiting' ? 'waiting' : a.phase ?? 'generating'
      this.entries.set(id,entry)
      live.add(id)
    }
    clearTimeout(this.timer)
    let next = Infinity
    for (const [id,e] of this.entries) {
      if (live.has(id)) continue
      if (excluded.has(id)) {
        e.detail?.cancel?.()
        this.entries.delete(id)
        continue
      }
      const row = rows.get(id)
      const state = row?.state ?? s.data.finished?.find(a=>a.sid===id)?.state
      if (!e.ended && (state==='completed'||state==='failed'||state==='stopped')) {
        e.ended = now
        e.phase = state
        e.row = row
        e.detail?.cancel?.()
      }
      if (hover && e.ended) continue
      if (!e.ended || now >= e.ended+8000) {
        e.detail?.cancel?.()
        e.detail=undefined
        this.entries.delete(id)
      } else next = Math.min(next,e.ended+8000-now)
    }
    if (next < Infinity) this.timer=setTimeout(this.changed,next)
    for (const id of this.sentences.keys()) {
      if (!this.entries.has(id) && !this.finished.some(row=>row.turnId===id)) this.sentences.delete(id)
    }
    if (hover) this.order=this.order.filter(e=>this.entries.has(e.agent.turnId ?? e.agent.sid ?? e.agent.title))
    if (!hover) this.order = [...this.entries.values()].sort((a,b)=>
      Number(b.phase==='waiting')-Number(a.phase==='waiting') || a.order-b.order || a.key-b.key)
    return this.order.length
  }

  private async match(driver:'claude'|'codex'|'agy', entries:Entry[]) {
    let offset = 0
    const missing = new Map(entries.map(e=>[e.agent.sid,e]))
    while ([...missing.values()].some(e=>e.detail)) {
      const result = await this.query({kind:'history',driver,offset,limit:100})
      if (result.kind!=='history') return
      for (const session of result.sessions) {
        const id = hash(session.nativeId)
        const entry = missing.get(id)
        if (entry?.detail && session.driver===driver) {
          entry.native = session
          entry.detail.failed=false
          missing.delete(id)
        }
      }
      if (result.next===null) break
      offset=result.next
    }
  }

  select(start:number,end:number,detail:boolean) {
    const now=Date.now()
    const visible=this.visible=detail ? this.order.slice(start,end) : []
    const ids=visible.flatMap(e=>e.agent.session ?? [])
    if (JSON.stringify(ids)!==JSON.stringify(this.watching)) {
      this.watching=ids
      this.watch(detail?ids:null)
    }
    for (const entry of this.entries.values()) {
      if (entry.detail && !visible.includes(entry)) {
        entry.detail.cancel?.()
        entry.detail=undefined
      }
    }
    for (const entry of visible) {
      const {session,turnId}=entry.agent
      const data:NonNullable<Entry['detail']>=entry.detail ??= {}
      if (session && turnId && !data.loading) {
        data.loading=true
        void readInfo({kind:'sessionInfo',sessionId:session}).then((info:SessionInfo)=>{
          if (entry.detail!==data) return
          const turns=info.turns.filter(t=>t.turnId===turnId)
          data.failed=!turns.length
          if (!data.failed) {
            data.info={turns,workspaceId:info.workspaceId,status:info.status}
            data.cancel=activity(info.workspaceId,turnId,!entry.ended,value=>{data.activity=value;this.changed()})
          }
          this.changed()
        }).catch(()=>{
          if (entry.detail===data) { data.failed=true; this.changed() }
        })
      }
      if (entry.native && data.readAfter!==Infinity && (entry.ended ? !data.final : now>=(data.readAfter ?? 0))) {
        data.readAfter=Infinity
        const cold=data.readAt===undefined || entry.native.driver==='claude' && now-data.readAt>=600000
        const final=!!entry.ended
        void dialogue(entry.native,this.query,data.history,()=>entry.detail===data,true).then(history=>{
          if (entry.detail!==data) return
          data.history=history
          const master=entry.native?.driver==='agy' ? history.priorIds?.[0] : history.priorIds?.find(id=>this.masterTitles.has(id) || this.chats?.[id] ||
            [...this.rows.values()].some(row=>row.masterSessionId===id))
          if (master && entry.native) entry.native.nativeId=master
          const messages=history.messages
          const user=messages.findLastIndex(m=>m.role==='user' && !m.steer && (m.human || !parseSystemNotification(m.text)))
          const start=(history.clearedAt?.at(-1) ?? 0)-(history.base ?? 0)
          data.start=Math.max(start,user,0)
          data.failed=!messages.length
          entry.start ??= history.live?.startedAt
        }).catch(()=>{ data.failed=true }).finally(()=>{
          if (entry.detail!==data) return
          data.final=final
          const finished=Date.now()
          if (!data.failed) data.readAt=finished
          data.readAfter=finished+(cold && !data.failed ? 5000 : Math.max(5000,(finished-now)*10))
          this.changed()
        })
      }
    }
    const unmatched=visible.filter(e=>!e.agent.session && e.agent.sid && !e.native && now>=(e.matchAfter ?? 0))
    for (const [driver,entries] of Map.groupBy(unmatched,e=>drivers.get(sourceName(e.agent)))) {
      if (!driver) continue
      for (const e of entries) e.matchAfter=Infinity
      void this.match(driver,entries).catch(()=>{}).finally(()=>{
        for (const e of entries) if (!e.native) e.matchAfter=e.detail ? Date.now()+10000 : undefined
        if (entries.some(e=>e.detail)) this.changed()
      })
    }
  }

  private externalTitle(e:Entry) {
    if (!e.native) return ''
    const id=e.native.nativeId
    return clean(this.chats?.[id]?.name || this.masterTitles.get(id) || e.native.title) || clean(e.detail?.history?.messages[e.detail.start ?? 0]?.text).split('\n',1)[0]
  }

  private result(row:SessionRow) {
    const {session,turnId}=row
    const current=this.sessions()?.turn(session,turnId)?.result
    if (current) {
      const sentence=preview(current)
      this.sentences.set(turnId,sentence)
      return sentence
    }
    const cached=this.sentences.get(turnId)
    if (cached!==undefined) return cached
    // The empty entry covers both an in-flight read and a failed read.
    this.sentences.set(turnId,'')
    void readTurnResult(turnId).then(text=>{
      this.sentences.set(turnId,preview(text))
      this.changed()
    }).catch(()=>{})
    return ''
  }

  sections(en:boolean,now:number,info=true) {
    this.links.clear()
    const link=(row:SessionRow)=>{
      let key=this.keys.get(row)
      if (key===undefined) this.keys.set(row,key=++this.serial)
      this.links.set(key,row)
      return {key,title:cut(clean(this.chats?.[row.session]?.name || row.title))}
    }
    if (!info) return {requests:[],more:this.pending.length,finished:[]}
    const requests=this.pending.slice(0,2).map(({row,decision:d})=>{
      const approve=d.prompt.kind==='approval'
      const question=requestText(d)
      const impact=clean(d.impact)
      const seconds=Math.max(0,Math.floor((now-d.requestedAt)/1000))
      return {...link(row),approve,source:providerName(row.provider),seconds,
        question:requestData(question) instanceof Object ? '' : cut(question),
        impact:requestData(d.impact ?? '') instanceof Object ? '' : cut(impact)}
    })
    const finished=this.finished.map(row=>{
      const result=this.result(row)
      const at=row.providerEndedAt ?? row.updatedAt
      const mins=at && Math.max(1,Math.floor((now-at)/60000))
      const age=!mins?'':mins<60 ? (en?mins+'m ago':mins+' 分钟前') :
        mins<1440 ? Math.floor(mins/60)+(en?'h ago':' 小时前') : Math.floor(mins/1440)+(en?'d ago':' 天前')
      return {...link(row),age,state:row.state,result}
    })
    return {requests,more:this.pending.length-requests.length,finished}
  }

  attachment(session:string,turn:string,ref:string) {
    const entry=this.visible.find(e=>e.agent.session===session && e.agent.turnId===turn)
    const input=entry?.detail?.info?.turns[0]?.input
    return input && displayedRequest(input,entry!.agent.title).attachments.some(a=>a.id===ref)
  }

  workspace(turn:string) {
    return this.visible.find(e=>e.agent.turnId===turn)?.detail?.info?.workspaceId
  }

  route(key:number,child?:string):Route|undefined {
    if (child) {
      const entry=this.visible.find(e=>e.key===key)
      const parent=entry?.row?.session ?? entry?.native?.nativeId
      const task=[...this.rows.values()].find(r=>r.session===child && r.masterSessionId===parent && !r.reused)
      if (task) return {panel:'session',sessionId:task.session,runId:task.run}
      return
    }
    const row=this.links.get(key)
    if (row) return {panel:'session',sessionId:row.session,runId:row.run,turnId:row.turnId}

    const e=this.visible.find(entry=>entry.key===key)
    if (e?.row) return {panel:'session',sessionId:e.row.session,runId:e.row.run,turnId:e.row.turnId}
    if (e?.native) return {panel:'master',masterSessionId:e.native.nativeId,externalTitle:this.externalTitle(e) || sourceName(e.agent)}
  }

  cards(en:boolean,now:number):Card[] {
    const t=(zh:string,english:string)=>en?english:zh
    return this.order.map(e=>{
      const {agent:a,phase,detail:d,row}=e
      const name=sourceName(a)
      const source=a.session ? 'Clef · '+providerName(a.provider)
        : name==='Claude Desktop' ? t('Claude 桌面端',name) : name
      const history=d?.history
      const live=history?.live
      const recent=history?.messages.slice(d?.start) ?? []
      const question=recent.at(-1)?.questions?.find(q=>!q.answer)?.title
      const stepsCommand=d?.activity?.steps.some(s=>s.command && s.status==='running') || live?.tools?.some(s=>commandTool.test(s.name))
      const status={
        generating:t('生成中','Generating'),tool:row?.activity==='commandExecution' || stepsCommand ? t('执行命令','Running command') : t('执行工具','Using tools'),
        waiting:question?t('等你回答','Awaiting reply'):t('等待确认','Awaiting input'),
        completed:t('已完成','Completed'),failed:t('失败','Failed'),stopped:t('已停止','Stopped'),
      }[phase]
      const id=row?.session ?? e.native?.nativeId
      let body:CardBody|undefined
      if (d && id) {
        const children=[...this.rows.values()].filter(r=>r.masterSessionId===id && r.session!==id && !r.reused)
        if (history && recent.length && e.native) {
          const {driver,cwd}=e.native
          const workspace=driver==='agy' && cwd.includes('/brain/') ? children[0]?.projectRoot ?? children[0]?.projectId : cwd==='unresolved' ? undefined : cwd
          body={children,id,driver,workspace,history:{priorIds:history.priorIds,messages:recent,live,files:history.files,revision:history.revision,
            clearedAt:history.clearedAt?.includes((history.base ?? 0)+d.start!) ? [0] : []}}
        } else if (row && d.info) {
          const sessions=this.sessions()
          const turn=sessions?.turn(id,row.turnId)
          if (sessions && turn) body={children,row,turn,info:d.info,activity:d.activity,
            messages:sessions.turnBlocks(id,row.turnId),decisions:sessions.turnDecisions(id,row.turnId)
              .filter(d=>d.prompt.kind!=='worktree' && (d.state.status==='delivered' || d.state.status==='void'))}
        }
      }
      const raw=recent.findLast(m=>m.role==='assistant' && !m.questions && !m.error && m.text.trim())?.text
      const action=live?.phase==='thinking'?'reasoning':stepsCommand?'commandExecution':row?.activity ?? (raw?'agentMessage':undefined)
      const failure=row?.failure ?? recent.at(-1)?.error
      const progress=!d ? '' : phase==='waiting' ? clean(question) || status : failure ? clean(describeAction(failure,t)) :
        e.ended ? (row ? this.result(row) : preview(raw ?? '')) || status :
        currentProgress(d?.activity,raw || d?.activity?.progress,action,en,live,recent.findLast(m=>m.meta?.steps)?.plan?.current)
      const placeholder=d?.failed || !a.session && !e.native && e.matchAfter!==Infinity ?
        t('暂时读不到对话内容','Conversation temporarily unavailable') : t('正在读取…','Loading…')
      const card = { key:e.key,open:!!this.route(e.key),detail:!!d,phase,status,source:cut(source),
        title:cut((a.session ? clean(this.chats?.[a.session]?.name || row?.title || a.title) : this.externalTitle(e)) || source),
        model:cut([a.model && displayModel(a.model),a.effort].filter(Boolean).join(' · '),100),
        rate:(!e.ended && a.rate>0?Math.round(a.rate):'—')+' tok/s',
        elapsed:e.start?t('已用 ','Elapsed ')+elapsed((e.ended ?? now)-e.start):'',
        placeholder:d && !body ? placeholder : undefined,progress:cut(progress),
      }
      const header = Object.values(card)
      if (changed(e.header,header)) {
        e.header=header
        e.rev++
      }
      // Wire projections replace individual records. Compare those identities, never their text.
      const parts = !body ? [!!d,d?.failed] : 'history' in body ?
        [body.id,body.driver,body.workspace,body.history.revision ?? history,live,body.history.files,body.history.priorIds,body.history.clearedAt?.length,d?.start,...body.children] :
        [body.row,body.turn,body.info,body.activity,...body.messages,...body.decisions,...body.children]
      if (changed(e.parts,parts)) {
        e.parts=parts
        e.bodyRev++
      }
      return {...card,body,rev:e.rev,bodyRev:e.bodyRev}
    })
  }
}
