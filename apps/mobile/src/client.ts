import { ConnectionCoordinator, type Route } from '@clef/client-runtime'
import * as SecureStore from 'expo-secure-store'
import { phoneNeeds } from './attention'
import { reminderId, nearby, PROTOCOL_VERSION, WireFrame, type Decision, type DecisionResult, type Command } from '@clef/contracts'
import { PhoneInsights, PHONE_GIT_VERSION, PHONE_SERVICES_VERSION, PHONE_EXTERNAL_SYNC_VERSION, PHONE_QUOTA_VERSION, PHONE_INSIGHTS_VERSION, PHONE_TOOLS_VERSION, type PhoneActivity, type PhoneAction, PHONE_LIST_VERSION, type ListPatch, type PhoneExternal, PHONE_CHILD_ASSETS_VERSION, PHONE_MIN_VERSION, RelayGrant, PhoneFrame, type PairedDevice, type PhoneSummary } from '@clef/contracts'
import { b64, randomId } from './crypto'
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import { connect, invitation, type Computer, type Transport } from './transport'
import { Transfer } from './photos'
import { ephemeralExecution, hiddenSession, persistentState, active, command, empty, heads, rejection, launchKey, settle, type Draft, type Local, type Message, type SavedModel, type Session, type SessionBucket } from './tasks'
import type { storage as deviceStorage } from './storage'
import { connectionHint, failureCause, needsAction, type Cause } from './connection'
import { Downloads } from './downloads'
import { attachProcesses, numberedAnswer, replyContext, sendMode, sessionTurns } from './conversation'
import { historyTurns } from './reading'
import { Timeline } from './timeline'
import { defaultView, rememberActivity } from './session-list'

const storage = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const computersKey = 'clef.next.hosts'
const key = (id: string) => 'clef.next.phone.' + id
const inbound = PhoneFrame.or(RelayGrant).or(WireFrame)
export function decisionKey({ requestId, attemptId, revision }: Decision) {
  return { requestId, attemptId, revision }
}
export function pendingTitle(action:string) {
  if(action.startsWith('queue/'))return action.split('/')[1]
  const kind=action.split('/',1)[0]
  return ({stop:'停止任务',resume:'继续任务',quick:'快捷回复',approve:'批准',reject:'拒绝',reply:'回答',
    form:'回答',merge:'合并',discard:'放弃合并'} as Record<string,string>)[kind] ?? '审批'
}
export function choice(result: DecisionResult, deviceId?: string) {
  const name = result.actorId === deviceId ? '你' : ['desktop', 'cli','电脑'].includes(result.actorId) ? '电脑' : '其他设备'
  const action = { approve: '批准', reject: '拒绝', reply: '回答', form: '回答', merge: '合并', discard: '放弃' }
  const answer=result.choice.kind==='reply'?result.choice.text:result.choice.kind==='form'
    ?Object.values(result.choice.values).map(v=>typeof v==='boolean'?v?'是':'否':v).join('、'):''
  return name + (answer?'已回答「'+answer+'」':'已选择'+action[result.choice.kind])
}

type MobileLink = ReturnType<typeof connect> & {
  failure?: Cause
  probe(): Promise<boolean>
  onClose(listener: () => void): () => void
  use(): Promise<void>
}

function directRoute(address: string): Route {
  return address.startsWith('ws://100.') ? 'mesh' : 'lan'
}

