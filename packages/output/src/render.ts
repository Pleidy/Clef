import type { MessageBlock, OutputChunk } from '@clef/contracts'

// Pages and live bytes share one absolute position per command. Decode UTF-8 in
// xterm only after the bytes become contiguous, even across a viewport change.
export class CommandOutput {
  offset = 0
  readonly chunks: Uint8Array[] = []
  private pending = new Map<number, Uint8Array>()

  get missing() { return this.pending.size > 0 }

  append({ offset, data }: OutputChunk) {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
    if (offset + bytes.length <= this.offset) return
    if (offset > this.offset) {
      if ((this.pending.get(offset)?.length ?? 0) < bytes.length) this.pending.set(offset, bytes)
      return
    }
    this.chunks.push(bytes.subarray(this.offset - offset))
    this.offset = offset + bytes.length
    if (!this.pending.size) return
    for (const start of [...this.pending.keys()].sort((a, b) => a - b)) {
      if (start > this.offset) break
      const part = this.pending.get(start)!
      this.pending.delete(start)
      if (start + part.length <= this.offset) continue
      this.chunks.push(part.subarray(this.offset - start))
      this.offset = start + part.length
    }
  }
}

export function blockId({ sessionId, turnId, messageId, blockId }: MessageBlock) {
  return JSON.stringify([sessionId, turnId, messageId, blockId])
}

export function mergeBlock(current: MessageBlock | undefined, update: MessageBlock) {
  if (current && (current.mode === 'final' || update.version <= current.version)) return current
  if (update.mode !== 'delta') return update
  if (update.version !== (current?.version ?? 0) + 1) return undefined
  // A cached block is a complete snapshot. A fresh reader must not wait for
  // earlier deltas that have already been folded into this text.
  return { ...update, mode: 'replace' as const, text: (current?.text ?? '') + update.text }
}
