import {
  WireFrame, type Answer, type Cursor,
  type DecisionKey, type MergePreview, type ItemPage, type SessionTurn, type MessageBlock, type Decision, type OutputPage, type Projection, type Snapshot
} from '@clef/contracts'
import type { LocalEngine } from '@clef/client-runtime/local'
import { connectUnix, localHost, desktopSocketPath, versions, type WireSession } from '@clef/wire'
import { blockId, mergeBlock, type SessionEvent, type WorkAction } from '../ports'

type Publish = (event: SessionEvent) => void
type Channel = {
  id: string
  session: string | null
  stream: string
  reading: Map<string, number>
  page?: Pick<Snapshot, 'watermark' | 'items'>
}
const uuid = () => crypto.randomUUID()

// One connection per window. Only the summary and visible sessions own subscriptions.
// Live bytes have an independent byte offset per command.
export class Sessions {
  private link?: WireSession
  private connected = false
  private visible = new Set<string>()
  private watched: Set<string> | null = null
  private turns = new Map<string,Map<string,SessionTurn>>()
  private decisions = new Map<string,Map<string,Decision>>()
  private messages = new Map<string, Map<string, MessageBlock>>()
  private treeVisible = true
  private agentTurns = new Set<string>()
  private branches = new Map<string, Channel>()
  private summary?: Channel
  private active = new Map<string, Channel>()
  private cursors = new Map<string, Cursor>()
  private historyFrom = new Map<string, string>()
  private diffRefs = new Map<string, string>()
  private commands = new Map<string, Set<string>>()
  private outputOffsets = new Map<string, number>()
  private requests = new Map<string, { channel: Channel; done(frame?: WireFrame): void }>()
  private reconnect?: ReturnType<typeof setTimeout>
  private local: LocalEngine
  private send: Publish
  private closed = false

  constructor(local: LocalEngine, send: Publish) {
    this.local = local
    this.send = send
  }

  // A new renderer has no projection or output bytes, even if the socket survived.
  rendererReady() {
    this.loaded.clear()
    this.show(null)
    for (const channel of this.active.values()) this.unsubscribe(channel)
    if (this.summary) {
      this.unsubscribe(this.summary)
      this.summary = undefined
    }
    this.cursors.clear()
    this.historyFrom.clear()
    this.outputOffsets.clear()
    this.commands.clear()
    this.diffRefs.clear()
    this.agentTurns.clear()
    this.showTree(true)
    this.reconcile()
  }

  private delay = 1000
  private retry() {
    this.send({ kind: 'offline' })
    this.reconnect = setTimeout(() => void this.connect(), this.delay)
    this.delay = Math.min(8000, this.delay * 2)
  }

  async connect() {
    if (this.link || this.closed) return
    const link = await connectUnix(desktopSocketPath(), {
      onMessage: (raw, source) => {
        if (this.link === source) this.receive(this.connected ? raw as WireFrame : WireFrame.parse(raw))
      }
    }).catch(() => undefined)
    if (this.closed || this.link) return link?.close()
    if (!link) return this.retry()
    this.link = link
    void link.closed.then(() => {
      this.link = undefined
      this.connected = false
      this.active.clear()
      this.branches.clear()
      this.summary = undefined
      this.cancelReads()
      if (!this.closed) this.retry()
    })
    link.send({ type: 'hello', versions, client: 'desktop' })
  }

  private subscribe(session: string | null, reset = false, turn?: string) {
    const stream = turn ? 'agents/' + turn : session ? 'session/' + session : 'overview'
    const id = uuid()
    if (reset) this.cursors.delete(stream)
    const cursor = this.cursors.get(stream) ?? { stream, host: localHost, generation: 0, seq: 0 }
    const options: Record<string, Record<string, string>> = {}
    if (session) {
      const from = this.historyFrom.get(session)
      options.history = from ? { from } : {}
    }
    this.link!.send({ type: 'command', operationId: uuid(),
      body: { kind: 'subscribe', subscriptionId: id, cursor, detail: 'summary', ...options } })
    const channel = { id, session, stream, reading: new Map<string, number>() }
    if (turn) this.branches.set(turn, channel)
    if (session) {
      this.active.set(session, channel)
    }
    return channel
  }

