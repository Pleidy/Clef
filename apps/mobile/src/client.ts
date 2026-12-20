import { ConnectionCoordinator, type Route } from '@clef/client-runtime'
import * as SecureStore from 'expo-secure-store'
import { nearby, PROTOCOL_VERSION, WireFrame, type Decision, type DecisionResult, type Command } from '@clef/contracts'
import { PHONE_INSIGHTS_VERSION, PHONE_TOOLS_VERSION, type PhoneAction, PHONE_LIST_VERSION, type ListPatch, type PhoneExternal, PHONE_CHILD_ASSETS_VERSION, PHONE_MIN_VERSION, RelayGrant, PhoneFrame, type PairedDevice, type PhoneSummary } from '@clef/contracts'
import { randomId } from './crypto'
import { connect, invitation, type Computer, type Transport } from './transport'
import { Transfer } from './photos'
import { active, command, empty, heads, launchKey, settle, type Draft, type Message, type Session } from './tasks'
import type { storage as deviceStorage } from './storage'
import { connectionHint, failureCause, needsAction, type Cause } from './connection'
import { Downloads } from './downloads'
import { Timeline } from './timeline'
import { defaultView, rememberActivity } from './session-list'

const storage = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const computersKey = 'clef.next.hosts'
const key = (id: string) => 'clef.next.phone.' + id
const inbound = PhoneFrame.or(RelayGrant).or(WireFrame)
export function decisionKey({ requestId, attemptId, revision }: Decision) {
  return { requestId, attemptId, revision }
}
export function choice(result: DecisionResult, deviceId?: string) {
  const name = result.actorId === deviceId ? '你' : ['desktop', 'cli'].includes(result.actorId) ? '电脑' : result.actorId
  const action = { approve: '批准', reject: '拒绝', reply: '回答', form: '回答', merge: '合并', discard: '放弃' }
  return name + ' 已于 ' + new Date(result.decidedAt).toLocaleTimeString() + ' 选择' + action[result.choice.kind]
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
  summary: PhoneSummary = { type: 'phone.summary', sessions: [], decisions: [], more: false }
  selected?: string
  jump?: string
  private pendingOpen?: string
  openWhenReady(id:string) {
    if(this.summary.sessions.some(r=>r.session===id)) this.view(id)
    else this.pendingOpen=id
  }
  reloadSession(id:string){
    this.infoCache=undefined
    this.histories.delete(id)
    if(this.selected===id)this.view(id,undefined,true)
  }
  readonly recentExternal=new Map<string,PhoneExternal>()
  private histories = new Map<string, Timeline>()
  private activityDirty = false
  private subscription?: string
  private link?: MobileLink
  local = empty()
  route: Transport = { kind: 'direct' }
  transfer?: Transfer
  uploading?: Message
  private protocol = 0
  private resumeUpload?: () => void
  private progress?: (data: Extract<PhoneFrame, { type: 'phone.progress' }>) => Promise<void>
  private waiting = new Set<string>()
  private files?: typeof deviceStorage
  private misses = new Map<string, number>()
  private coordinator?: ConnectionCoordinator<MobileLink>
  private recheck?: ReturnType<typeof setInterval>
  private syncTimer?: ReturnType<typeof setTimeout>
  private networkAvailable = true
  private cellular = false
  private background = false
  cause?: Cause
  get reconnecting() { return !!this.coordinator && !this.online && !needsAction(this.cause) && this.networkAvailable }
  get connectionInfo() {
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
  subscribed(id: string) { return this.online && this.subscription === id }
  requestChildAssets(info: Extract<PhoneFrame, { type: 'phone.child' }>) {
    if (this.protocol < PHONE_CHILD_ASSETS_VERSION || !this.subscribed(info.subscriptionId)) return
    const { subscriptionId, turnId, childId } = info
    this.link?.send({ type: 'phone.childAssets', subscriptionId, turnId, childId })
  }
  listRevision=0
  private listRequest?: string
  note(key: string) {
    if (this.local.noted?.includes(key)) return
    this.local.noted = [...(this.local.noted ?? []), key].slice(-512)
    if (this.device?.access === 'control') this.organize({ noted: [key] })
    else {
      this.local.localNoted = [...(this.local.localNoted ?? []), key].slice(-512)
      this.listRevision++
      this.persist()
    }
    this.changed()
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
  private reconcile(rows:Session[]) {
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
    local.messages = local.messages.filter(m=>!m.attempt || ids.has(m.key))
    for (const row of rows) {
      if (row.currentTurn && local.prompts[row.currentTurn]) (local.promptOwners ??= {})[row.currentTurn] = row.session
    }
    if (local.listView) trim(local.listView)
    for (const item of local.listQueue ?? []) trim(item.patch)
    local.listQueue = local.listQueue?.filter(({patch})=>Object.keys(patch.chats??{}).length || patch.order?.length ||
      patch.mode || patch.sort || patch.folders || patch.noted?.length)
    for (const key of Object.keys(local.drafts)) {
      if (key==='new'||key.startsWith('new:')) continue
      if (!ids.has(key.replace(/^external\//,''))) delete local.drafts[key]
    }
    for (const [turn,owner] of Object.entries(local.promptOwners??{})) if (!ids.has(owner)) {
      delete local.promptOwners![turn]
      delete local.prompts[turn]
    }
    for (const row of this.summary.sessions) if (row.currentTurn && !ids.has(row.session)) delete local.prompts[row.currentTurn]
    for (const turn of Object.keys(local.prompts)) if (!local.promptOwners?.[turn] && !rows.some(r=>r.currentTurn===turn)) delete local.prompts[turn]
    for (const cache of [this.recentExternal,this.histories]) for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id)
    if (this.selected && !ids.has(this.selected)) this.view(undefined)
    this.infoCache = undefined
  }
  private acceptList(data: Extract<PhoneFrame, { type: 'phone.preferences' }>) {
    this.listRevision++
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
  get supportsInsights() { return this.protocol >= PHONE_INSIGHTS_VERSION }
  get enhanced() { return this.protocol >= PHONE_TOOLS_VERSION }
  private pendingTools = new Map<string,(data:string,more:boolean,disconnected?:boolean)=>void>()
  private infoCache?: {key:string,until:number,promise:Promise<any>}
  sessionInfo(row:Session) {
    const key=JSON.stringify([row.session,row.attempt,row.currentTurn,row.state,row.updatedAt,this.timeline?.revision])
    if(this.infoCache?.key===key && Date.now()<this.infoCache.until)return this.infoCache.promise
    const promise=this.tool({kind:'info',session:row.session})
    this.infoCache={key,until:Date.now()+(active(row)?1500:15000),promise}
    promise.catch(()=>{if(this.infoCache?.promise===promise)this.infoCache=undefined})
    return promise
  }
  tool(action: PhoneAction): Promise<any> {
    return new Promise((resolve,reject)=>{
      if (!this.online || !this.enhanced) return reject(Error('请连接 Wire v19 电脑端'))
      const request = randomId()
      const link = this.link
      let text = ''
      const timer = setTimeout(()=>{ this.pendingTools.delete(request); reject(Error('未收到结果，请核对后再操作')) },60000)
      this.pendingTools.set(request,(data,more,disconnected)=>{
        text += data
        if (!disconnected && more && text.length<6100000) return
        this.pendingTools.delete(request)
        clearTimeout(timer)
        try {
          if (disconnected) throw Error('连接已中断，请重新连接后核对结果。')
          if (link !== this.link || more) throw Error('连接已更改或结果过大')
          const value = JSON.parse(text)
          if (value.error) throw Error(value.error)
          if (action.kind==='delete') {
            const ids = new Set<string>(value.deleted ?? [action.session])
            this.reconcile(this.summary.sessions.filter(r=>!ids.has(r.session)))
            this.summary = {...this.summary,sessions:this.summary.sessions.filter(r=>!ids.has(r.session)),
              decisions:this.summary.decisions.filter(d=>!ids.has(d.sessionId))}
            this.persist()
          }
          if (action.kind==='rename' && !action.external) {
            const chat = this.local.chats?.[action.session]
            if (chat) delete chat.name
            this.persist()
          }
          resolve(value)
        } catch(e){ reject(e) }
      })
      if (!link?.send({type:'phone.action',request,action})) {
        this.pendingTools.delete(request); clearTimeout(timer); reject(Error('当前连接不可用'))
      }
    })
  }
  private historyRequests = new Map<string, (value?: PhoneExternal) => void>()
  history(session: string, offset = 0, submit?: { ticket: string; prompt: string }, revision?: string) {
    return new Promise<PhoneExternal | undefined>(resolve => {
      if (!this.online || this.protocol < PHONE_LIST_VERSION || (submit && !this.canDecide)) return resolve(undefined)
      const request = randomId()
      const timer = setTimeout(() => { this.historyRequests.delete(request); resolve(undefined) }, 25000)
      this.historyRequests.set(request, value => {
        clearTimeout(timer)
        this.historyRequests.delete(request)
        resolve(value?.session === session ? value : undefined)
      })
      if (!this.link?.send({ type: 'phone.history', session, request, offset, submit, ...(this.enhanced && {recent:true,revision}) })) this.historyRequests.get(request)?.()
    })
  }
  private modelWarmup?: ReturnType<typeof setTimeout>
  private warmModels() {
    clearTimeout(this.modelWarmup)
    const routes = this.local.catalog.routes ?? []
    const selected = this.summary.sessions.find(s=>s.session===this.selected)
    const id = selected?.execution?.routeId ?? this.local.drafts[this.selected ?? launchKey(this.local.project)]?.execution?.routeId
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
  download(subscription: string, id: string, size: number, offset: number, consume: (data: string, length: number) => void) {
    return this.downloads.read(subscription, id, size, offset,
      frame => this.subscribed(subscription) && !!this.link?.send(frame), consume)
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
    if (this.current) this.files?.save(this.current.deviceId,this.local)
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
        if(this.files.stage) await this.files.stage(id,local,current)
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
  draft(key: string, draft: Draft) {
    this.local.drafts[key] = draft
    this.scheduleSave()
    for(const listener of this.draftListeners)listener()
  }
  project(id: string) {
    this.local.project = id
    this.persist()
  }
  restore(m: Message) {
    const current = this.local.drafts[m.key]
    this.local.drafts[m.key] = m.draft
    if (current?.text || current?.photos?.length) {
      m.draft = current
      m.failure = '已暂存的草稿'
    } else this.local.messages = this.local.messages.filter(row => row !== m)
    this.persist()
  }
  edit(m: Message, text?: string) {
    if (m.sent) return
    if (text) m.draft.text = text
    else this.local.messages = this.local.messages.filter(row => row !== m)
    this.persist()
  }
  cancelUpload() {
    const transfer = this.transfer
    this.transfer = this.progress = undefined
    this.resumeUpload = undefined
    transfer?.cancel(this.online)
    const reserved = this.uploading
    this.uploading = undefined
    if (reserved) {
      const next = this.local.drafts[reserved.key]
      if (!next?.text && !next?.photos?.length) this.restore(reserved)
      else this.persist()
    }
    this.changed()
  }
  issue(text: string) { this.error = text; this.changed() }
  send(draft: Draft, session?: Session, retry?: Message) {
    const key = session?.session ?? launchKey(draft.project)
    const photos = draft.photos
    if (this.device?.access === 'readOnly' || this.transfer) return
    const m: Message = { draft, key, sent: false, id: randomId(), attempt: session?.attempt }
    const enqueue = () => {
      if (this.uploading===m) {
        this.uploading=undefined
        delete m.failure
        this.persist()
        this.flush()
        return
      }
      if (retry) this.local.messages = this.local.messages.filter(row => row !== retry)
      this.local.messages.push(m)
      if (!retry) this.local.drafts[key] = { text: '', project: draft.project, execution: draft.execution }
      this.error = ''
      this.persist()
      this.flush()
    }
    if (!photos?.length) return enqueue()
    if (!this.canDecide || session && active(session) || this.local.messages.some(row => !row.failure && row.key === key)) {
      return this.issue('附件未送达，请连接电脑并等待当前任务结束。')
    }
    // Persist the upload separately so a restart can recover it without auto-sending.
    if (!retry) {
      this.uploading=m
      m.failure='附件未发送，已保留原消息'
      this.local.messages.push(m)
      this.local.drafts[key]={text:'',project:draft.project,execution:draft.execution}
      this.persist()
    }
    const resumable = this.protocol >= PHONE_CHILD_ASSETS_VERSION
    const device = this.current!.deviceId
    const begin = () => {
      if (this.current?.deviceId !== device || !this.canDecide) return this.cancelUpload()
      const transfer = this.transfer = new Transfer(photos, this.files!, frame => { this.link?.send(frame) }, resumable)
      this.progress = async data => {
        try {
          const done = await transfer.advance(data)
          if (this.transfer !== transfer || !this.progress) return
          if (done) {
            this.transfer = this.progress = undefined
            this.resumeUpload = undefined
            m.attachments = transfer.ids
            enqueue()
          }
          this.renderSoon()
        } catch {
          if (this.transfer !== transfer || !this.progress) return
          this.cancelUpload()
          this.issue('附件未送达，已保留草稿。')
        }
      }
      transfer.begin()
    }
    if (resumable) this.resumeUpload = begin
    begin()
    this.changed()
  }
  private flush() {
    if (!this.canDecide || this.waiting.size) return
    for (const message of heads(this.local.messages, this.summary)) {
      if (message.attempt && message.draft.override && !this.summary.sessions.find(s => s.session === message.key)?.execution) {
        message.failure = '当前电脑不支持切换模型，请更新电脑端后重试。'
        this.persist()
        continue
      }
      message.sent = true
      this.persist()
      if (!this.link?.send(command(message))) return
    }
  }
  get timeline() { return this.selected ? this.histories.get(this.selected) : undefined }
  get canDecide() { return this.online && this.device?.access === 'control' }
  private replies = new Map<string, { selected?: number; sent?: boolean; error?: string }>()
  canReply(session: Session) {
    return this.canDecide && !session.external && !session.continuation &&
      !(session.closed && session.parentSessionId) && session.state !== 'archived'
  }
  replyState(key: string) {
    return { ...this.replies.get(key), pending: Object.values(this.local.pending).includes('quick/' + key) }
  }
  quickReply(session: Session, key: string, index: number, prompt: string) {
    const current = this.summary.sessions.find(s => s.session === session.session)
    const prior = this.replyState(key)
    if (!current || current.attempt !== session.attempt || !this.canReply(current) || prior.pending || prior.sent) return
    const operationId = randomId()
    // A live steer must bypass the draft queue. Track only the receipt, never a decision.
    this.local.pending[operationId] = 'quick/' + key
    this.replies.set(key, { selected: index })
    if (!this.link?.send({ type: 'command', operationId, body: {
      kind: 'resume', sessionId: current.session, attemptId: current.attempt, prompt,
      ...(active(current) && { mode: 'steer' as const }),
    } })) {
      delete this.local.pending[operationId]
      this.replies.set(key, { error: '未送达，请重新连接后重试' })
    }
    this.persist()
    this.changed()
  }
  busy(d: Decision) { return Object.values(this.local.pending).includes(JSON.stringify(decisionKey(d))) }

  async load() {
    const ids: string[] = JSON.parse(await SecureStore.getItemAsync(computersKey) ?? '[]')
    for (const id of ids) {
      const data = await SecureStore.getItemAsync(key(id))
      if (data) this.computers.push(JSON.parse(data))
    }
    if (this.computers[0] && !this.current) this.select(this.computers[0])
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
    this.replies.clear()
    clearTimeout(this.saveTimer)
    this.saveTimer=undefined
    this.activityDirty = false
    this.downloads.cancel()
    this.selected = undefined
    this.jump = this.pendingOpen = undefined
    this.subscription = undefined
    this.updated = undefined
    this.device = undefined
    this.local = empty()
    for (const finish of this.historyRequests.values()) finish()
    this.histories.clear()
    this.recentExternal.clear()
    this.summary = { type: 'phone.summary', sessions: [], decisions: [], more: false }
  }
  disconnect() {
    if (this.transfer) this.cancelUpload()
    this.stopConnection()
    this.coordinator = undefined
    this.cause = undefined
    this.error = ''
    this.changed()
  }
  private stopConnection() {
    clearTimeout(this.modelWarmup)
    this.cancelReads()
    this.flushActivity()
    this.exchange?.abort()
    this.exchange = undefined
    const uploading = !!this.transfer
    this.coordinator?.suspend()
    this.subscription=undefined
    this.error = uploading ? this.resumeUpload ? '附件上传已暂停，连接恢复后继续。' : '上传中断，附件已保留在草稿中。' : ''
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
    for (const finish of this.historyRequests.values()) finish()
    this.infoCache=undefined
    for (const finish of this.pendingTools.values()) finish('',false,true)
  }
  private offline(failures?: ReadonlyMap<Route, unknown>) {
    clearTimeout(this.modelWarmup)
    this.cancelReads()
    this.cause = !this.networkAvailable ? 'offline' : failures ? failureCause(failures) : this.link?.failure ?? 'interrupted'
    if (needsAction(this.cause)) this.coordinator?.suspend()
    clearTimeout(this.syncTimer)
    this.downloads.cancel()
    clearInterval(this.recheck)
    this.waiting.clear()
    if (this.resumeUpload) {
      this.progress = undefined
      this.transfer?.cancel(false)
    } else if (this.transfer) this.cancelUpload()
    this.subscription = undefined
    this.link = undefined
    this.online = this.connecting = false
    if (Object.keys(this.local.pending).length) this.error = '连接中断，提交结果待核对。'
    this.changed()
  }
  pause() {
    this.background = true
    this.stopConnection()
  }
  resume() {
    this.background = false
    if (!this.coordinator || this.pairing) return
    if (needsAction(this.cause) && this.cause !== 'permission') return
    if (!this.networkAvailable) {
      this.cause = 'offline'
      this.changed()
      return
    }
    if (this.cause === 'offline' || this.cause === 'permission') this.cause = undefined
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
    void coordinator.foreground()
  }
  networkChanged(available = true, cellular = false) {
    this.networkAvailable = available
    this.cellular = cellular
    const coordinator = this.coordinator
    if (!coordinator || this.background || this.pairing || needsAction(this.cause)) return
    if (!available) {
      coordinator.suspend()
      this.connecting = false
      this.cause = 'offline'
      this.changed()
      return
    }
    // Discard an unfinished dial on the old interface, including its retry timer.
    if (!coordinator.status.connected) {
      coordinator.suspend()
      if (this.cause === 'offline') this.cause = undefined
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
        this.connecting = true
        this.syncTimer = setTimeout(() => {
          if (current() && !this.online) link.close('sync')
        }, 15_000)
        await link.use()
        if (current()) this.recheck = setInterval(() => {
          if (current() && this.online) void this.coordinator?.networkChanged()
        }, route === 'lan' ? 20_000 : 30_000)
      }, failures => this.offline(failures))
    return this.coordinator
  }
  select(computer: Computer) {
    this.disconnect()
    if (computer.deviceId !== this.current?.deviceId) {
      this.clearView()
      this.local = this.files?.load(computer.deviceId) ?? empty()
      const { drafts, catalog, messages } = this.local
      if (drafts.new) {
        this.local.project = drafts.new.project ?? catalog.projects[0]?.id
        drafts[launchKey(this.local.project)] = drafts.new
        delete drafts.new
      }
      for (const m of messages) if (m.key === 'new') m.key = launchKey(m.draft.project)
    }
    this.current = computer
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
      } else if (data.type === 'phone.external') {
        this.historyRequests.get(data.request)?.(data)
      } else if (data.type === 'phone.catalog') {
        if (this.local.project && !data.projects.some(p=>p.id===this.local.project)) this.local.project=undefined
        this.local.catalog = { projects: data.projects, profiles: data.profiles, routes: data.routes }
        if (this.online && data.routes?.length && data.routes.every(r => r.failed === undefined)) {
          this.warmModels()
        }
        this.scheduleSave()
      } else if (data.type === 'phone.child' && data.subscriptionId === this.subscription) {
        this.timeline?.child(data)
      } else if (data.type === 'phone.activity' && data.subscriptionId === this.subscription) {
        if (data.childId) this.timeline?.childActivity(data)
        else {
          if(this.timeline) {this.timeline.activity.set(data.turnId,data);this.timeline.activityVersion++}
          if (this.selected && rememberActivity(this.local, this.selected, data.endedAt ?? data.startedAt)) {
            this.listRevision++
            this.activityDirty = true
          }
        }
      } else if (data.type === 'phone.chunk' && data.subscriptionId === this.subscription) {
        this.downloads.receive(data)
        return
      } else if (data.type === 'phone.progress') {
        if (this.transfer) void this.progress?.(data)
      } else if (data.type === 'phone.review') {
        this.error = reviewState(data.state)
      } else if (data.type === 'phone.summary') {
        summary.push(...data.sessions)
        if (data.more) return
        this.reconcile(summary)
        this.summary = { ...data, sessions: summary }
        this.scheduleSave()
        summary = []
        if(this.pendingOpen && this.summary.sessions.some(r=>r.session===this.pendingOpen)) this.view(this.pendingOpen)
        if (!this.online) {
          clearTimeout(this.syncTimer)
          this.cause = undefined
          this.online = true
          this.listRequest = undefined
          this.syncList(true)
          this.modelRequests.clear()
          this.warmModels()
          this.connecting = false
          this.error = ''
          this.waiting = new Set([...Object.keys(this.local.pending), ...this.local.messages.filter(m => m.sent).map(m => m.id)])
          for (const operationId of this.waiting) link.send({ type: 'receipt.get', operationId })
          if (!this.waiting.size && this.selected) this.view(this.selected)
          if (this.resumeUpload && !this.progress) this.resumeUpload()
        }
        this.flush()
      } else if (data.type === 'phone.view' && data.page.requestId === this.subscription) {
        this.timeline?.apply(data)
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
        const checked = this.waiting.delete(operationId)
        const action = this.local.pending[operationId]
        if (action) {
          delete this.local.pending[operationId]
          if (action.startsWith('quick/')) {
            const key = action.slice(6)
            this.replies.set(key, data.type === 'receipt' && data.result.status === 'accepted'
              ? { ...this.replies.get(key), sent: true }
              : { error: data.type === 'receipt' && data.result.status === 'rejected'
                ? '未送达 · ' + data.result.reason : '请在电脑上核对发送结果' })
          } else this.error = data.type === 'receipt.error' ? '未送达，请核对电脑上的结果。'
            : data.result.status === 'alreadyDecided' ? choice(data.result.result, computer.deviceId)
            : data.result.status === 'rejected' ? '未送达 · ' + data.result.reason
            : action === 'stop' ? '已请求停止' : '决定已由电脑接收'
        } else {
          const result = settle(this.local, data)
          if (result?.error) {
            this.error = result.error
            for (const id of result.message.attachments ?? []) link.send({ type: 'phone.upload', id, part: { kind: 'cancel' } })
            delete result.message.attachments
          } else if (result?.sessionId) {
            if (data.type === 'receipt' && data.result.status === 'accepted' && data.result.state === 'queued') {
              this.error = '项目正在写入，任务已在电脑排队。'
            }
            for (const photo of result.message.draft.photos ?? []) this.files?.remove(photo)
            const session = this.summary.sessions.find(row => row.session === result.sessionId)
            if (session && !checked) session.state = 'starting'
            if (!result.message.attempt && !this.selected) {
              const key=result.message.key
              const draft=this.local.drafts[key]
              if (draft?.text && !draft.photos?.length && !this.local.drafts[result.sessionId] &&
                  key===launchKey(this.local.project) && !this.local.messages.some(m=>m.key===key)) {
                this.local.drafts[result.sessionId]={text:draft.text}
                this.local.drafts[key]={...draft,text:''}
              }
              this.view(result.sessionId)
            }
          }
        }
        this.persist()
        if (!this.waiting.size && this.selected && !this.subscription) this.view(this.selected)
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
  private missing = new Set<string>()
  private reading?: { ref: string, text: string, stale?: boolean }
  private fetchMissing() {
    if (this.reading || !this.subscription || !this.online) return
    for (const ref of this.missing) {
      this.missing.delete(ref)
      const row = this.timeline?.rows.get(ref)
      if (!ref.startsWith('steers/') && (!row || row.text !== undefined)) continue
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
    this.missing.add(ref)
    this.fetchMissing()
    this.changed()
  }
  view(sessionId?: string, jump?:string, reload=false) {
    if (!reload && sessionId && sessionId===this.selected && this.subscription && !this.pendingOpen && this.jump===jump && !jump) return
    this.pendingOpen=undefined
    this.jump=jump
    this.flushActivity()
    this.downloads.cancel()
    if (this.subscription && this.online) this.link?.send({ type: 'command', operationId: randomId(),
      body: { kind: 'unsubscribe', subscriptionId: this.subscription } })
    this.selected = sessionId
    this.reading = undefined
    this.missing.clear()
    this.subscription = undefined
    if (sessionId && this.current && !this.summary.sessions.find(row => row.session === sessionId)?.external) {
      const cached=this.histories.get(sessionId)
      this.histories.delete(sessionId)
      this.histories.set(sessionId,cached ?? new Timeline(this.current.host, sessionId))
      if (this.histories.size > 12) this.histories.delete(this.histories.keys().next().value!)
      if (this.online && !this.waiting.size) {
        this.subscription = randomId()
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
    this.action(body, JSON.stringify(decision))
  }
  stop(session: Session) {
    this.action({ kind: 'stop', target: { attemptId: session.attempt } }, 'stop')
  }
  private action(body: Command['body'], label: string) {
    if (!this.canDecide) return this.issue('未送达，请重新连接后操作。')
    const operationId = randomId()
    this.local.pending[operationId] = label
    this.persist()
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
