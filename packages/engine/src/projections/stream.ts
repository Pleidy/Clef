import { randomInt } from 'node:crypto'
import {
  SNAPSHOT_PAGE_SIZE, type Cursor, type MessageBlock, type OutputChunk, type Projection,
  type SnapshotNext, type Subscription, type WireFrame,
} from '@clef/contracts'
import { localHost } from '@clef/wire'

type Delta = { seq: number; projection: Projection }
type Sink = (frame: WireFrame) => void
type Live = { type: 'block'; block: MessageBlock } | ({ type: 'output' } & OutputChunk)
type Listener = (change: Delta | Live) => void

// An anchor belongs to this session, so it stays valid if new turns arrive while
// the reader scrolls back. Keep every decision visible even outside the window.
const recentTurns = 12
function historyWindow(current: Map<string, Projection>, from?: string) {
  const ids: string[] = []
  for (const { item } of current.values()) if (item.kind === 'sessionTurn') ids.push(item.value.turnId)
  const start = Math.max(0, ids.length - recentTurns)
  const index = from ? ids.indexOf(from) : -1
  const offset = index < 0 ? start : Math.min(index, start)
  const earlier = offset > 0 ? ids[Math.max(0, offset - recentTurns)] : undefined
  const visible = new Set(ids.slice(offset))
  const items: Projection[] = []
  for (const projection of current.values()) {
    const { item } = projection
    if ((item.kind === 'sessionTurn' || item.kind === 'block' || item.kind === 'artifact') &&
        item.value.turnId && !visible.has(item.value.turnId)) continue
    items.push(projection)
  }
  return { items, earlier }
}

// Never reuse an in-memory replay window after a writer restart.
export class ProjectionStream {
  private readonly generation = randomInt(1, 2 ** 47)
  readonly current = new Map<string, Projection>()
  private seq = 0
  private recent: Delta[] = []
  private listeners = new Set<Listener>()

  get active(): boolean { return this.listeners.size > 0 }

  publish(key: string, item: Projection['item']) {
    const projection = { revision: (this.current.get(key)?.revision ?? 0) + 1, item }
    this.current.set(key, projection)
    const delta = { seq: ++this.seq, projection }
    this.recent.push(delta)
    if (this.recent.length > SNAPSHOT_PAGE_SIZE) this.recent.shift()
    for (const receive of this.listeners) receive(delta)
  }

  live(frame: Live) {
    for (const receive of this.listeners) receive(frame)
  }

  watch({ subscriptionId, cursor, history }: Subscription, send: Sink) {
    const { stream } = cursor
    const { generation } = this
    const at = (seq: number): Cursor => ({ host: localHost, stream, generation, seq })
    const watermark = at(this.seq)
    let pages: Projection[] | undefined
    let earlier: string | undefined
    let offset = 0
    const deferred: (Delta | Live)[] = []
    const receive: Listener = change => {
      if (pages) deferred.push(change)
      else if ('seq' in change) send({
        type: 'event', subscriptionId, cursor: at(change.seq), source: 'engine', projection: change.projection,
      })
      else send({ ...change, subscriptionId })
    }
    const page = () => {
      const items = pages!.slice(offset, offset + SNAPSHOT_PAGE_SIZE)
      offset += items.length
      const next = offset < pages!.length ? String(offset) : null
      send({ type: 'snapshot', subscriptionId, watermark, items, next, ...(earlier && { earlier }) })
      if (!next) {
        pages = undefined
        for (const change of deferred.splice(0)) receive(change)
      }
    }
    this.listeners.add(receive)
    if (cursor.host === localHost && cursor.generation === generation &&
        cursor.seq <= this.seq && cursor.seq >= this.seq - this.recent.length) {
      for (const delta of this.recent) if (delta.seq > cursor.seq) receive(delta)
    } else {
      if (history && stream.startsWith('session/')) {
        const window = historyWindow(this.current, history.from)
        pages = window.items
        earlier = window.earlier
      } else pages = [...this.current.values()]
      page()
    }
    return {
      next({ watermark: requested, after }: SnapshotNext) {
        if (pages && requested.host === localHost && requested.stream === stream &&
          requested.generation === generation && requested.seq === watermark.seq && after === String(offset)) page()
      },
      live: receive,
      close: () => { this.listeners.delete(receive) },
    }
  }
}