  private cancelReads(channel?: Channel) {
    for (const [id, read] of this.requests) {
      if (channel && read.channel !== channel) continue
      read.done()
      this.requests.delete(id)
    }
  }

  private unsubscribe(channel: Channel) {
    if (channel.stream.startsWith('agents/')) this.branches.delete(channel.stream.slice(7))
    if (channel.session) {
      this.active.delete(channel.session)
      this.cancelReads(channel)
    }
    this.link!.send({ type: 'command', operationId: uuid(),
      body: { kind: 'unsubscribe', subscriptionId: channel.id } })
  }

  private receive(frame: WireFrame) {
    if (!this.connected) {
      if (frame.type !== 'welcome' || frame.host !== localHost || frame.version !== versions.max) return this.link!.close()
      this.delay = 1000
      this.connected = true
      this.syncTree()
      if (this.cursors.has('overview')) this.send({ kind: 'online' })
      this.reconcile()
      return
    }
    if ('requestId' in frame) {
      this.requests.get(frame.requestId)?.done(frame)
      this.requests.delete(frame.requestId)
      return
    }
    if (!('subscriptionId' in frame)) return
    const channel = [this.summary, ...this.active.values(), ...this.branches.values()].find(c => c?.id === frame.subscriptionId)
    if (!channel) return
    const { session, stream } = channel
    if (frame.type === 'block' && session && frame.block.sessionId === session) {
      this.remember(frame.block)
      return this.send({ kind: 'block', session, block: frame.block })
    }
    if (frame.type === 'output' && session) {
      const { commandId, offset, data } = frame
      const commands = this.commands.get(session) ?? new Set<string>()
      this.commands.set(session, commands.add(commandId))
      const cursor = this.outputOffsets.get(commandId) ?? 0
      if (offset > cursor) void this.repair(channel, commandId, offset)
      else this.outputOffsets.set(commandId, Math.max(cursor, offset + Buffer.byteLength(data, 'base64')))
      return this.send({ kind: 'output', session, chunk: frame })
    }
    if (frame.type !== 'event' && frame.type !== 'snapshot') return
    const cursor = frame.type === 'snapshot' ? frame.watermark : frame.cursor
    if (cursor.host !== localHost || cursor.stream !== stream) return
    const prev = this.cursors.get(stream)
    if (prev?.generation === cursor.generation && cursor.seq < prev.seq) return
    let items: Projection[]
    if (frame.type === 'snapshot') {
      if (channel.page && channel.page.watermark.generation !== cursor.generation) channel.page = undefined
      const page = channel.page ??= { watermark: cursor, items: [] }
      if (page.watermark.generation !== cursor.generation || page.watermark.seq !== cursor.seq) return
      page.items.push(...frame.items)
      if (frame.next) {
        this.link!.send({ type: 'snapshot.next', subscriptionId: channel.id, watermark: cursor, after: frame.next })
        return
      }
      items = page.items
      channel.page = undefined
      if (session) {
        this.messages.delete(session)
        this.turns.delete(session)
        this.decisions.delete(session)
        for (const id of this.commands.get(session) ?? []) {
          this.outputOffsets.delete(id)
          this.loaded.delete(id)
        }
        this.commands.delete(session)
        for (const key of this.diffRefs.keys()) if (JSON.parse(key)[0] === session) this.diffRefs.delete(key)
      }
    } else {
      if (prev?.generation === cursor.generation && prev.seq === cursor.seq) return
      if (prev?.generation !== cursor.generation || cursor.seq !== prev.seq + 1) {
        this.unsubscribe(channel)
        if (session) this.subscribe(session)
        else if (stream.startsWith('agents/')) this.subscribe(null, false, stream.slice(7))
        else this.summary = this.subscribe(null)
        return
      }
      items = [frame.projection]
    }
    // Older overview snapshots and deltas carried tool failures between steps and after success.
    if (stream === 'overview') for (const { item } of items) {
      if (item.kind === 'sessionSummary' && item.value.failure && item.value.state !== 'failed' && item.value.state !== 'unknown')
        delete item.value.failure
    }
    if (session) for (const { item } of items) {
      if (item.kind === 'block') this.remember(item.value)
      if (item.kind === 'sessionTurn') {
        const values=this.turns.get(session) ?? new Map<string,SessionTurn>()
        this.turns.set(session,values.set(item.value.turnId,item.value))
      }
      if (item.kind === 'decision') {
        const values=this.decisions.get(session) ?? new Map<string,Decision>()
        this.decisions.set(session,values.set(item.value.requestId,item.value))
      }
      if (item.kind === 'sessionTurn' && item.value.changes) {
        this.diffRefs.set(JSON.stringify([session, item.value.turnId]), item.value.changes.diffRef)
      }
      if (item.kind === 'artifact' && item.value.kind === 'output') {
        const ids = this.commands.get(session) ?? new Set<string>()
        this.commands.set(session, ids.add(item.value.ref))
      }
    }
    this.cursors.set(stream, cursor)
    this.send({ kind: 'projection', session, items, earlier: frame.type === 'snapshot' ? frame.earlier : undefined,
      agentTurn: stream.startsWith('agents/') ? stream.slice(7) : undefined, reset: frame.type === 'snapshot' })
  }

