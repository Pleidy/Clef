import type { ReadingPosition } from './reading'
import type { AgentViewEvent, Cursor, Decision, MessageBlock } from '@clef/contracts'
import type { PhoneActivity, PhoneChild, PhoneFrame, PhoneSteer } from '@clef/contracts'

export function checkLabel(state?: string) {
  return state === 'passed' ? '检查通过' : state === 'failed' ? '检查失败' : ''
}

export type NativeThread = {
  activity?: PhoneActivity
  info: PhoneChild
  position: ReadingPosition
  lines: Map<string, NonNullable<PhoneChild['line']>>
}
export class Timeline {
  position: ReadingPosition = {}
  revision = 0
  failedItems = new Set<string>()
  queue: Extract<PhoneFrame, { type:'phone.queue' }>['messages'] = []
  steer = false
  activityVersion = 0
  private tick = 0
  private timer?: ReturnType<typeof setTimeout>
  private listeners=new Set<()=>void>()
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener)
    return ()=>{this.listeners.delete(listener)}
  }
  streamVersion=()=>this.tick
  private publish(){
    if(!this.listeners.size){this.tick++;return}
    this.timer??=setTimeout(()=>{
      this.timer=undefined
      this.tick++
      for(const listener of this.listeners)listener()
    },32)
  }
  childRevision = 0
  children = new Map<string, NativeThread>()
  child(frame: PhoneChild) {
    this.childRevision++
    const key = JSON.stringify([frame.turnId, frame.childId])
    const lines = this.children.get(key)?.lines ?? new Map()
    if (frame.line) lines.set(frame.line.id, frame.line)
    const previous = this.children.get(key)
    const activity = previous?.info.subscriptionId === frame.subscriptionId ? previous.activity : undefined
    this.children.set(key, { info: frame, lines, activity, position: previous?.position ?? {} })
  }
  childActivity(activity: PhoneActivity) {
    this.childRevision++
    const key = JSON.stringify([activity.turnId, activity.childId])
    const child = this.children.get(key)
    if (child?.info.subscriptionId === activity.subscriptionId) child.activity = activity
  }
  activity = new Map<string, PhoneActivity>()
  more = false
  cursor: Cursor
  rows = new Map<string, AgentViewEvent & { text?: string }>()
  steers = new Map<string, PhoneSteer[]>()
  private pendingSteers = new Set<string>()
  private turnId?: string
  reviews = new Map<string, string>()
  blocks = new Map<string, MessageBlock>()
  constructor(host: string, sessionId: string) {
    this.cursor = { host, stream: 'session/' + sessionId, generation: 0, seq: 0 }
  }
  refreshAssets() {
    const ids = new Set([...this.children.values()].map(child=>child.info.turnId))
    for (const [id,data] of this.activity) if (data.endedAt && data.assets.length) ids.add(id)
    return [...ids]
  }
  resumeCursor() {
    // Rebind completed assets separately. Live activity and unresolved questions need replay.
    let seq=this.cursor.seq
    for (const row of this.rows.values()) {
      if ((row.kind === 'state' || row.ref) && row.text === undefined) seq = Math.min(seq, row.cursor.seq - 1)
      if (row.kind==='state' && (this.pendingSteers.has(row.id) || !this.activity.get(row.id)?.endedAt)) seq=Math.min(seq,row.cursor.seq-1)
      if (row.state==='question') {
        try {
          const { state }: Decision = JSON.parse(row.text || '{}')
          if (state.status !== 'pending' && state.status !== 'decided') continue
        } catch { /* request missing or incomplete decision */ }
        seq=Math.min(seq,row.cursor.seq-1)
      }
    }
    this.cursor={...this.cursor,seq:Math.max(0,seq)}
    return this.cursor
  }
  apply({ page, results, blocks, deferred }: Extract<PhoneFrame, { type: 'phone.view' }>) {
    const cursor = page.cursor!
    if (cursor.host !== this.cursor.host || cursor.stream !== this.cursor.stream) return
    this.revision++
    this.more = !!page.more
    if (page.snapshot) {
      // A new subscription replays state before sending the new attachment
      // handles. Keep completed layouts until their replacements arrive.
      for (const [id, value] of this.activity) {
        if (value.endedAt == null || !value.assets.length) this.activity.delete(id)
      }
      this.childRevision++
      this.children.clear()
      this.failedItems.clear()
      this.rows.clear()
      this.steers.clear()
      this.pendingSteers.clear()
      this.turnId = undefined
      this.reviews.clear()
      this.blocks.clear()
      this.cursor = { ...cursor, seq: 0 }
    }
    for (const event of page.events!) {
      if (event.cursor.seq <= this.cursor.seq) continue
      if (event.cursor.seq !== this.cursor.seq + 1 || event.cursor.host !== cursor.host ||
        event.cursor.stream !== cursor.stream || event.cursor.generation !== cursor.generation) throw Error('游标不连续')
      if (event.kind === 'state') this.turnId = event.id
      if (event.kind === 'result' && event.state === 'completion' || event.kind === 'error') {
        // Older pages can arrive after the active turn's live snapshot.
        for (const [key, block] of this.blocks) {
          if (!this.turnId || block.turnId === this.turnId) this.blocks.delete(key)
        }
      }
      this.rows.set(event.id, { ...event, text: results[event.ref ?? event.id] ?? this.rows.get(event.id)?.text })
      this.cursor = event.cursor
    }
    for (const id of deferred ?? []) {
      if (id.startsWith('steers/')) this.pendingSteers.add(id.slice(7))
      const row = this.rows.get(id)
      if (row) this.rows.set(id, { ...row, text: undefined })
    }
    for (const [id, text] of Object.entries(results)) {
      const row = this.rows.get(id)
      if (row) { row.text = text; this.revision++ }
      if (id.startsWith('steers/')) this.item(id, text)
      if (id.startsWith('changes/')) this.reviews.set(id.slice(8), JSON.parse(text).merge)
    }
    for (const block of blocks ?? []) this.append(block)
    if (!page.more && !this.pendingSteers.size) {
      for (const id of this.activity.keys()) if (!this.rows.has(id) && !this.queue.some(m => m.messageId === id) && ![...this.steers.values()].some(ms => ms.some(m => m.messageId === id))) this.activity.delete(id)
    }
    if (this.cursor.seq !== cursor.seq) throw Error('水位不连续')
    this.cursor = cursor
  }
  updateActivity(value:PhoneActivity,earlier?:PhoneActivity['steps']) {
    const old=this.activity.get(value.turnId)
    if(!earlier && value.omittedSteps && old?.subscriptionId===value.subscriptionId && old.omittedSteps===0)
      earlier=old.steps
    if(earlier){
      const steps=[...new Map([...earlier,...value.steps].map(s=>[s.id,s])).values()]
      value={...value,steps,omittedSteps:Math.max(0,value.stepCount!-steps.length)}
    }
    this.activity.set(value.turnId,value)
    this.activityVersion++
  }
  item(ref: string, text: string) {
    if (ref.startsWith('steps/')) {
      const activity=this.activity.get(ref.slice(6))
      if(activity)this.updateActivity(activity,JSON.parse(text))
      this.failedItems.delete(ref)
      return
    }
    if (ref.startsWith('steers/')) {
      this.pendingSteers.delete(ref.slice(7))
      const messages: PhoneSteer[] = JSON.parse(text)
      this.steers.set(ref.slice(7), [...new Map(messages.map(m => [m.messageId, m])).values()])
      this.failedItems.delete(ref)
      this.revision++
      return
    }
    const row = this.rows.get(ref)
    if (row) {
      this.rows.set(ref, { ...row, text })
      this.revision++
      this.failedItems.delete(ref)
    }
  }
  append(block: MessageBlock) {
    if ('session/' + block.sessionId !== this.cursor.stream) return
    const key = JSON.stringify([block.turnId, block.messageId, block.blockId])
    const last = this.blocks.get(key)
    if (last && (last.mode === 'final' || last.version > block.version ||
      last.version === block.version && block.mode !== 'final')) return
    if (block.mode === 'delta' && block.version !== (last?.version ?? 0) + 1) throw Error('输出缺少增量')
    this.publish()
    this.blocks.set(key, { ...block, text: block.mode === 'delta' ? (last?.text ?? '') + block.text : block.text })
  }
}
