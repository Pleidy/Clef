import { bookkeeping } from '@clef/provider-admin/turns'
import type { MetricSnapshot } from './types'
import { parseSystemNotification } from '@clef/contracts'
import type { AdminResult, Decision, DesktopNotice, ListPatch, NativeHistorySession, ProviderAdminCommand, SessionInfo } from '@clef/contracts'
import { dialogue, commandTool, displayModel, operationLabel, firstSentence, currentProgress, displayedRequest, plainText, requestText, describeAction, stepTitle, type Route, type SessionRow, type TurnActivity } from '../../ports'
import type { Card } from './gauge-model'
import { hash } from './metrics-index'
import { activity } from '../../main/task-activity'
import { readInfo, readTurnResult } from '../../main/task-ipc'
import type { Sessions } from '../../main/sessions'

type Agent = MetricSnapshot['agents'][number]
type Query = (command:ProviderAdminCommand)=>Promise<AdminResult>
type History = Awaited<ReturnType<typeof dialogue>>
type Entry = {
  key:number; agent:Agent; row?:SessionRow; start?:number; order:number; ended?:number
  phase:Card['phase']; native?:NativeHistorySession; matchAfter?:number
  detail?:{full:boolean; cancel?:()=>void; user?:string; activity?:TurnActivity; failed?:boolean
    history?:History; recent?:History['messages']; readAfter?:number; readAt?:number; final?:boolean}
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
const tail = (s='') => s.length > 1600 ? '…'+s.slice(-1599) : s
function bodyText(raw='') {
  return tail(clean(raw).replace(/^[ \t]*\|?([^|\n]+(?:\|[^|\n]+)+)\|?[ \t]*$/gm,(_,row:string) =>
    row.trim().split(/[ \t]*\|[ \t]*/).join(' · ')))
}
function elapsed(ms:number) {
  const seconds = Math.floor(Math.max(0,ms)/1000)
  return [Math.floor(seconds/60), seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
}

export class GaugeFeed {
  private entries = new Map<string,Entry>()
  private order:Entry[] = []
  private page:Entry[] = []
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
    this.order = this.page = []
    this.watching = undefined
    this.watch(null)
  }

  update(s:MetricSnapshot, hover:boolean, now:number) {
    this.finished=[]
    this.pending=[]
    const waiting=new Set<string>()
    const live = new Set<string>()
    const rows = new Map<string,SessionRow>()
    const agents = new Map(s.agents.map(a=>[a.turnId ?? a.sid ?? a.title,a]))
    for (const row of this.rows.values()) {
      if (row.reused) continue
      if (row.pending) {
        const decisions=this.sessions()?.turnDecisions(row.session,row.turnId) ?? []
        const pending=decisions.filter(d=>d.state.status==='pending')
        for (const n of this.notices) {
          if (n.turnId!==row.turnId || n.decision?.state.status!=='pending') continue
          if (!decisions.some(d=>d.requestId===n.decision!.requestId)) pending.push(n.decision)
        }
        if (pending.length) {
          for (const decision of pending) this.pending.push({row,decision})
          waiting.add(row.turnId)
          agents.delete(row.turnId)
          continue
        }
      }
      const active = row.pending || ['starting','running','waiting','responding'].includes(row.state)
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
      const entry = this.entries.get(id) ?? {key:++this.serial,agent:a,start,order:start ?? a.at,phase:'generating'}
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
      const row = rows.get(id)
      const state = row?.state ?? s.data.finished?.find(a=>a.sid===id)?.state
      if (!e.ended && (state==='completed'||state==='failed'||state==='stopped')) {
        e.ended = now
        e.phase = state
        e.row = row
        e.detail?.cancel?.()
      }
      if (hover && !waiting.has(id)) continue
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
    if (hover && waiting.size) this.order=this.order.filter(e=>!waiting.has(e.agent.turnId!))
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
    this.page=detail ? this.order.slice(start,end) : this.order
    const visible=detail ? this.page : this.page.slice(start,Math.min(end,start+8))
    const ids = detail ? this.page.flatMap(e=>e.agent.session ?? []) : []
    if (JSON.stringify(ids)!==JSON.stringify(this.watching)) {
      this.watching=ids
      this.watch(ids)
    }
    for (const entry of this.entries.values()) {
      const data=entry.detail
      if (data && !visible.includes(entry)) {
        data.cancel?.()
        entry.detail=undefined
      } else if (data && data.full!==detail) {
        if (entry.native) data.full=detail
        else {
          data.cancel?.()
          entry.detail={full:detail}
        }
      }
    }
    for (const entry of visible) {
      const {session,turnId}=entry.agent
      const data:NonNullable<Entry['detail']>=entry.detail ??= {full:detail}
      if (!detail && entry.phase==='waiting' && data.cancel) {
        data.cancel()
        data.cancel=undefined
      }
      if (session && turnId && !data.cancel && (detail || !entry.ended && entry.phase!=='waiting')) {
        data.cancel = activity('',turnId,!entry.ended,value=>{ data.activity=value; this.changed() },[],async()=>{
          const info:SessionInfo=await readInfo({kind:'sessionInfo',sessionId:session})
          return info.turns.slice(0,info.turns.findIndex(t=>t.turnId===turnId)).map(t=>t.turnId)
        })
      }
      if (session && detail && data.user===undefined) {
        data.user=''
        void readInfo({kind:'sessionInfo',sessionId:session}).then((info:SessionInfo)=>{
          if (entry.detail!==data) return
          const input=info.turns.find(t=>t.turnId===turnId)?.input ?? ''
          data.user=cut(clean(displayedRequest(input,entry.row?.title ?? entry.agent.title).text),600)
          data.failed=!data.user
          this.changed()
        }).catch(()=>{
          if (entry.detail===data) { data.failed=true; this.changed() }
        })
      }
      if (entry.native && data.readAfter!==Infinity && (entry.ended ? !data.final : now>=(data.readAfter ?? 0))) {
        data.readAfter=Infinity
        // Claude drops its parser cache after 15s, so the next read is a cold start again.
        const cold=data.readAt===undefined || entry.native.driver==='claude' && now-data.readAt>=15000
        const final=!!entry.ended
        void dialogue(entry.native,this.query,data.history,()=>entry.detail===data).then(history=>{
          if (entry.detail!==data) return
          data.history=history
          const master=history.priorIds?.find(id=>this.masterTitles.has(id) || this.chats?.[id] ||
            [...this.rows.values()].some(row=>row.masterSessionId===id))
          if (master && entry.native) entry.native.nativeId=master
          const messages=history.messages
          const user=messages.findLastIndex(m=>m.role==='user' && !m.steer && (m.human || !parseSystemNotification(m.text)))
          const start=history.clearedAt?.at(-1) ?? 0
          data.user=user>=start ? cut(clean(messages[user].text),600) : ''
          data.recent=messages.slice(Math.max(start,user+1)).filter(m=>m.human || !parseSystemNotification(m.text))
          data.failed=!data.user && !data.recent.length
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
    return clean(this.chats?.[id]?.name || this.masterTitles.get(id) || e.native.title) || e.detail?.user?.split('\n',1)[0]
  }

  private result(row:SessionRow,full=false) {
    const {session,turnId}=row
    const current=this.sessions()?.turnResult(session,turnId)
    if (current) {
      const sentence=preview(current)
      this.sentences.set(turnId,sentence)
      return full ? current : sentence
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

  sections(en:boolean,now:number,expanded=false) {
    this.links.clear()
    const link=(row:SessionRow)=>{
      let key=this.keys.get(row)
      if (key===undefined) this.keys.set(row,key=++this.serial)
      this.links.set(key,row)
      return {key,title:cut(clean(this.chats?.[row.session]?.name || row.title))}
    }
    const requests=this.pending.slice(0,2).map(({row,decision:d})=>{
      const approve=d.prompt.kind==='approval'||d.prompt.kind==='worktree'
      const seconds=Math.max(0,Math.floor((now-d.requestedAt)/1000))
      return {...link(row),approve,source:providerName(row.provider),seconds,
        question:cut(requestText(d)),impact:cut(clean(d.impact))}
    })
    const finished=this.finished.filter(row=>!this.entries.has(row.turnId)).map(row=>{
      const result=!this.order.length || expanded ? this.result(row) : ''
      const at=row.providerEndedAt ?? row.updatedAt
      const mins=at && Math.max(1,Math.floor((now-at)/60000))
      const age=!mins?'':mins<60 ? (en?mins+'m ago':mins+' 分钟前') :
        mins<1440 ? Math.floor(mins/60)+(en?'h ago':' 小时前') : Math.floor(mins/1440)+(en?'d ago':' 天前')
      return {...link(row),age,state:row.state,result}
    })
    return {requests,more:this.pending.length-requests.length,finished}
  }

  route(key:number):Route|undefined {
    const row=this.links.get(key)
    if (row) return {panel:'session',sessionId:row.session,runId:row.run,turnId:row.turnId}

    const e=this.page.find(entry=>entry.key===key)
    if (e?.row) return {panel:'session',sessionId:e.row.session,runId:e.row.run,turnId:e.row.turnId}
    if (e?.native) return {panel:'master',masterSessionId:e.native.nativeId,externalTitle:this.externalTitle(e) || sourceName(e.agent)}
  }

  cards(en:boolean,now:number):Card[] {
    const t=(zh:string,english:string)=>en?english:zh
    return this.page.map(e=>{
      const {agent:a,phase,detail:d,row}=e
      const name=sourceName(a)
      const source=a.session ? 'Clef · '+providerName(a.provider)
        : name==='Claude Desktop' ? t('Claude 桌面端',name) : name
      const decisions=d && row ? this.sessions()?.turnDecisions(row.session,row.turnId) ?? [] : []
      const sending=decisions.find(v=>v.state.status==='decided' && v.state.result.choice.kind==='approve')
      const recent=d?.recent ?? []
      const live=d?.history?.live
      const answers=a.session && a.turnId ? d?.full ? this.sessions()?.recent(a.session,a.turnId) ?? [] : []
        : recent.filter(m=>m.role==='assistant' && !m.questions && !m.error && m.text.trim()).map(m=>m.text)
      const result=e.ended && row && d ? this.result(row,true) : undefined
      const raw=answers.at(-1) || result || ''
      const question=recent.at(-1)?.questions?.find(q=>!q.answer)?.title
      const stepsCommand=d?.activity?.steps.some(s=>s.command && s.status==='running') || live?.tools?.some(s=>commandTool.test(s.name))
      const status={
        generating:t('生成中','Generating'),tool:row?.activity==='commandExecution' || stepsCommand ? t('执行命令','Running command') : t('执行工具','Using tools'),
        waiting:question?t('等你回答','Awaiting reply'):t('等待确认','Awaiting input'),
        completed:t('已完成','Completed'),failed:t('失败','Failed'),stopped:t('已停止','Stopped'),
      }[phase]
      const steps=!d?.full ? [] : d.activity?.steps.filter(s=>s.kind!=='plan').slice(-3).map(s=>({
        approved:decisions.some(v=>v.stepId===s.id && v.state.status==='delivered' && v.state.result.choice.kind==='approve'),
        command:!!s.command,status:s.status,title:cut(s.command && (s.title===s.command || s.title==='commandExecution') ?
          t('运行了 ','Ran ')+s.command : clean(stepTitle(s,t)),1600)
      })) ?? recent.flatMap(m=>m.meta?.tools ?? []).filter(s=>!bookkeeping(s.name) && (s.status!=='running'||!live?.tools?.length)).slice(-3).map(s=>({
        command:commandTool.test(s.name),status:s.status,
        title:cut(s.summary && commandTool.test(s.name) ? s.summary : clean(operationLabel({...s,value:s.summary},t)),1600),
      }))
      const active=d?.activity?.steps.findLast(s=>s.kind==='tool' && s.status==='running')
      const tool=live?.tools?.findLast(s=>s.status==='running' && !bookkeeping(s.name))
      const command=active?.command ?? (tool && commandTool.test(tool.name) ? tool.summary : undefined)
      const action=live?.phase==='thinking'?'reasoning':stepsCommand?'commandExecution':row?.activity ?? (raw?'agentMessage':undefined)
      const progress=currentProgress(d?.activity,d?.full ? undefined : raw || d?.activity?.progress,action,en,live,recent.findLast(m=>m.meta?.steps)?.plan?.current)
      const completed=phase==='completed' ? firstSentence(clean((result || raw)
        .replace(/^[ \t]*(?:#{1,6}\s+.*|\|.*\|)[ \t]*$/gm,'')).replace(/^(?:已完成|Completed)(?:[。.:：!！\s]+|$)/i,'')) : ''
      const failure=row?.failure ?? recent.at(-1)?.error
      const note=sending?.state.status==='decided' ? now-sending.state.result.decidedAt>=10000 ?
        t('送达待确认','Delivery unconfirmed') : t('已批准，正在送达','Approved, delivering') :
        phase==='waiting' ? clean(question) : failure ? clean(describeAction(failure,t)) :
        e.ended ? completed : command
      const user=d?.full ? d.user ?? '' : ''
      const placeholder=d?.failed || !a.session && !e.native && e.matchAfter!==Infinity ?
        t('暂时读不到对话内容','Conversation temporarily unavailable') : t('正在读取…','Loading…')
      return { key:e.key,open:!!this.route(e.key),phase,status,source:cut(source),
        title:cut((a.session ? clean(row?.title ?? a.title) : this.externalTitle(e)) || source),
        model:cut([a.model && displayModel(a.model),a.effort].filter(Boolean).join(' · '),100),
        rate:(!e.ended && a.rate>0?Math.round(a.rate):'—')+' tok/s',
        elapsed:e.start?t('已用 ','Elapsed ')+elapsed((e.ended ?? now)-e.start):'',
        user,earlier:d?.full ? bodyText(answers.at(-2)) : '',steps,
        answer:!d?.full ? '' : !raw && !user && !steps.length ? placeholder : bodyText(raw),
        progress:cut(phase==='waiting' || e.ended ? note || status : progress===command ? progress : clean(progress)),
        note:d?.full ? cut(note,note===progress ? 300 : 800) : '',
      }
    })
  }
}