  moreHistory(session: string, from: string) {
    const channel = this.active.get(session)
    if (!channel || !this.connected || channel.page || this.historyFrom.get(session) === from) return
    // Reset only this subscription. Keep the old view until all pages at the
    // replacement watermark are available, then resume any queued live events.
    this.historyFrom.set(session, from)
    this.unsubscribe(channel)
    this.subscribe(session, true)
  }

  private readonly loaded = new Set<string>()
  async readOutput(session: string, command: string) {
    const channel = this.active.get(session)
    if (!channel || !this.commands.get(session)?.has(command)) throw new Error('当前会话无此命令')
    if (!this.loaded.has(command)) await this.repair(channel, command)
  }

  private async repair(channel: Channel, commandId: string, end = Infinity) {
    const target = channel.reading.get(commandId)
    channel.reading.set(commandId, Math.max(target ?? 0, end))
    if (target !== undefined) return
    let offset = this.outputOffsets.get(commandId) ?? 0
    while (this.active.get(channel.session!) === channel && offset < end) {
      const page: OutputPage | undefined = await this.request<OutputPage>(channel, {
        type: 'output.get', requestId: uuid(), commandId, offset, maxBytes: Math.min(end - offset, 65536)
      }).catch(() => undefined)
      if (!page || this.active.get(channel.session!) !== channel) break
      offset = page.offset + Buffer.byteLength(page.data, 'base64')
      this.outputOffsets.set(commandId, Math.max(offset, this.outputOffsets.get(commandId) ?? 0))
      if (page.data) this.send({ kind: 'output', session: channel.session!, chunk: page })
      const previous = end
      end = channel.reading.get(commandId)!
      if (page.nextOffset === null && end === previous) {
        if (end === Infinity && page.data) this.loaded.add(commandId)
        break
      }
      if (!page.data) break
    }
    channel.reading.delete(commandId)
  }

  private request<T extends WireFrame>(channel: Channel, frame: Extract<WireFrame, { type: 'item.get' | 'output.get' }>) {
    return new Promise<T>((resolve, reject) => {
      this.requests.set(frame.requestId, { channel, done: response => response ? resolve(response as T) : reject(new Error('引擎未连接')) })
      this.link!.send(frame)
    })
  }

