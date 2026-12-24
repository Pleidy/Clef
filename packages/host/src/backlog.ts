import type { Channel, Delivery, Notice } from './ports.ts'

export const BUFFER_BYTES = 4 * 1024 * 1024

type Entry = { seq: number; offset: number } & (
  Notice | { type: 'data'; channel: Channel; bytes: Buffer; sensitive?: true }
)

// Notices share byte ordering but never the byte budget.
export class Backlog {
  private entries: Entry[] = []
  private bytes = 0
  private end = 0
  private seq = 0
  private next = 0
  private sentOffset = 0
  private acknowledgedOffset = 0
  outputId?: string
  stdoutOffset?: number
  sent = 0
  acknowledged = 0

  private online = false

  get connected() { return this.online }

  set connected(value: boolean) {
    this.online = value
    if (!value) this.trim()
  }

  get pendingBytes() {
    return this.bytes
  }

  data(channel: Channel, bytes: Buffer, sensitive?: true) {
    this.entries.push({ type: 'data', seq: ++this.seq, offset: this.end, channel, bytes, sensitive })
    this.end += bytes.length
    this.bytes += bytes.length
    if (!this.online) this.trim()
  }

  private trim() {
    while (this.bytes > BUFFER_BYTES) {
      const index = this.entries.findIndex(e => e.type === 'data')
      const oldest = this.entries[index]!
      if (oldest.type !== 'data') break
      const drop = Math.min(oldest.bytes.length, this.bytes - BUFFER_BYTES)
      this.bytes -= drop
      if (drop === oldest.bytes.length) {
        this.entries.splice(index, 1)
        if (this.next > index) this.next--
      } else {
        oldest.bytes = Buffer.from(oldest.bytes.subarray(drop))
        oldest.offset += drop
      }
    }
  }

  notice(event: Notice) {
    this.entries.push({ ...event, seq: ++this.seq, offset: this.end })
  }

  acknowledge(seq: number, offset: number, outputId?: string, stdoutOffset?: number) {
    if (seq <= this.acknowledged || seq > this.sent) return
    this.outputId = outputId
    this.stdoutOffset = stdoutOffset
    this.acknowledged = seq
    this.acknowledgedOffset = offset
    while (this.entries.length && this.entries[0]!.seq <= seq) {
      const entry = this.entries.shift()!
      if (entry.type === 'data') this.bytes -= entry.bytes.length
      this.next--
    }
  }

  rewind() {
    this.next = 0
    this.sent = this.acknowledged
    this.sentOffset = this.acknowledgedOffset
  }

  get finished() {
    return this.acknowledged === this.seq
  }

  take(id: string): Delivery | undefined {
    const entry = this.entries[this.next]
    if (!entry) return
    if (entry.offset > this.sentOffset) {
      const offset = this.sentOffset
      this.sentOffset = entry.offset
      return { type: 'gap', id, offset, droppedBytes: entry.offset - offset }
    }
    this.next++
    this.sent = entry.seq
    if (entry.type !== 'data') return { id, ...entry }
    const { bytes, ...meta } = entry
    this.sentOffset += bytes.length
    return { id, ...meta, data: bytes.toString('base64') }
  }
}
