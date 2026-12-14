import type { MessageBlock } from '@clef/contracts'

export type BlockRef = Pick<MessageBlock, 'sessionId' | 'turnId' | 'messageId' | 'blockId'>

export interface StreamUpdate extends BlockRef {
  version: number
  kind: 'delta' | 'replace' | 'final'
  text: string
}

export type Stream = Record<string, StreamUpdate>

export function blockKey({ sessionId, turnId, messageId, blockId }: BlockRef): string {
  return JSON.stringify([sessionId, turnId, messageId, blockId])
}

// Live frames and ordered catch-up pages share a watermark for each block.
export function mergeStream(stream: Stream, update: StreamUpdate): Stream {
  const key = blockKey(update)
  const previous = stream[key]
  if (previous && (previous.kind === 'final' || update.version <= previous.version)) return stream
  const text = update.kind === 'delta' ? (previous?.text ?? '') + update.text : update.text
  return { ...stream, [key]: { ...update, text } }
}