  private async item(ref: string, channel: Channel) {
    const parts: Buffer[] = []
    let offset: number | null = 0
    while (offset !== null) {
      if (channel !== this.active.get(channel.session!)) throw new Error('已切换会话')
      const page: ItemPage = await this.request<ItemPage>(channel, {
        type: 'item.get', requestId: uuid(), ref, offset, maxBytes: 64 * 1024
      })
      parts.push(Buffer.from(page.data, 'base64'))
      offset = page.nextOffset
    }
    return Buffer.concat(parts).toString()
  }

  // The sidebar controls visibility. The conversation owns the agent turn list.
  showTree(value: boolean | string[]) {
    if (typeof value === 'boolean') this.treeVisible = value
    else this.agentTurns = new Set(value)
    this.syncTree()
  }

  private syncTree() {
    if (!this.connected) return
    if (!this.treeVisible && !this.watched && this.summary) {
      this.unsubscribe(this.summary)
      this.summary = undefined
    }
    if ((this.treeVisible || this.watched) && !this.summary) this.summary = this.subscribe(null)
    for (const [turn, channel] of this.branches) {
      if (!this.treeVisible || !this.agentTurns.has(turn)) this.unsubscribe(channel)
    }
    if (this.treeVisible) for (const turn of this.agentTurns) {
      if (!this.branches.has(turn)) this.subscribe(null, false, turn)
    }
  }

  showing(session: string) { return this.visible.has(session) }

  show(session: string | string[] | null, reset?: string) {
    this.visible = new Set(Array.isArray(session) ? session : session ? [session] : [])
    this.reconcile(reset)
  }

  watchSessions(ids: string[] | null) {
    this.watched = ids && new Set(ids)
    this.syncTree()
    this.reconcile()
  }

  private reconcile(reset?: string) {
    const wanted = new Set([...this.visible, ...this.watched ?? []])
    for (const cache of [this.messages,this.turns,this.decisions]) {
      for (const id of cache.keys()) if (!wanted.has(id)) cache.delete(id)
    }
    if (!this.connected) return
    for (const [id, channel] of this.active) {
      if (!wanted.has(id) || id === reset) this.unsubscribe(channel)
    }
    for (const id of wanted) {
      if (!this.active.has(id)) this.subscribe(id, id === reset || !!this.watched?.has(id) && !this.messages.has(id))
    }
  }

  // A panel joining an already visible stream needs the current text without a second subscription.
  private remember(block: MessageBlock) {
    if (block.kind === 'reasoningSummary' && block.blockId.startsWith('content:')) return
    const blocks = this.messages.get(block.sessionId) ?? new Map<string, MessageBlock>()
    const key = blockId(block)
    const next = mergeBlock(blocks.get(key), block)
    if (!next) return
    blocks.set(key, next)
    this.messages.set(block.sessionId, blocks)
  }

  turn(session:string, turnId:string) { return this.turns.get(session)?.get(turnId) }

  turnDecisions(session:string, turnId:string) {
    return [...this.decisions.get(session)?.values() ?? []].filter(d=>d.turnId===turnId)
  }

  turnBlocks(session: string, turnId: string) {
    return [...this.messages.get(session)?.values() ?? []].filter(b => b.turnId === turnId)
  }

  async answer(session: string, decision: DecisionKey, answer: Answer) {
    const reply = await this.local.call('agent_reply', {
      session_id: session, decision, answer, operationId: uuid()
    }, new AbortController().signal)
    return { ...reply, state: reply.state! }
  }

  async worktree(session: string, action: WorkAction, preview?: MergePreview) {
    const reply = await this.local.call('agent_' + action + '_worktree', {
      session_id: session, confirm: !!preview, preview, operationId: uuid()
    }, new AbortController().signal)
    return { ...reply, state: reply.state! }
  }

  diff(session: string, turn: string) {
    const ref = this.diffRefs.get(JSON.stringify([session, turn]))
    const channel = this.active.get(session)
    if (!ref || !channel) throw new Error('无可用补丁')
    return this.item(ref, channel)
  }

  close() {
    this.closed = true
    clearTimeout(this.reconnect)
    this.link?.close()
  }
}
