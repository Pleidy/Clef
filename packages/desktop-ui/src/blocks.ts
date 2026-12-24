import type { MessageBlock } from '@clef/contracts'

export function displayModel(id: string) {
  const claude = /^claude-(?:(opus|sonnet|haiku|fable)-(\d{1,2}(?:-\d{1,2})?)|(\d{1,2}(?:-\d{1,2})?)-(opus|sonnet|haiku|fable))(?:-\d{8})?(\[1m\])?$/.exec(id)
  if (claude) {
    const family = claude[1] || claude[4]
    return family[0].toUpperCase() + family.slice(1) + ' ' + (claude[2] || claude[3]).replace('-', '.') + (claude[5] ? ' · 1M' : '')
  }
  return id.replace(/^gpt-([0-9.]+)-([a-z])/, (_, version, letter) => 'GPT-' + version + ' ' + letter.toUpperCase())
}

export function blockKey(block: MessageBlock) {
  return JSON.stringify([block.sessionId, block.turnId, block.messageId, block.blockId])
}

// Feed one stream per visible turn. A full projection can bridge a missing delta.
export class BlockStream {
  private readonly entries = new Map<string, { value?: MessageBlock; waiting: Map<number, MessageBlock> }>()

  push(frame: MessageBlock): 'changed' | 'gap' | 'duplicate' {
    const key = blockKey(frame)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { waiting: new Map() }
      this.entries.set(key, entry)
    }
    const { value, waiting } = entry
    const version = value?.version ?? 0
    if (value?.mode === 'final' || frame.version <= version) return 'duplicate'
    if (frame.mode === 'delta' && frame.version !== version + 1) {
      waiting.set(frame.version, frame)
      return 'gap'
    }
    let current: MessageBlock = frame.mode === 'delta'
      ? { ...frame, mode: 'replace', text: (value?.text ?? '') + frame.text }
      : frame
    for (const v of waiting.keys()) if (v <= current.version || current.mode === 'final') waiting.delete(v)
    while (waiting.has(current.version + 1)) {
      const next = waiting.get(current.version + 1)!
      waiting.delete(next.version)
      current = { ...next, mode: 'replace', text: current.text + next.text }
    }
    entry.value = current
    return 'changed'
  }

  snapshot() {
    const result: MessageBlock[] = []
    for (const { value } of this.entries.values()) if (value) result.push(value)
    return result
  }
}

export function sections(frames: readonly MessageBlock[]) {
  const stream = new BlockStream()
  for (const frame of frames) stream.push(frame)
  const items: MessageBlock[] = []
  for (const block of stream.snapshot()) {
    const last = items.at(-1)
    if (last?.kind === block.kind && last.sessionId === block.sessionId && last.turnId === block.turnId &&
        (block.kind === 'reasoningSummary' || block.kind === 'text' && last.messageId === block.messageId)) {
      // Preserve exact boundaries, even if the fence delimiter itself was split.
      items[items.length - 1] = { ...last, text: last.text + (block.kind === 'text' ? '' : '\n\n') + block.text,
        mode: last.mode === 'final' && block.mode === 'final' ? 'final' : 'replace' }
    } else items.push(block)
  }
  return items
}