export class Client {
  computers: Computer[] = []
  current?: Computer
  device?: PairedDevice
  check?: { code: string, confirm: () => void, waiting: boolean }
  pairing = false
  online = false
  connecting = false
  error = ''
  updated?: number
  onSummary?:(summary:PhoneSummary)=>void
  summary: PhoneSummary = { type: 'phone.summary', sessions: [], decisions: [], more: false }
  newChat=false
  launchKey?:string
  selected?: string
  branch?: string
  lastSend = 0
  jump?: string
  private pendingOpen?: string
  private linked?: {session:string,turn?:string}
  openSessionLink(session:string,turn?:string) {
    if (!this.current) return this.issue('请先连接创建此会话的电脑。')
    if (this.visibleSummary.sessions.some(row=>row.session===session)) return this.view(session,turn,true)
    if (this.online) return this.issue('当前电脑找不到该会话，请检查链接或切换电脑。')
    this.linked={session,turn}
    if (!this.connecting) this.retryNow()
  }
  private seenAlerts=new Set<string>()
  alerts:{key:string,session:string,text:string}[]=[]
  dismissAlert(){
    this.alerts.shift()
    this.changed()
  }
  get visibleSummary() {
    const local=this.local
    // A summary can beat the dispatch receipt, including on cold start. Match
    // the run key assigned by the phone launcher, never the prompt or title.
    const ops=[...this.local.pendingDeleteOps ?? [],...this.local.messages.filter(m=>m.sent && m.key===this.ephemeral?.key).map(m=>m.id)]
    if(local.ephemeralOp)ops.push(local.ephemeralOp)
    const runs=new Set(ops.map(id=>'run/'+b64(sha256(utf8ToBytes(JSON.stringify([this.current!.deviceId,id]))))
      .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')))
    if(!runs.size && !local.ephemeralIds?.length && !local.pendingDeletes?.length)return this.summary
    const hidden=new Set([...local.ephemeralIds ?? [],...local.pendingDeletes ?? []])
    for(const row of this.summary.sessions)if(runs.has(row.run) || row.parentSessionId && hidden.has(row.parentSessionId))hidden.add(row.session)
    return {...this.summary,sessions:this.summary.sessions.filter(row=>!hidden.has(row.session)),
      decisions:this.summary.decisions.filter(d=>!hidden.has(d.sessionId))}
  }
  get needs(){return phoneNeeds(this.visibleSummary,this.local.noted,this.device?.access==='readOnly')}
  private reminders(){
    const activeKeys=new Set<string>()
    const add=(key:string,session:string,text:string)=>{
      activeKeys.add(key)
      if(this.seenAlerts.has(key))return
      this.seenAlerts.add(key)
      if(this.online && !this.background && session!==this.selected && !this.local.noted?.includes(key))
        this.alerts.push({key,session,text})
    }
    const {requests,blocked}=this.needs
    for(const {decision,sessionId} of requests){
      const kind=decision.prompt.kind
      const row=this.summary.sessions.find(s=>s.session===sessionId)
      add(reminderId(decision),row?.continuation?row.parentSessionId??sessionId:sessionId,kind==='approval'?'需要审批':kind==='worktree'?'需要审阅合并':'有问题等你回答')
    }
    for(const {row,key,text} of blocked)add(key,row.continuation?row.parentSessionId??row.session:row.session,text)
    this.alerts=this.alerts.filter(a=>activeKeys.has(a.key) && a.session!==this.selected)
  }
  openWhenReady(id:string) {
    if(this.ephemeralOpen && !hiddenSession(this.local,id)){
      ;(this.local.ephemeralIds??=[]).push(id)
      this.persist()
    }
    if(this.summary.sessions.some(r=>r.session===id)) this.view(id)
    else this.pendingOpen=id
  }
  reloadSession(id:string){
    this.infoCache=undefined
    this.histories.delete(id)
    if(this.selected===id)this.view(id,undefined,true)
  }
  readonly recentExternal=new Map<string,PhoneExternal & {position:import('./reading').ReadingPosition}>()
  activities(session:string){return this.histories.get(session)?.activity.values()}
  private histories = new Map<string, Timeline>()
  private activityDirty = false
  private subscription?: string
  get currentSubscription(){return this.subscription}
  private link?: MobileLink
  local = empty()
  route: Transport = { kind: 'direct' }
  readonly transfers = new Map<Message, Transfer>()
  private uploadWatches=new Map<Message,{timer:ReturnType<typeof setTimeout>,index:number,retried:boolean}>()
  readonly confirmed = new Map<string, {text:string, activity:PhoneActivity}>()
  hostVersion?: {version:string,build:number}
  get protocolVersion() { return this.protocol }
  private protocol = 0
  private endBackground?: () => void
  private waiting = new Map<string,ReturnType<typeof setTimeout>>()
  private files?: typeof deviceStorage
  private misses = new Map<string, number>()
  private coordinator?: ConnectionCoordinator<MobileLink>
  private recheck?: ReturnType<typeof setInterval>
  private syncTimer?: ReturnType<typeof setTimeout>
  private networkAvailable = true
  private cellular = false
  private background = false
  private backgroundTimer?: ReturnType<typeof setTimeout>
  private holdUntil = 0
  private static readonly holdMs = 10_000
  private restoring = false
  readonly connectionLog: string[] = []
  private logConnection(event: string) {
    this.connectionLog.unshift(new Date().toLocaleTimeString() + ' · ' + event)
    if (this.connectionLog.length > 12) this.connectionLog.pop()
  }
  get recovering() { return this.restoring && this.reconnecting && !this.cause }
  get canRetry() { return !this.online && this.cause !== 'offline' && !this.recovering && (!this.connecting || !!this.cause) }
  cause?: Cause
  get reconnecting() { return !!this.coordinator && !this.online && !needsAction(this.cause) && this.networkAvailable }
  get connectionInfo() {
    if (this.recovering) return ['正在恢复连接…', '会话和草稿已保留，连接后自动同步。'] as const
    const c = this.current
    const local = !!c && !c.relay && !c.alternate && directRoute(c.address) === 'lan'
    const cause = this.cause
    if (!cause) return [this.connecting ? '正在连接电脑…' : '已断开连接', ''] as const
    return connectionHint(local && this.cellular && !needsAction(cause) && cause !== 'offline' ? 'wifi' : cause, local)
  }
  private saving = Promise.resolve()
  private deviceName?: string
  private changed: () => void
  private renderTimer?: ReturnType<typeof setTimeout>
  private renderSoon() {
    this.renderTimer ??= setTimeout(()=>{
      this.renderTimer=undefined
      this.changed()
    },48)
  }

  constructor(changed: () => void, files?: typeof deviceStorage, deviceName?: string) {
    this.deviceName = deviceName
    this.changed = changed
    this.files = files
  }
  private downloads = new Downloads()
  subscribed(id: string) { return this.online && (this.subscription === id || id==='preview' && this.contentEnabled) }
  requestChildAssets(info: Extract<PhoneFrame, { type: 'phone.child' }>) {
    if (this.protocol < PHONE_CHILD_ASSETS_VERSION || !this.online || !this.subscription) return
    const { subscriptionId, turnId, childId } = info
    if (this.subscription!==subscriptionId) {
      this.link?.send({type:'phone.refreshAssets',subscriptionId:this.subscription,turnIds:[turnId]})
      return
    }
    this.link?.send({ type: 'phone.childAssets', subscriptionId, turnId, childId })
  }
  listRevision=0
  private listRequest?: string
  note(key: string) {
    if (this.local.noted?.includes(key)) return
    this.local.noted = [...(this.local.noted ?? []), key].slice(-512)
    this.alerts=this.alerts.filter(a=>a.key!==key)
    if (this.device?.access === 'control') this.organize({ noted: [key] })
    else {
      this.local.localNoted = [...(this.local.localNoted ?? []), key].slice(-512)
      this.listRevision++
      this.persist()
    }
    this.changed()
  }
  private refreshRequest?:string
  get refreshing(){return !!this.refreshRequest}
  refreshList(){
    if(!this.online)return this.retryNow()
    const request=randomId()
    this.refreshRequest=request
    if(!this.link?.send({type:'phone.organize',request,patch:{},seed:false,...(this.contentEnabled && {refresh:true})}))
      this.refreshRequest=undefined
    this.changed()
  }
  pin(session:string,pinned:boolean){
    const chats=this.local.chats??={}
    chats[session]={...chats[session],pinned}
    this.organize({chats:{[session]:{pinned}}})
  }
  archive(session:string,archived:boolean){
    const chats=this.local.chats??={}
    chats[session]={...chats[session],archived}
    this.organize({chats:{[session]:{archived}}})
  }
  organize(patch: ListPatch) {
    this.listRevision++
    if (this.device?.access === 'readOnly') return
    ;(this.local.listQueue ??= []).push({ request: randomId(), patch })
    this.persist()
    this.syncList()
  }
  private syncList(initial = false) {
    if (this.protocol < PHONE_LIST_VERSION || !this.online || this.listRequest) return
    const control = this.device?.access === 'control'
    const seed = (!this.local.listSeeded || this.enhanced && !this.local.seed21) && control
    const queued = control ? this.local.listQueue?.[0] : undefined
    if (!initial && !seed && !queued) return
    const view = this.local.listView
    const patch: ListPatch = seed ? { mode: view?.mode, sort: view?.sort, order: view?.order,
      ...(this.enhanced && { folders: Object.fromEntries(Object.entries(this.local.folders ?? {}).map(([id,{name,order,pinned,removed}])=>[id,{name,order,pinned,removed}])) }),
      chats: Object.fromEntries(Object.entries(this.local.chats ?? {}).map(([key, { pinned, archived, name, folder }]) =>
        [key, { ...(this.enhanced && {folder}), pinned: pinned || undefined, archived: archived || undefined, name }])) } : queued?.patch ?? {}
    for (const fields of Object.values(patch.chats ?? {})) Reflect.deleteProperty(fields,'deleted')
    const request = seed ? randomId() : queued?.request ?? randomId()
    this.listRequest = request
    if (!this.link?.send({ type: 'phone.organize', request, patch, seed })) this.listRequest = undefined
  }
  ephemeral?: {key:string, session?:string, drafts:Record<string,Draft>}
  ephemeralOpen=false
  get activeEphemeral(){return this.ephemeralOpen ? this.ephemeral : undefined}
  get mediaKey(){return this.ephemeralOpen ? 'ephemeral:'+this.current!.deviceId : this.current!.deviceId}
  get drafts(){return this.activeEphemeral?.drafts ?? this.local.drafts}
  beginEphemeral(){
    this.ephemeral??={key:'ephemeral:'+randomId(),drafts:{}}
    this.ephemeralOpen=true
    this.newChat=!this.ephemeral.session
    this.view(this.ephemeral.session)
  }
  closeEphemeral(){
    this.ephemeralOpen=false
    this.newChat=false
    this.view()
  }
  resetEphemeral(){
    this.destroyEphemeral()
    this.beginEphemeral()
  }
  private bindEphemeral(session:string){
    this.ephemeral!.session=session
    ;(this.local.ephemeralIds??=[]).unshift(session)
    this.listRevision++
  }
  destroyEphemeral(){
    const {key,session,drafts}=this.ephemeral!
    const local=this.local
    const ids=local.ephemeralIds ?? []
    if(local.ephemeralOp){
      ;(local.pendingDeleteOps??=[]).push(local.ephemeralOp)
      delete local.ephemeralOp
    }
    const own=(id:string)=>id===key || ids.includes(id)
    const remove=(draft:Draft)=>{for(const photo of draft.photos ?? [])this.files?.remove(photo)}
    for(const draft of Object.values(drafts))remove(draft)
    local.messages=local.messages.filter(m=>{
      if(!own(m.key))return true
      if(m.sent && !m.attempt)(local.pendingDeleteOps??=[]).push(m.id)
      this.clearReceipt(m.id)
      local.unconfirmed=local.unconfirmed?.filter(id=>id!==m.id)
      this.stopWatch(m)
      this.transfers.get(m)?.cancel(this.online)
      this.transfers.delete(m)
      remove(m.draft)
      return false
    })
    for(const [op,entry] of Object.entries(local.retrieved ?? {}))if(own(entry.session)){
      remove(entry.draft)
      delete local.retrieved![op]
    }
    for(const [turn,owner] of Object.entries(local.promptOwners ?? {}))if(own(owner)){
      delete local.prompts[turn]
      delete local.promptOwners![turn]
    }
    if(local.launches)delete local.launches[key]
    if(session)(local.pendingDeletes??=[]).push(...ids.filter(id=>!this.summary.sessions.find(row=>row.session===id)?.parentSessionId))
    for(const id of ids)this.histories.delete(id)
    local.ephemeralIds=[]
    if(this.current)this.files?.clearTemporary(this.current!.deviceId)
    this.ephemeral=undefined
    this.infoCache=undefined
    this.closeEphemeral()
    this.persist()
    if(session)void this.deleteTemporary()
    for(const op of local.pendingDeleteOps ?? [])this.checkReceipt(op)
  }
  private deleting?:Local
  private async deleteTemporary(){
    const local=this.local
    if(!this.canDecide || this.deleting===local)return
    this.deleting=local
    // The engine deletes a parent and its queue and children in one operation.
    const tried=new Set<string>()
    while(this.local===local && this.canDecide){
      const session=local.pendingDeletes?.find(id=>!tried.has(id))
      if(!session)break
      tried.add(session)
      try {
        const result=await this.tool({kind:'delete',session})
        if(this.local!==local)break
        const deleted=new Set<string>(result.deleted ?? [session])
        local.pendingDeletes=local.pendingDeletes?.filter(id=>!deleted.has(id))
        this.persist()
      } catch { /* Keep the ID for the next connection. */ }
    }
    if(this.deleting===local)this.deleting=undefined
  }
  // A picker or export may stay open across the first dispatch receipt.
  private launchDestinations=new WeakMap<Message,string>()
  attachmentTarget(key:string) {
    const launch=this.local.messages.find(m=>m.key===key && !m.attempt && !m.failure)
    return ()=>launch ? this.launchDestinations.get(launch) ?? key : key
  }
  private bindLaunches(rows:Session[]) {
    const local=this.local
    for (const [key,id] of Object.entries(local.launches ?? {})) {
      const row=rows.find(s=>s.session===id)
      if (!row) continue
      for (const m of local.messages) {
        if (m.key!==key || m.sent || m.failure) continue
        m.key=id
        m.attempt=row.attempt
        m.mode='queue'
      }
      const drafts=hiddenSession(local,key) ? this.ephemeral!.drafts : local.drafts
      const draft=drafts[key]
      if ((draft?.text || draft?.photos?.length) && !drafts[id]) {
        drafts[id]={text:draft.text,photos:draft.photos}
        drafts[key]={text:'',project:draft.project}
      }
      delete local.launches![key]
    }
  }
  private reconcile(rows:Session[], deleted?:Set<string>) {
    const ids = new Set(rows.map(row=>row.session))
    const virtual = new Set(rows.filter(row=>row.external).map(row=>row.session))
    const local = this.local
    const trim = (patch:ListPatch) => {
      for (const [id,fields] of Object.entries(patch.chats ?? {})) {
        Reflect.deleteProperty(fields,'deleted')
        if (!ids.has(id)) delete patch.chats![id]
        else if (!virtual.has(id)) delete fields.name
      }
      if (patch.order) patch.order=patch.order.filter(id=>ids.has(id))
    }
    trim({chats:local.chats})
    // Absence from a snapshot is not a deletion receipt. Retain the outbox
    // but never send to an absent session or to a different attempt.
    if (deleted) {
      if(local.lastChat && deleted.has(local.lastChat.session))delete local.lastChat
      for (const [key,id] of Object.entries(local.launches ?? {})) {
        if (!deleted.has(id)) continue
        delete local.launches![key]
        for (const m of local.messages) if (m.key===key) m.failure='原会话已删除，请核对后重发。'
      }
      local.messages=local.messages.filter(m=>{
        if (!deleted.has(m.key)) return true
        this.stopWatch(m)
        this.transfers.get(m)?.cancel(this.online)
        this.transfers.delete(m)
        this.clearReceipt(m.id)
        for (const p of m.draft.photos ?? []) this.files?.remove(p)
        return false
      })
    }
    this.bindLaunches(rows)
    for (const row of rows) {
      if (row.currentTurn && local.prompts[row.currentTurn]) (local.promptOwners ??= {})[row.currentTurn] = row.session
    }
    if (local.listView) trim(local.listView)
    for (const item of local.listQueue ?? []) trim(item.patch)
    local.listQueue = local.listQueue?.filter(({patch})=>Object.keys(patch.chats??{}).length || patch.order?.length ||
      patch.mode || patch.sort || patch.folders || patch.noted?.length)
    for (const key of Object.keys(local.drafts)) {
      if (key==='new'||key.startsWith('new:')||key.startsWith('chat:')) continue
      if (deleted?.has(key.replace(/^external\//,''))) {
        for (const p of local.drafts[key].photos ?? []) this.files?.remove(p)
        delete local.drafts[key]
      }
    }
    for (const [turn,owner] of Object.entries(local.promptOwners??{})) if (!ids.has(owner)) {
      delete local.promptOwners![turn]
      delete local.prompts[turn]
    }
    for (const row of this.summary.sessions) if (row.currentTurn && !ids.has(row.session)) delete local.prompts[row.currentTurn]
    for (const turn of Object.keys(local.prompts)) if (!local.promptOwners?.[turn] && !rows.some(r=>r.currentTurn===turn)) delete local.prompts[turn]
    for (const cache of [this.recentExternal,this.histories]) for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id)
    if (this.selected && !ids.has(this.selected) && !Object.values(local.launches ?? {}).includes(this.selected)) this.view(undefined)
    this.infoCache = undefined
  }
  private acceptList(data: Extract<PhoneFrame, { type: 'phone.preferences' }>) {
    this.listRevision++
    if(data.ack===this.refreshRequest)this.refreshRequest=undefined
    if (data.ack && data.ack === this.listRequest) {
      this.listRequest = undefined
      if (this.device?.access === 'control') {
        this.local.listSeeded = true
        if(this.enhanced) this.local.seed21=true
        if (this.local.listQueue?.[0]?.request === data.ack) this.local.listQueue.shift()
      }
    }
    this.local.noted = [...new Set([...(data.value.noted ?? []), ...(this.local.localNoted ?? []),
      ...(this.local.listQueue ?? []).flatMap(item => item.patch.noted ?? [])])].slice(-512)
    this.alerts=this.alerts.filter(a=>!this.local.noted?.includes(a.key))
    const chats = this.local.chats ??= {}
    for (const patch of [data.value, ...this.local.listQueue?.map(item => item.patch) ?? []]) {
      for (const [id, fields] of Object.entries(patch.chats ?? {})) chats[id] = { ...chats[id], ...fields }
      const folders = this.local.folders ??= {}
      for (const [id, fields] of Object.entries(patch.folders ?? {})) folders[id]={...folders[id],...fields}
      const view = this.local.listView ?? defaultView
      this.local.listView = { ...view, mode: patch.mode ?? view.mode, sort: patch.sort ?? view.sort, order: patch.order ?? view.order }
    }
    if (this.online) this.reconcile(this.summary.sessions)
    this.persist()
    this.syncList()
  }
  get externalSync(){return this.protocol>=PHONE_EXTERNAL_SYNC_VERSION}
  readonly externalUpdates=new Set<(session:string)=>void>()
  get supportsGit() {return this.protocol>=PHONE_GIT_VERSION}
  get supportsServices() {return this.protocol>=PHONE_SERVICES_VERSION}
  get supportsQuota() { return this.protocol >= PHONE_QUOTA_VERSION }
  get supportsInsights() { return this.protocol >= PHONE_INSIGHTS_VERSION }
  get turnHistory() { return this.protocol >= 30 }
  get contentEnabled() { return this.protocol >= 28 }
  get enhanced() { return this.protocol >= PHONE_TOOLS_VERSION }
  private pendingTools = new Map<string,(data:string,more:boolean,disconnected?:boolean)=>void>()
  private insights?:{device:Client['device'],until:number,promise:Promise<PhoneInsights>}
  modelInsights(){
    if(this.insights && this.insights.device===this.device && this.insights.until>Date.now())return this.insights.promise
    const promise=this.tool({kind:'modelInsights'}).then(data=>PhoneInsights.parse(data))
    this.insights={device:this.device,until:Date.now()+15*60000,promise}
    promise.catch(()=>{if(this.insights?.promise===promise)this.insights=undefined})
    return promise
  }
  private infoCache?: {key:string,until:number,promise:Promise<any>}
  sessionInfo(row:Session) {
    const key=JSON.stringify([row.session,row.attempt,row.currentTurn,row.state,row.updatedAt,this.timeline?.revision])
    if(this.infoCache?.key===key && Date.now()<this.infoCache.until)return this.infoCache.promise
    const promise=this.tool({kind:'info',session:row.session})
    this.infoCache={key,until:Date.now()+(active(row)?1500:15000),promise}
    promise.catch(()=>{if(this.infoCache?.promise===promise)this.infoCache=undefined})
    return promise
  }
  async externalPicture(session:string, path:string, original:boolean): Promise<PhoneActivity['assets'][number]> {
    const uploaded = /^[a-f0-9]{64}\.\w+$/.test(path)
    const result = await this.tool({kind:'preview',session,path,uploaded},!original)
    return result.asset
  }
  tool(action: PhoneAction, small = false, signal?:AbortSignal): Promise<any> {
    return new Promise((resolve,reject)=>{
      if(signal?.aborted)return reject(Error('已取消'))
      if (action.kind.startsWith('git') && !this.supportsGit) return reject(Error('请升级电脑端后管理 Git 分支'))
      if (['saveService','deleteService','pullServiceKey','pushServiceKey'].includes(action.kind) && (!this.supportsServices || !this.canDecide))
        return reject(Error('请连接新版 Mac 并授予控制权限'))
      if (!this.online || !this.enhanced || action.kind==='quota' && !this.supportsQuota) return reject(Error('请连接电脑后重试。'))
      const prefix = action.kind==='subagents' && action.agent ? 'process/text/' : action.kind==='preview' && small ? 'picture/' : ''
      const request = (this.protocol >= 31 ? prefix : '') + randomId()
      const link = this.link
      let text = ''
      const finish=()=>{
        this.pendingTools.delete(request)
        clearTimeout(timer)
        signal?.removeEventListener('abort',cancel)
      }
      const cancel=()=>{finish();reject(Error('已取消'))}
      signal?.addEventListener('abort',cancel)
      const timer = setTimeout(()=>{ finish(); reject(Error('未收到结果，请核对后再操作')) },action.kind==='subagents' && action.agent ? 120000 : 60000)
      this.pendingTools.set(request,(data,more,disconnected)=>{
        text += data
        if (!disconnected && more && text.length<6100000) return
        finish()
        try {
          if (disconnected) throw Error('连接已中断，请重新连接后核对结果。')
          if (link !== this.link || more) throw Error('连接已更改或结果过大')
          const value = JSON.parse(text)
          if (value.error) throw Error(/[一-龥]/.test(value.error)?value.error:rejection(value.error))
          if (action.kind==='delete') {
            const ids = new Set<string>(value.deleted ?? [action.session])
            this.reconcile(this.summary.sessions.filter(r=>!ids.has(r.session)),ids)
            this.summary = {...this.summary,sessions:this.summary.sessions.filter(r=>!ids.has(r.session)),
              decisions:this.summary.decisions.filter(d=>!ids.has(d.sessionId))}
            this.persist()
          }
          if (action.kind==='rename' && !action.external) {
            const chat = this.local.chats?.[action.session]
            if (chat) delete chat.name
            this.persist()
          }
          if (action.kind==='gitStatus' && this.selected===action.session && this.branch!==value.branch) {
            this.branch=value.branch
            this.changed()
          }
          if (action.kind === 'subagents' && value.turns) attachProcesses(value.turns,value)
          resolve(value)
        } catch(e){ reject(e) }
      })
      if (!link?.send({type:'phone.action',request,action})) {
        finish(); reject(Error('当前连接不可用'))
      }
    })
  }
  private historyRequests = new Map<string, (value?: PhoneExternal) => void>()
  history(session: string, offset = 0, submit?: { ticket: string; prompt: string }, revision?: string, process?:{processTurn:number,before:number}, signal?:AbortSignal,original=false) {
    return new Promise<PhoneExternal | undefined>(resolve => {
      if (signal?.aborted || !this.online || this.protocol < PHONE_LIST_VERSION || (submit && !this.canDecide)) return resolve(undefined)
      const request = (this.protocol >= 31 ? original ? 'process/text/original/' : 'process/text/' : '') + randomId()
      // Opted-in engines send optional metadata before the ordinary v31 history page.
      let extra = ''
      this.pendingTools.set(request, chunk => { extra += chunk })
      const cancel=()=>this.historyRequests.get(request)?.()
      if(!submit)signal?.addEventListener('abort',cancel,{once:true})
      const timer = setTimeout(cancel, submit ? 25000 : 12000)
      this.historyRequests.set(request, value => {
        clearTimeout(timer)
        signal?.removeEventListener('abort',cancel)
        this.historyRequests.delete(request)
        this.pendingTools.delete(request)
        if (value?.turns && extra) {
          const data=JSON.parse(extra)
          attachProcesses(value.turns,data)
          if(data.fork)Object.assign(value,{fork:true})
        }
        if (value?.session === session && session === this.selected && !this.subscription && !offset && !process && !submit)
          this.branch = value.branch
        resolve(value?.session === session ? value : undefined)
      })
      if (!this.link?.send({ type: 'phone.history', session, request, ...(this.turnHistory ? process ?? {turnOffset:offset} : {offset}), submit, ...(this.enhanced && {recent:true,revision}) })) this.historyRequests.get(request)?.()
    })
  }
  private modelWarmup?: ReturnType<typeof setTimeout>
  private warmModels() {
    clearTimeout(this.modelWarmup)
    const routes = this.local.catalog.routes ?? []
    const selected = this.summary.sessions.find(s=>s.session===this.selected)
    const id = selected?.execution?.routeId ?? this.local.drafts[this.selected ?? this.launchKey ?? launchKey(this.local.project)]?.execution?.routeId
      ?? this.local.catalog.profiles[0]?.routeId
    if (id) this.requestModels(id)
    const others = routes.filter(r=>r.id!==id)
    const next = () => {
      const route = others.shift()
      if (!this.online || !route) return
      this.requestModels(route.id)
      if (others.length) this.modelWarmup=setTimeout(next,350)
    }
    if (others.length) this.modelWarmup=setTimeout(next,450)
  }
  private modelRequests = new Map<string, number>()
  requestModels(routeId: string, force = false) {
    const route = this.local.catalog.routes?.find(r => r.id === routeId)
    if (!this.online || !route) return
    const elapsed = Date.now() - (this.modelRequests.get(routeId) ?? 0)
    if (!force && elapsed < (route.failed === false ? 300_000 : 12_000)) return
    if (this.link?.send({ type: 'phone.models', routeId })) this.modelRequests.set(routeId, Date.now())
  }
  download(subscription: string, id: string, size: number, offset: number, consume: (data: string, length: number) => void, signal?:AbortSignal) {
    return this.downloads.read(subscription, id, size, offset,
      frame => this.subscribed(subscription) && !!this.link?.send(frame), consume, signal)
  }
  private draftListeners = new Set<()=>void>()
  subscribeDraft = (listener:()=>void) => {
    this.draftListeners.add(listener)
    return () => { this.draftListeners.delete(listener) }
  }
  private saveVersion=0
  private savingLocal=false
  private saveTimer?: ReturnType<typeof setTimeout>
  private writeLocal() {
    this.saveVersion++
    this.savingLocal=false
    clearTimeout(this.saveTimer)
    this.saveTimer=undefined
    if (this.current) this.files?.save(this.current.deviceId,persistentState(this.local))
    this.activityDirty=false
  }
  private scheduleSave() {
    clearTimeout(this.saveTimer)
    const v=++this.saveVersion
    this.saveTimer=setTimeout(async ()=>{
      this.saveTimer=undefined
      const id=this.current?.deviceId, local=this.local
      const current=()=>this.saveVersion===v && this.local===local && this.current?.deviceId===id
      if(!id||!this.files)return
      this.savingLocal=true
      try {
        if(this.files.stage) await this.files.stage(id,persistentState(local),current)
        else this.writeLocal()
      } catch {
        if(current()){
          try {this.writeLocal()}
          catch {this.activityDirty=true;this.issue('草稿暂未写入，请检查手机存储空间。')}
        }
      } finally {
        if(current())this.savingLocal=false
      }
    },350)
  }
  persist() {
    this.writeLocal()
    this.changed()
  }
  private flushActivity() {
    if ((this.activityDirty || this.saveTimer || this.savingLocal) && this.current) this.writeLocal()
  }
  rememberModel(bucket: SessionBucket, saved: SavedModel) {
    (this.local.lastModel ??= {})[bucket] = saved
    this.persist()
  }
  draft(key: string, draft: Draft) {
    this.drafts[key] = draft
    if(!this.ephemeralOpen)this.scheduleSave()
    for(const listener of this.draftListeners)listener()
  }
  project(id: string) {
    this.local.project = id
    this.persist()
  }
  restore(m: Message) {
    const current = this.drafts[m.key]
    this.drafts[m.key] = m.draft
    if (current?.text || current?.photos?.length) {
      m.draft = current
      m.failure = '已暂存的草稿'
    } else this.local.messages = this.local.messages.filter(row => row !== m)
    this.persist()
  }
  edit(m: Message, text?: string) {
    if (m.sent) return
    if (text) m.draft.text = text
    else {
      for (const photo of m.draft.photos ?? []) this.files?.remove(photo)
      this.local.messages = this.local.messages.filter(row => row !== m)
    }
    this.persist()
  }
  private stopWatch(m:Message) {
    clearTimeout(this.uploadWatches.get(m)?.timer)
    this.uploadWatches.delete(m)
  }
  private watchUpload(m:Message, transfer:Transfer, retry=false) {
    const index=transfer.index
    const last=this.uploadWatches.get(m)
    const retried=retry || (last?.index===index && last.retried)
    this.stopWatch(m)
    const timer=setTimeout(()=>{
      this.stopWatch(m)
      if(!this.canDecide || this.transfers.get(m)!==transfer || m.failure || transfer.index!==index)return
      if(!retried) {
        transfer.retry(false)
        this.watchUpload(m,transfer,true)
        this.renderSoon()
        return
      }
      m.failedFile=index
      m.failure=(transfer.current.name ?? '附件')+' · 上传超时，可单独重试该文件。'
      this.persist()
      this.flush()
    },20000)
    this.uploadWatches.set(m,{timer,index,retried})
  }
  cancelUpload(m: Message) {
    this.stopWatch(m)
    this.transfers.get(m)?.cancel(this.online)
    this.transfers.delete(m)
    delete m.failedFile
    this.restore(m)
    this.flush()
  }
  issue(text: string) { this.error = text; this.changed() }
  send(draft: Draft, session?: Session, retry?: Message, mode?: 'steer' | 'queue', draftKey?: string) {
    if (this.device?.access === 'readOnly') return
    if (session && !retry) {
      const history = this.histories.get(session.session)
      if (history) {
        const { pending, recent } = replyContext(history)
        draft = { ...draft, text: numberedAnswer(draft.text, pending?.group ?? (active(session) ? recent : undefined)) }
      }
    }
    this.lastSend = Date.now()
    const key = draftKey ?? session?.session ?? this.activeEphemeral?.key ?? launchKey(draft.project)
    if(!session && this.ephemeralOpen && draft.execution)
      draft={...draft,execution:ephemeralExecution(draft.execution,draft.requestedPermission)}
    const m: Message = { draft, key, sent: false, id: randomId(), attempt: session?.attempt, mode }
    if (retry) this.local.messages.splice(this.local.messages.indexOf(retry), 1, m)
    else {
      this.local.messages.push(m)
      this.drafts[key] = session ? { text: '', project: draft.project, execution: draft.execution } : { text: '', project: draft.project }
    }
    this.error = ''
    this.persist()
    this.flush()
    return m.id
  }
  retryFile(m: Message, remove: boolean) {
    const transfer = this.transfers.get(m)
    if (remove) this.files!.remove(m.draft.photos![m.failedFile!])
    if (!transfer && remove) m.draft.photos!.splice(m.failedFile!, 1)
    delete m.failure
    delete m.failedFile
    if (transfer?.retry(remove)) {
      this.transfers.delete(m)
      m.attachments = transfer.ids
    } else if (transfer) this.watchUpload(m,transfer)
    if (!m.draft.photos?.length && !m.draft.text.trim()) this.edit(m)
    this.persist()
    this.flush()
  }
  private async progress(data: Extract<PhoneFrame, { type: 'phone.progress' }>) {
    for (const [m, transfer] of this.transfers) {
      if (transfer.ids[transfer.index] !== data.id || m.failure) continue
      const index=transfer.index
      try {
        const done = await transfer.advance(data)
        if (this.transfers.get(m) !== transfer || transfer.ids[index]!==data.id || m.failure) return
        if (done) {
          this.stopWatch(m)
          this.transfers.delete(m)
          m.attachments = transfer.ids
          this.flush()
        } else this.watchUpload(m,transfer)
        this.renderSoon()
      } catch (error) {
        if (this.transfers.get(m) !== transfer || transfer.ids[index]!==data.id || m.failure) return
        this.stopWatch(m)
        m.failedFile = transfer.index
        m.failure = (transfer.current.name ?? '照片') + ' · ' + (error instanceof Error && /[\u4e00-\u9fa5]/.test(error.message) ? error.message : '读取失败')
        this.persist()
        this.flush()
      }
      return
    }
  }
  receiptsFor(session: Session) {
    return this.local.unconfirmed?.filter(id => {
      const action = this.local.pending[id]
      return action && (action.endsWith('/' + session.attempt) ||
        action.startsWith('quick/[' + JSON.stringify(session.session) + ',') ||
        action.includes('"attemptId":' + JSON.stringify(session.attempt)))
    }) ?? []
  }
  private acknowledgements=new Map<string,ReturnType<typeof setTimeout>>()
  private automaticChecks=new Set<string>()
  private clearReceipt(id:string) {
    clearTimeout(this.acknowledgements.get(id))
    this.acknowledgements.delete(id)
    clearTimeout(this.waiting.get(id))
    this.waiting.delete(id)
    this.automaticChecks.delete(id)
  }
  private watchReceipt(id:string) {
    this.clearReceipt(id)
    this.acknowledgements.set(id,setTimeout(()=>{
      this.acknowledgements.delete(id)
      if (!this.online) return
      this.automaticChecks.add(id)
      this.checkReceipt(id)
    },8000))
  }
  private unconfirmed(id:string) {
    const pending=this.local.unconfirmed??=[]
    if (!pending.includes(id)) pending.push(id)
    this.persist()
    this.flush()
  }
  checking(id:string){return this.waiting.has(id)}
  checkReceipt(id:string){
    if(!this.online || this.waiting.has(id))return
    this.waiting.set(id,setTimeout(()=>{
      this.clearReceipt(id)
      if(id!==this.local.ephemeralOp && !this.local.pendingDeleteOps?.includes(id))this.unconfirmed(id)
    },12000))
    this.link?.send({type:'receipt.get',operationId:id})
    this.changed()
  }
  private flush() {
    if (!this.canDecide) return
    for (const message of heads(this.local.messages,this.local.unconfirmed)) {
      if (this.local.launches?.[message.key] || this.local.ephemeralOp && message.key===this.ephemeral?.key) continue
      if (message.attempt) {
        const row=this.summary.sessions.find(s=>s.session===message.key)
        if (!row) continue
        if (row.attempt!==message.attempt) {
          message.failure=rejection('stale-attempt')
          this.persist()
          continue
        }
      }
      if (this.protocol < 28 && this.summary.sessions.some(s => s.session === message.key && active(s))) continue
      if (message.attempt && message.draft.override && !this.summary.sessions.find(s => s.session === message.key)?.execution) {
        message.failure = '当前电脑不支持切换模型，请更新电脑端后重试。'
        this.persist()
        continue
      }
      if (message.draft.photos?.length && !message.attachments) {
        if (!this.transfers.has(message)) {
          const transfer = new Transfer(message.draft.photos, this.files!, frame => this.link?.send(frame),
            this.protocol >= PHONE_CHILD_ASSETS_VERSION, this.protocol >= 28)
          this.transfers.set(message, transfer)
          transfer.begin()
          this.watchUpload(message,transfer)
          this.renderSoon()
        }
        continue
      }
      message.sent = true
      this.persist()
      this.watchReceipt(message.id)
      if (!this.link?.send(command(message))) return
    }
    if (this.endBackground && !this.local.messages.some(m => !m.failure)) this.stopConnection()
  }
  private clearTransfers() {
    for (const m of this.uploadWatches.keys()) this.stopWatch(m)
    for (const transfer of this.transfers.values()) transfer.cancel(false)
    this.transfers.clear()
  }
  inputs(turnId: string) {
    const actual = this.timeline?.activity.get(turnId)
    return actual?.assets.some(a => a.input) ? actual : this.confirmed.get(turnId)?.activity
  }
  private confirm(session: string, turnId: string, m: Message) {
    const assets: PhoneActivity['assets'] = []
    for (const photo of m.draft.photos ?? []) {
      if (!photo.revision || !photo.name) { this.files?.remove(photo); continue }
      const asset = { id: photo.file, input: true, size: photo.size, name: photo.name, revision: photo.revision }
      try {
        this.files!.cache(hiddenSession(this.local,session)?'ephemeral:'+this.current!.deviceId:this.current!.deviceId, photo, asset)
        assets.push(asset)
      } catch { this.issue('附件已发送，手机缓存写入失败。') }
    }
    if (session === this.selected && this.protocol >= 28) {
      this.confirmed.set(turnId, { text: m.draft.text, activity: { type: 'phone.activity', turnId, assets, steps: [], subscriptionId: '' } })
    }
  }
  async queueAction(session: Session, row: Timeline['queue'][number], action: '取回修改' | '撤回' | '立即发送') {
    const sessionId = session.session
    const { messageId } = row
    if (action === '取回修改') {
      const local = this.local
      const temporary=this.activeEphemeral
      const photos: NonNullable<Draft['photos']> = []
      try {
        const { text, count } = await this.tool({kind:'queueDraft', session:sessionId, messageId})
        const activity = this.inputs(messageId)
        if (count !== (activity?.assets.length ?? 0)) return this.issue('附件尚未就绪，请稍后重试。')
        if (activity) for (const [i, asset] of activity.assets.entries()) {
          photos.push(await this.files!.recover(this, activity.subscriptionId, messageId, i, asset))
        }
        if (local !== this.local || !this.canDecide || this.activeEphemeral!==temporary) throw Error()
        const operationId = randomId()
        local.retrieved ??= {}
        local.retrieved[operationId] = {session:sessionId, draft:{text,photos}}
        this.action({ kind:'queueRemove', sessionId, messageId }, 'queue/' + action + '/' + session.attempt, operationId)
      } catch {
        for (const photo of photos) this.files!.remove(photo)
        this.issue('未能取回消息，请核对电脑队列。')
      }
      return
    }
    this.action({ kind: action === '立即发送' ? 'queueSendNow' : 'queueRemove', sessionId, messageId }, 'queue/' + action + '/' + session.attempt)
  }
  get timeline() { return this.selected ? this.histories.get(this.selected) : undefined }
  get canDecide() { return this.online && this.device?.access === 'control' }
  showQuestions(session: Session) {
    return this.device?.access !== 'readOnly' && !session.external && !session.continuation &&
      !(session.closed && session.parentSessionId) && session.state !== 'archived'
  }
  canReply(session: Session, key?: string) {
    const history = this.histories.get(session.session)
    const pending = history && replyContext(history).pending
    return this.canDecide && this.showQuestions(session) &&
      !!pending && (!key || key === JSON.stringify([session.session, pending.turnId, pending.group.id]))
  }
  replyState(key: string) {
    return { ...this.local.replies?.[key], pending: Object.values(this.local.pending).includes('quick/' + key) }
  }
  quickReply(session: Session, key: string, selected: number[], prompt: string) {
    const current = this.summary.sessions.find(s => s.session === session.session)
    const prior = this.replyState(key)
    if (!current || current.attempt !== session.attempt || !this.canReply(current, key) || prior.pending || prior.sent) return
    const operationId = randomId()
    // A live steer must bypass the draft queue. Track only the receipt, never a decision.
    this.lastSend = Date.now()
    this.local.pending[operationId] = 'quick/' + key
    const replies=this.local.replies??={}
    replies[key]={selected}
    if (!this.link?.send({ type: 'command', operationId, body: {
      kind: 'resume', sessionId: current.session, attemptId: current.attempt, prompt,
      ...(active(current) && { mode: sendMode(true, !!this.timeline?.steer) }),
    } })) {
      delete this.local.pending[operationId]
      replies[key]={ error: '未送达，请重新连接后重试' }
    } else this.watchReceipt(operationId)
    this.persist()
    this.changed()
  }
  busy(d: Decision) {
    const key=JSON.stringify(decisionKey(d))
    return Object.values(this.local.pending).some(action=>action.endsWith(key))
  }

  private reopening = false
  get coldPreview() { return this.reopening ? this.local.lastChat : undefined }
  savedChat(session:string) {
    const saved=this.local.lastChat
    return !hiddenSession(this.local,session) && saved?.session===session && Date.now()-saved.at<86400000 ? saved : undefined
  }
  private rememberChat() {
    if(this.ephemeralOpen)return
    const row=this.summary.sessions.find(r=>r.session===this.selected)
    if (!row || !this.current || hiddenSession(this.local,row.session)) return
    const id=row.session
    const external=this.recentExternal.get(id)
    const history=this.timeline
    const clip=(text?:string)=>{
      const value=text?.replace(/^附件 · .+$/gm,'[附件]').trim()
      return value && value.length>600 ? value.slice(0,600)+'…' : value
    }
    const lines=external ? historyTurns(external).slice(-4).map(t=>({user:clip(t.user),answer:clip(t.answer)})) :
      history ? sessionTurns(history,row,this.local.prompts).slice(-4).map(t=>({user:clip(t.user),answer:clip(t.result.join(''))})) : []
    const previous=this.savedChat(id)
    if (!lines.some(line=>line.user || line.answer) && previous) return
    this.local.lastChat={session:id,title:row.title,at:Date.now(),lines,position:{...(external?.position ?? history?.position)}}
    this.activityDirty=true
  }
  async load() {
    const ids: string[] = JSON.parse(await SecureStore.getItemAsync(computersKey) ?? '[]')
    for (const id of ids) {
      const data = await SecureStore.getItemAsync(key(id))
      if (data) this.computers.push(JSON.parse(data))
    }
    if (this.computers[0] && !this.current) this.select(this.computers[0],true)
    this.changed()
  }
  private async remember(computer: Computer, link: MobileLink) {
    await SecureStore.setItemAsync(key(computer.deviceId), JSON.stringify(computer), storage)
    if (link !== this.link) return
    const computers = [computer, ...this.computers.filter(c => c.host !== computer.host)]
    await SecureStore.setItemAsync(computersKey, JSON.stringify(computers.map(c => c.deviceId)), storage)
    if (link !== this.link) return
    this.current = computer
    this.computers = computers
    this.changed()
  }
  async forget(computer: Computer) {
    if (this.current?.deviceId === computer.deviceId) {
      this.disconnect()
      this.current = undefined
      this.clearView()
    }
    this.computers = this.computers.filter(c => c.deviceId !== computer.deviceId)
    this.files?.forget(computer.deviceId)
    await SecureStore.deleteItemAsync(key(computer.deviceId))
    await SecureStore.setItemAsync(computersKey, JSON.stringify(this.computers.map(c => c.deviceId)), storage)
    this.changed()
  }
  revoke() {
    if (!this.online || !this.link?.send({ type: 'phone.revoke' })) this.error = '撤销未送达，请在电脑上撤销。'
    this.changed()
  }
  private clearView() {
    if(this.ephemeral)this.destroyEphemeral()
    this.newChat=false
    this.reopening = false
    this.seenAlerts.clear()
    this.confirmed.clear()
    clearTimeout(this.saveTimer)
    this.saveTimer=undefined
    this.activityDirty = false
    this.downloads.cancel()
    this.selected = undefined
    this.branch = undefined
    this.linked=undefined
    this.jump = this.pendingOpen = undefined
    this.subscription = undefined
    this.updated = undefined
    this.hostVersion = undefined
    this.device = undefined
    this.newChat=false
    this.local = empty()
    for (const finish of this.historyRequests.values()) finish()
    this.histories.clear()
    this.recentExternal.clear()
    this.summary = { type: 'phone.summary', sessions: [], decisions: [], more: false }
  }
  disconnect() {
    this.stopConnection()
    this.restoring = false
    this.coordinator = undefined
    this.cause = undefined
    this.error = ''
    this.changed()
  }
  private stopConnection() {
    clearTimeout(this.backgroundTimer)
    this.holdUntil = 0
    clearTimeout(this.modelWarmup)
    this.cancelReads()
    this.flushActivity()
    this.exchange?.abort()
    this.exchange = undefined
    this.clearTransfers()
    this.endBackground?.()
    this.endBackground = undefined
    this.coordinator?.suspend()
    this.subscription=undefined
    this.error = ''
    if (this.pairing) {
      this.pairing = false
      this.coordinator = undefined
      this.current = this.check = undefined
      this.link?.close()
      this.link = undefined
    }
    this.online = this.connecting = false
    this.changed()
  }
  private cancelReads(){
    clearTimeout(this.renderTimer)
    this.renderTimer=undefined
    this.alerts=[]
    this.refreshRequest=undefined
    for(const timer of this.acknowledgements.values())clearTimeout(timer)
    this.acknowledgements.clear()
    this.automaticChecks.clear()
    for(const timer of this.waiting.values())clearTimeout(timer)
    this.waiting.clear()
    for (const finish of this.historyRequests.values()) finish()
    this.infoCache=undefined
    this.cancelItems()
    for (const finish of this.pendingTools.values()) finish('',false,true)
  }
  private offline(failures?: ReadonlyMap<Route, unknown>) {
    clearTimeout(this.modelWarmup)
    this.cancelReads()
    this.cause = !this.networkAvailable ? 'offline' : failures ? failureCause(failures) : this.link?.failure ?? 'interrupted'
    if (this.background || needsAction(this.cause)) this.coordinator?.suspend()
    if (this.background && this.holdUntil && this.link?.failure) this.logConnection('后台连接已失效')
    else if (!this.background || failures) this.logConnection(connectionHint(this.cause, false)[0])
    if (!failures && this.cause === 'interrupted') {
      this.restoring = true
      this.cause = undefined
    }
    clearTimeout(this.syncTimer)
    this.downloads.cancel()
    clearInterval(this.recheck)
    this.clearTransfers()
    this.subscription = undefined
    this.link = undefined
    this.online = this.connecting = false
    this.changed()
  }
  pause(native?: { beginUpload():Promise<void>, endUpload():void }) {
    if (this.background) return
    this.background = true
    this.rememberChat()
    this.flushActivity()
    if (!native || !this.online) return this.stopConnection()
    if (this.local.messages.some(m => !m.failure && m.draft.photos?.length)) {
      const end = this.endBackground = () => native.endUpload()
      const expired = () => { if (this.endBackground === end) this.stopConnection() }
      void native.beginUpload().then(expired, expired)
      return
    }
    // iOS may freeze JS before this timer runs. Check the deadline again on resume.
    this.holdUntil = Date.now() + Client.holdMs
    this.backgroundTimer = setTimeout(() => {
      if (this.background && this.holdUntil) this.stopConnection()
    }, Client.holdMs)
  }
  resume() {
    clearTimeout(this.backgroundTimer)
    if (this.holdUntil && Date.now() >= this.holdUntil) this.stopConnection()
    this.holdUntil = 0
    this.background = false
    if (this.endBackground) {
      this.endBackground()
      this.endBackground = undefined
    }
    if (!this.coordinator || this.pairing) return
    if (needsAction(this.cause) && this.cause !== 'permission') return
    if (!this.networkAvailable) return this.networkChanged(false, this.cellular)
    if (!this.online) {
      this.restoring = true
      this.cause = undefined
    }
    this.logConnection(this.online ? '回到前台，检查已有连接' : '回到前台，自动重连')
    void this.coordinator.foreground()
  }
  retryNow() {
    if (this.background || this.pairing || !this.current || this.online) return
    const coordinator = this.coordinator ?? this.coordinate(this.current)
    coordinator.suspend()
    if (!this.networkAvailable) {
      this.cause = 'offline'
      this.changed()
      return
    }
    this.cause = undefined
    this.restoring = true
    this.logConnection('手动重试')
    void coordinator.foreground()
  }
  networkMatches(available:boolean, cellular:boolean) {
    return this.networkAvailable===available && this.cellular===cellular
  }
  networkChanged(available = true, cellular = false) {
    const changed = this.networkAvailable !== available || this.cellular !== cellular
    this.networkAvailable = available
    this.cellular = cellular
    const coordinator = this.coordinator
    if (!coordinator || this.background || this.pairing || needsAction(this.cause)) return
    if (!available) {
      coordinator.suspend()
      this.logConnection('手机未联网')
      this.connecting = false
      this.cause = 'offline'
      this.changed()
      return
    }
    // Discard an unfinished dial on the old interface, including its retry timer.
    if (!coordinator.status.connected) {
      if (!changed && coordinator.status.connecting) return
      coordinator.suspend()
      this.restoring = true
      this.cause = undefined
      this.logConnection('网络可用，自动重连')
    }
    return coordinator.foreground()
  }
  private coordinate(computer: Computer) {
    const paths = new Map<Route, string>()
    if (computer.alternate) paths.set(directRoute(computer.alternate), computer.alternate)
    paths.set(directRoute(computer.address), computer.address)
    this.coordinator = new ConnectionCoordinator<MobileLink>(
      () => this.current?.relay ? [...paths.keys(), 'relay'] : [...paths.keys()],
      async (route, signal) => {
        const current = this.current!
        const transport: Transport = route === 'relay'
          ? { kind: 'relay', open: () => new WebSocket(current.relay!) }
          : { kind: 'direct', address: paths.get(route) }
        return this.open(current, transport, signal)
      },
      async (link, route, current) => {
        this.link = link
        this.logConnection('已验证 · ' + ({ lan: '局域网', mesh: 'Tailscale', relay: '中继' })[route])
        this.connecting = true
        this.syncTimer = setTimeout(() => {
          if (current() && !this.online) link.close('sync')
        }, 15_000)
        await link.use()
        if (current()) this.recheck = setInterval(() => {
          if (current() && this.online && !this.background) void this.coordinator?.networkChanged()
        }, route === 'lan' ? 20_000 : 30_000)
      }, failures => this.offline(failures), undefined, { meshTimeoutMs: 5000, maxRetryMs: 5000 })
    return this.coordinator
  }
  select(computer: Computer, cold=false) {
    if(this.ephemeral && computer.deviceId!==this.current?.deviceId)this.destroyEphemeral()
    this.disconnect()
    if (computer.deviceId !== this.current?.deviceId) {
      this.connectionLog.length = 0
      this.clearView()
      this.local = this.files?.load(computer.deviceId) ?? empty()
      this.files?.clearTemporary(computer.deviceId)
      const session=this.local.ephemeralIds?.[0]
      if(session || this.local.ephemeralOp)this.ephemeral={key:'ephemeral:'+randomId(),session,drafts:{}}
      const { drafts, catalog, messages } = this.local
      if (drafts.new) {
        this.local.project = drafts.new.project ?? catalog.projects[0]?.id
        drafts[launchKey(this.local.project)] = drafts.new
        delete drafts.new
      }
      for (const m of messages) if (m.key === 'new') m.key = launchKey(m.draft.project)
    }
    this.current = computer
    this.reopening = cold && !!this.local.lastChat && !!this.savedChat(this.local.lastChat.session)
    if (this.local.lastChat && !this.savedChat(this.local.lastChat.session)) {
      delete this.local.lastChat
      this.scheduleSave()
    }
    const coordinator = this.coordinate(computer)
    if (this.networkAvailable && !this.background) coordinator.connect()
    else {
      coordinator.suspend()
      if (!this.networkAvailable) this.cause = 'offline'
      this.changed()
    }
  }
  private lastScan?: { value: string; at: number }
  private exchange?: AbortController
  pair(link: string) {
    link = link.trim()
    if (this.lastScan?.value === link && (this.pairing || Date.now() - this.lastScan.at < 1500)) return
    this.lastScan = { value: link, at: Date.now() }
    this.disconnect()
    if (link.startsWith('clef://web#') || link.startsWith('https://')) {
      void this.exchangeLink(link)
      return
    }
    this.directPair(link)
  }
  private async exchangeLink(link: string) {
    const controller = this.exchange = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    this.connecting = true
    this.changed()
    try {
      const url = new URL(link.startsWith('clef://web#') ? decodeURIComponent(link.slice('clef://web#'.length)) : link)
      if (url.protocol !== 'https:' || !nearby(url.hostname) || url.pathname !== '/' || url.search || url.username ||
          url.password || !/^#[\w-]{43}$/.test(url.hash)) throw Error()
      const response = await fetch(url.origin + '/app', { method: 'POST', signal: controller.signal, redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Clef': 'app' }, body: JSON.stringify({ ref: url.hash.slice(1) }) })
      if (!response.ok) throw Error()
      const value = await response.json()
      if (this.exchange === controller && !controller.signal.aborted) this.directPair(value.link)
    } catch {
      if (this.exchange === controller) {
        this.connecting = false
        this.issue('无法兑换邀请。请检查局域网权限、证书和电脑端口，并重新生成二维码。')
      }
    } finally { clearTimeout(timer); if (this.exchange === controller) this.exchange = undefined }
  }
  private directPair(link: string) {
    try {
      const invite = invitation(link.trim())
      if ((this.misses.get(invite.inviteId) ?? 0) >= 3) throw Error()
      this.clearView()
      this.route = { kind: 'direct' }
      this.current = invite
      this.pairing = true
      const owner = this.coordinate(invite)
      void this.open(invite, this.route, undefined, invite).then(link => {
        if (this.pairing && this.link === link) void owner.activate(link, directRoute(invite.address))
      }).catch(reason => {
        if (this.coordinator !== owner || !this.pairing) return
        if (!this.check) this.misses.set(invite.inviteId, (this.misses.get(invite.inviteId) ?? 0) + 1)
        this.stopConnection()
        const cause = failureCause(new Map<Route, unknown>([['lan', reason]]))
        const [title, hint] = connectionHint(cause, true)
        this.issue(title + '。' + hint)
      })
    } catch {
      this.error = '邀请无效或已过期，请从电脑获取新邀请。'
      this.changed()
    }
  }

  private open(computer: Computer, route: Transport, signal?: AbortSignal, invite?: ReturnType<typeof invitation>) {
    if (!this.online) {
      this.connecting = true
      this.changed()
    }
    let queue: Timeline['queue'] = []
    let summary: PhoneSummary['sessions'] = [], welcomed = 0
    let staged: Computer | undefined
    let access: Extract<PhoneFrame, { type: 'phone.access' }> | undefined
    let lost: (() => void) | undefined
    let probe: ((ok: boolean) => void) | undefined
    const ready = Promise.withResolvers<MobileLink>()
    let initialTimer: ReturnType<typeof setTimeout> | undefined
    let hasCatalog = false, awaitingProbe = false
    let pending: ReturnType<typeof inbound.parse>[] | undefined = []
    const socket = connect(computer, route, {
      ready: () => {
        if (invite) initialTimer = setTimeout(() => socket.close('sync'), 15_000)
        socket.send({ type: 'hello', client: 'mobile', deviceName: this.deviceName, versions: { min: PHONE_MIN_VERSION, max: PROTOCOL_VERSION } })
      },
      closed: reason => {
        clearTimeout(initialTimer)
        link.failure = reason ?? 'interrupted'
        if (staged) void SecureStore.deleteItemAsync(key(staged.deviceId)).catch(() => {})
        probe?.(false)
        ready.reject(reason ?? 'unavailable')
        lost?.()
      },
      message: raw => {
        if (signal?.aborted) return
        const parsed = inbound.safeParse(raw)
        if (!parsed.success) return socket.close('data')
        const data = parsed.data
        if (!welcomed) {
          if (data.type === 'incompatible' || data.type === 'welcome' &&
            (data.version < PHONE_MIN_VERSION || data.version > PROTOCOL_VERSION)) return socket.close('version')
          if (data.type !== 'welcome') return socket.close('handshake')
          if (data.host !== computer.host) return socket.close('verification')
          welcomed = data.version
          return
        }
        if (!access) {
          if (data.type !== 'phone.access') return socket.close('handshake')
          const { device, credential } = data
          if (device.host !== computer.host || device.deviceId !== computer.deviceId || device.status !== 'active'
            || credential.deviceId !== device.deviceId || credential.generation !== device.generation) return socket.close('verification')
          access = data
          if (!invite) ready.resolve(link)
          return
        }
        // A new pairing is only usable after the full initial snapshot parses.
        // The existing probe round trip also works with older Mac releases.
        if (invite && initialTimer !== undefined) {
          if (data.type === 'phone.catalog') hasCatalog = true
          if (data.type === 'phone.summary' && !data.more && !awaitingProbe) {
            if (!hasCatalog) return socket.close('data')
            awaitingProbe = true
            if (!socket.send({ type: 'phone.probe' })) return socket.close('interrupted')
          } else if (data.type === 'phone.probe' && awaitingProbe) {
            clearTimeout(initialTimer)
            initialTimer = undefined
            ready.resolve(link)
            return
          }
        }
        if (pending) pending.push(data)
        else receive(data)
      },
    }, invite && {
      expiresAt: invite.expiresAt,
      check: (code, confirm) => {
        this.misses.delete(invite.inviteId)
        this.check = { code, waiting: false, confirm: () => {
          if (!this.check || this.link !== link) return
          this.check.waiting = true
          this.changed()
          confirm()
        } }
        this.changed()
      },
      save: async next => {
        await SecureStore.setItemAsync(key(next.deviceId), JSON.stringify(next), storage)
        if (this.link !== link || link.failure) return SecureStore.deleteItemAsync(key(next.deviceId))
        staged = next
      },
    })
    const link: MobileLink = Object.assign(socket, {
      onClose(callback: () => void) {
        lost = callback
        // The peer can close between authentication and winning the route race.
        if (link.failure) queueMicrotask(callback)
        return () => { lost = undefined }
      },
      probe: () => new Promise<boolean>(resolve => {
        // A single lost or delayed reply should not interrupt an active chat.
        let retries = 1
        let timer: ReturnType<typeof setTimeout>
        probe = ok => { clearTimeout(timer); probe = undefined; resolve(ok) }
        function ping() {
          timer = setTimeout(() => retries-- > 0 ? ping() : probe?.(false), 2500)
          if (!socket.send({ type: 'phone.probe' })) probe?.(false)
        }
        ping()
      }),
      use: async () => {
        if (staged) {
          this.current = staged
          staged = undefined
          this.check = undefined
          this.pairing = false
        }
        this.route = route
        this.protocol = welcomed
        this.hostVersion = access!.hostVersion
        this.device = access!.device
        const current = this.current!
        const saved = current.relay ? current : { ...current, credential: access!.credential }
        this.saving = this.saving.then(() => this.remember(saved, link))
          .catch(() => { this.disconnect(); this.issue('手机钥匙串无法保存凭据，请检查设备设置并重新配对。') })
        await this.saving
        if (this.link !== link) return
        const frames = pending!
        pending = undefined
        for (const frame of frames) receive(frame)
      },
    })
    if (invite) this.link = link
    signal?.addEventListener('abort', () => socket.close(), { once: true })
    const receive = (data: ReturnType<typeof inbound.parse>) => {
      if (link !== this.link) return
      if (data.type === 'phone.probe') return probe?.(true)
      if (data.type === 'phone.remote') {
        this.saving=this.saving.then(async()=>{
          if (this.link !== link || this.current?.deviceId !== access?.device.deviceId || !this.current) return
          const enabled = data.enabled && data.port > 0 && data.port <= 65535 && access?.device.access === 'control'
          await this.remember({
            ...this.current, remoteSyncedAt: Date.now(), remoteEnabled: enabled,
            remotePort: enabled ? data.port : undefined,
            remoteCandidates: enabled ? data.candidates : undefined,
          }, link)
        }).catch(()=>this.issue('手机钥匙串无法保存远控地址。'))
        return
      }
      if (data.type === 'relay.grant') {
        if (data.credential.deviceId !== computer.deviceId || !data.address.startsWith('wss://')) return link.close()
        this.saving = this.saving.then(async () => {
          if (this.link !== link) return
          await this.remember({ ...this.current!, relay: data.address, credential: data.credential }, link)
          if (this.link === link) link.send({ type: 'phone.relaySaved', ticket: data.credential.ticket })
        }).catch(() => this.issue('手机钥匙串无法保存中继凭据。'))
      } else if (data.type === 'phone.result') {
        this.pendingTools.get(data.request)?.(data.data,data.more)
        return
      } else if (data.type === 'phone.preferences') {
        this.acceptList(data)
      } else if (data.type === 'phone.externalChanged') {
        if(this.externalSync)for(const update of this.externalUpdates)update(data.session)
        return
      } else if (data.type === 'phone.external') {
        this.historyRequests.get(data.request)?.(data)
      } else if (data.type === 'phone.catalog') {
        if (this.local.project && !data.projects.some(p=>p.id===this.local.project)) this.local.project=undefined
        this.local.catalog = { projects: data.projects, profiles: data.profiles, routes: data.routes, modelServices:data.modelServices }
        if (this.online && data.routes?.length && data.routes.every(r => r.failed === undefined)) {
          this.warmModels()
        }
        this.scheduleSave()
      } else if (data.type === 'phone.branch' && (data.subscriptionId === this.subscription ||
          !this.subscription && data.subscriptionId === this.selected)) {
        this.branch = data.branch
      } else if (data.type === 'phone.queue' && data.subscriptionId === this.subscription && this.timeline) {
        queue.push(...data.messages)
        if (data.more) return
        const queued = new Set(queue.map(m=>m.messageId))
        for (const item of this.timeline.queue) if (!queued.has(item.messageId)) this.confirmed.delete(item.messageId)
        this.timeline.queue = queue
        this.timeline.steer = data.steer
        queue = []
      } else if (data.type === 'phone.child' && data.subscriptionId === this.subscription) {
        this.timeline?.child(data)
      } else if (data.type === 'phone.activity' && data.subscriptionId === this.subscription) {
        if (data.childId) this.timeline?.childActivity(data)
        else {
          if (data.assets.some(a=>a.input) && this.timeline?.rows.has(data.turnId)) this.confirmed.delete(data.turnId)
          this.timeline?.updateActivity(data)
          if (this.selected && !this.ephemeralOpen && rememberActivity(this.local, this.selected, data.endedAt ?? data.startedAt)) {
            this.listRevision++
            this.activityDirty = true
          }
        }
      } else if (data.type === 'phone.chunk' && this.subscribed(data.subscriptionId)) {
        this.downloads.receive(data)
        return
      } else if (data.type === 'phone.progress') {
        void this.progress(data)
        return
      } else if (data.type === 'phone.review') {
        if (data.state==='conflict' || data.state==='rejected') this.error = reviewState(data.state)
        else if (this.error===reviewState('conflict') || this.error===reviewState('rejected')) this.error = ''
      } else if (data.type === 'phone.summary') {
        // v21–29 assigned succeeded to every external master, including busy ones.
        if(!this.turnHistory)for(const row of data.sessions)if(row.external && row.state==='succeeded')delete row.state
        summary.push(...data.sessions)
        if (data.more) return
        for(const row of summary)if(row.parentSessionId && this.local.ephemeralIds?.includes(row.parentSessionId) && !hiddenSession(this.local,row.session))
          this.local.ephemeralIds.push(row.session)
        this.reconcile(summary)
        this.summary = { ...data, sessions: summary }
        this.onSummary?.(this.visibleSummary)
        this.reminders()
        this.scheduleSave()
        summary = []
        if (!this.online) this.error=''
        const saved=this.coldPreview
        this.reopening=false
        if (this.linked) {
          const {session,turn}=this.linked
          this.linked=undefined
          if (this.visibleSummary.sessions.some(r=>r.session===session)) this.view(session,turn,true)
          else this.issue('当前电脑找不到该会话，请检查链接或切换电脑。')
        } else if (saved && !this.pendingOpen && this.summary.sessions.some(r=>r.session===saved.session)) {
          this.view(saved.session)
        }
        if(this.pendingOpen && this.summary.sessions.some(r=>r.session===this.pendingOpen)) this.view(this.pendingOpen)
        if (!this.online) {
          clearTimeout(this.syncTimer)
          this.cause = undefined
          this.restoring = false
          this.logConnection('会话已同步')
          this.online = true
          this.listRequest = undefined
          this.syncList(true)
          this.modelRequests.clear()
          this.warmModels()
          this.connecting = false
          void this.deleteTemporary()
          const pending=[...this.local.pendingDeleteOps ?? [],...Object.keys(this.local.pending),...this.local.messages.filter(m=>m.sent).map(m=>m.id)]
          if(this.local.ephemeralOp)this.checkReceipt(this.local.ephemeralOp)
          for(const id of pending)this.checkReceipt(id)
          if(this.selected && this.summary.sessions.some(row=>row.session===this.selected))this.view(this.selected,this.jump)
        }
        this.flush()
      } else if (data.type === 'phone.view' && data.page.requestId === this.subscription) {
        if (this.declareProcess) {
          this.declareProcess = false
          this.link?.send({type:'phone.read', subscriptionId:data.page.requestId!, ref:'process/'})
        }
        this.timeline?.apply(data)
        for (const [id, item] of this.confirmed) {
          if (!item.activity.assets.length && this.timeline?.rows.has(id)) this.confirmed.delete(id)
        }
        for (const ref of Object.keys(data.results)) {
          if (!ref.startsWith('steers/')) continue
          if (this.reading?.ref === ref) this.reading.stale = true
          this.missing.delete(ref)
        }
        for (const ref of data.deferred ?? []) {
          if (this.reading?.ref === ref) this.reading.stale = true
          this.missing.add(ref)
        }
        for (const event of [...(data.page.events ?? [])].reverse()) {
          const ref = event.ref ?? event.id
          if ((event.ref || event.kind === 'state') && this.timeline?.rows.get(ref)?.text === undefined) this.missing.add(ref)
        }
        if (data.page.more && data.page.events?.length) this.read()
        this.fetchMissing()
      } else if (data.type === 'phone.item' && data.subscriptionId === this.subscription) {
        if (data.ref.startsWith('process/')) {
          for (const ref of this.timeline?.processItem(data) ?? []) {
            if (this.reading?.ref!==ref) this.missing.add(ref)
          }
          this.fetchMissing()
          if (!data.more) this.renderSoon()
          return
        }
        const read = this.reading
        if (!read || read.ref !== data.ref || !this.timeline) return
        if (data.failed || (data.offset ?? 0) !== read.text.length) {
          this.timeline.failedItems.add(read.ref)
          this.timeline.revision++
        } else if (!read.stale) {
          read.text += data.text
          if (data.more) {
            this.link?.send({ type: 'phone.read', subscriptionId: data.subscriptionId, ref: read.ref, offset: read.text.length })
            return
          }
          if (this.timeline.rows.get(read.ref)?.text === undefined) this.timeline.item(read.ref, read.text)
        }
        const request=this.requested.get(read.ref)
        this.requested.delete(read.ref)
        if (read.stale || this.timeline.failedItems.has(read.ref)) request?.reject()
        else request?.resolve()
        this.reading = undefined
        this.fetchMissing()
      } else if (data.type === 'phone.blocks' && data.subscriptionId === this.subscription) {
        for (const block of data.blocks) this.timeline?.append(block)
        return
      } else if (data.type === 'block' && data.subscriptionId === this.subscription) {
        this.timeline?.append(data.block)
        return
      } else if (data.type === 'receipt' || data.type === 'receipt.error') {
        const { operationId } = data
        const checked = this.waiting.has(operationId)
        const automatic=this.automaticChecks.has(operationId)
        this.clearReceipt(operationId)
        if(operationId===this.local.ephemeralOp){
          if(data.type==='receipt.error')return
          delete this.local.ephemeralOp
          const id=data.result.status==='accepted' && data.result.sessionId
          if(id){
            this.bindEphemeral(id)
            ;(this.local.launches??={})[this.ephemeral!.key]=id
            this.bindLaunches(this.summary.sessions)
            if(this.ephemeralOpen)this.view(id)
            if(!this.summary.sessions.some(row=>row.session===id))this.refreshList()
          }
          this.persist()
          this.flush()
          return
        }
        if(this.local.pendingDeleteOps?.includes(operationId)){
          if(data.type==='receipt.error')return
          this.local.pendingDeleteOps=this.local.pendingDeleteOps.filter(id=>id!==operationId)
          const id=data.result.status==='accepted' && data.result.sessionId
          if(id)(this.local.pendingDeletes??=[]).push(id)
          this.persist()
          if(id)void this.deleteTemporary()
          return
        }
        if (automatic && data.type==='receipt.error' && data.code==='unknown') {
          // A slow writer can still acknowledge the original command.
          this.unconfirmed(operationId)
          return
        }
        const timedOut=this.local.unconfirmed?.includes(operationId)
        if(timedOut)this.local.unconfirmed=this.local.unconfirmed!.filter(id=>id!==operationId)
        const action = this.local.pending[operationId]
        if (action) {
          delete this.local.pending[operationId]
          if (action.startsWith('quick/')) {
            const key = action.slice(6)
            const replies=this.local.replies??={}
            replies[key]=data.type === 'receipt' && data.result.status === 'accepted'
              ? { ...this.local.replies?.[key], sent: true }
              : { error: data.type === 'receipt' && data.result.status === 'rejected'
                ? '未送达 · ' + rejection(data.result.reason) : '请在电脑上核对发送结果' }
          } else if (action.startsWith('queue/')) {
            const accepted = data.type === 'receipt' && data.result.status === 'accepted'
            const recovered = this.local.retrieved?.[operationId]
            if (recovered) {
              delete this.local.retrieved![operationId]
              const {session, draft} = recovered
              if (accepted) {
                const drafts=hiddenSession(this.local,session) ? this.ephemeral!.drafts : this.local.drafts
                const current = drafts[session]
                drafts[session] = { ...current, text:[draft.text,current?.text].filter(Boolean).join('\n'),
                  photos:[...draft.photos ?? [], ...current?.photos ?? []] }
              } else for (const photo of draft.photos ?? []) this.files?.remove(photo)
            }
            this.error = accepted ? '' : '队列已变化，请核对电脑上的消息。'
          } else this.error = data.type === 'receipt.error' ? '未送达，请核对电脑上的结果。'
            : data.result.status === 'alreadyDecided' ? choice(data.result.result, computer.deviceId)
            : data.result.status === 'rejected' ? '未送达 · ' + rejection(data.result.reason)
            : ''
        } else {
          const result = settle(this.local, data)
          if(timedOut && data.type==='receipt.error' && data.code==='unknown'){
            const message=this.local.messages.find(m=>m.id===operationId)
            if(message)message.failure='电脑未查到这条消息，请核对后重新发送。'
          }
          if (result?.error) {
            this.error = result.error
            for (const id of result.message.attachments ?? []) link.send({ type: 'phone.upload', id, part: { kind: 'cancel' } })
            delete result.message.attachments
          } else if (result?.sessionId) {
            const session = this.summary.sessions.find(row => row.session === result.sessionId)
            if (session && !checked && !active(session)) session.state = 'starting'
            if (!result.message.attempt) {
              if(result.message.draft.upstream)this.files?.linkSession(result.sessionId,result.message.draft.upstream)
              const key=result.message.key
              const temporary=this.ephemeral?.key===key
              if(temporary)this.bindEphemeral(result.sessionId)
              this.launchDestinations.set(result.message,result.sessionId)
              const launches=this.local.launches??={}
              launches[key]=result.sessionId
              this.bindLaunches(this.summary.sessions)
              if (temporary ? this.ephemeralOpen : !this.ephemeralOpen && !this.selected && (this.launchKey ? key===this.launchKey : !this.local.project || key===launchKey(this.local.project))) this.view(result.sessionId)
              if (!session) this.refreshList()
            }
            if (data.type === 'receipt' && data.result.status === 'accepted' && data.result.turnId)
              this.confirm(result.sessionId, data.result.turnId, result.message)
          }
        }
        this.persist()
        this.flush()
      } else if (data.type === 'phone.revoked' && data.deviceId === computer.deviceId) {
        void this.forget(computer)
        this.issue('电脑已撤销此手机的授权。如需继续使用，请重新配对。')
        return
      }
      this.updated = Date.now()
      if (['phone.blocks','block','phone.activity','phone.child','phone.progress','phone.view','phone.catalog'].includes(data.type)) this.renderSoon()
      else this.changed()
    }
    return ready.promise
  }
  private declareProcess = false
  private missing = new Set<string>()
  private requested = new Map<string,{resolve:()=>void,reject:()=>void,promise:Promise<void>}>()
  requestItem(ref:string) {
    const old=this.requested.get(ref)
    if(old)return old.promise
    if(!this.subscription || !this.online)return Promise.reject(Error('等待重新连接'))
    let resolve!:()=>void, reject!:()=>void
    const promise=new Promise<void>((ok,no)=>{resolve=ok;reject=()=>no(Error('读取失败'))})
    this.requested.set(ref,{promise,resolve,reject})
    this.read(ref)
    return promise
  }
  private cancelItems(){
    for(const item of this.requested.values())item.reject()
    this.requested.clear()
  }
  private reading?: { ref: string, text: string, stale?: boolean }
  private fetchMissing() {
    if (this.reading || !this.subscription || !this.online) return
    for (const ref of this.missing) {
      this.missing.delete(ref)
      const row = this.timeline?.rows.get(ref)
      if (!/^(steers|steps|segment|body|picture|original)\//.test(ref) && (!row || row.text !== undefined)) continue
      this.reading = { ref, text: '' }
      this.link?.send({ type: 'phone.read', subscriptionId: this.subscription, ref })
      break
    }
  }
  read(ref?: string) {
    if (!this.subscription) return
    if (!ref) return void this.link?.send({ type: 'phone.more', subscriptionId: this.subscription })
    this.timeline?.failedItems.delete(ref)
    if (this.timeline) this.timeline.revision++
    if (ref.startsWith('original/')) this.missing = new Set([ref, ...this.missing])
    else this.missing.add(ref)
    this.fetchMissing()
    this.changed()
  }
  view(sessionId?: string, jump?:string, reload=false) {
    if (!reload && sessionId && sessionId===this.selected && this.subscription && !this.pendingOpen && this.jump===jump && !jump) return
    this.linked=undefined
    this.pendingOpen=undefined
    this.jump=jump
    this.flushActivity()
    this.downloads.cancel()
    if (this.subscription && this.online) this.link?.send({ type: 'command', operationId: randomId(),
      body: { kind: 'unsubscribe', subscriptionId: this.subscription } })
    this.confirmed.clear()
    this.reopening=false
    if(sessionId)this.newChat=false
    this.selected = sessionId
    if (this.local.lastChat && sessionId!==this.local.lastChat.session) {
      delete this.local.lastChat
      this.scheduleSave()
    }
    this.branch = undefined
    this.alerts=this.alerts.filter(a=>a.session!==sessionId)
    this.cancelItems()
    this.reading = undefined
    this.missing.clear()
    this.subscription = undefined
    if (sessionId && this.current && !this.summary.sessions.find(row => row.session === sessionId)?.external) {
      const cached=this.histories.get(sessionId)
      this.histories.delete(sessionId)
      this.histories.set(sessionId,cached ?? new Timeline(this.current.host, sessionId))
      if (this.histories.size > 12) this.histories.delete(this.histories.keys().next().value!)
      if(!cached && !jump) Object.assign(this.timeline!.position,this.savedChat(sessionId)?.position)
      this.timeline!.steer = false
      this.timeline!.queue = []
      if (this.online) {
        this.subscription = randomId()
        this.declareProcess = this.protocol >= 31
        this.timeline!.startSubscription(this.declareProcess)
        this.link?.send({ type: 'command', operationId: randomId(), body: {
          kind: 'subscribe', subscriptionId: this.subscription, cursor: this.timeline!.resumeCursor(),
        } })
        const turns=this.timeline!.refreshAssets()
        for (let i=0;i<turns.length;i+=64) this.link?.send({type:'phone.refreshAssets',
          subscriptionId:this.subscription,turnIds:turns.slice(i,i+64)})
      }
    }
    this.changed()
  }
  decide(request: Decision, answer: DecisionResult['choice']) {
    if (this.busy(request)) return
    if ('preview' in answer && !this.summary.decisions.some(row => JSON.stringify(decisionKey(row.decision)) === JSON.stringify(decisionKey(request)))) {
      return this.issue('预览已失效，请查看最新变更。')
    }
    const decision = decisionKey(request)
    const body: Command['body'] = 'preview' in answer ? { ...answer, decision } : { kind: 'answer', decision, answer }
    this.action(body, answer.kind+'/'+JSON.stringify(decision))
  }
  stopping(session:Session){return Object.values(this.local.pending).includes('stop/'+session.attempt)}
  stop(session: Session) {
    this.action({ kind: 'stop', target: { attemptId: session.attempt } }, 'stop/'+session.attempt)
  }
  continueSession(session:Session){
    this.action({kind:'resume',sessionId:session.session,attemptId:session.attempt},'resume/'+session.attempt)
  }
  private action(body: Command['body'], label: string, operationId = randomId()) {
    if (!this.canDecide) return this.issue('未送达，请重新连接后操作。')
    this.local.pending[operationId] = label
    this.persist()
    this.watchReceipt(operationId)
    this.issue(this.link?.send({ type: 'command', operationId, body }) ? '' : '未送达，请核对电脑上的结果。')
  }
}

export function reviewState(state: string) {
  switch (state) {
    case 'merged': return '电脑已合并变更'
    case 'discarded': return '电脑已放弃变更'
    case 'conflict': return '合并有冲突，请在电脑上处理'
    case 'rejected': return '预览已失效，请查看最新变更'
    default: return '等待电脑复核'
  }
}
