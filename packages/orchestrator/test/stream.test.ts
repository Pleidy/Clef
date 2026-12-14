import { expect, it } from 'vitest'
import { blockKey, mergeStream, type Stream, type StreamUpdate } from '../src/index.js'

it('restores the pane, catches up across overlapping pages and replaces only the final block', () => {
  const ref = { sessionId: 's', turnId: 't', messageId: 'm', blockId: 'b' }
  const frames: StreamUpdate[] = [
    { ...ref, version: 1, kind: 'delta', text: '回答' },
    { ...ref, version: 2, kind: 'replace', text: '回答：' },
    { ...ref, version: 3, kind: 'delta', text: '好' },
    { ...ref, version: 4, kind: 'delta', text: '好' },
    { ...ref, version: 5, kind: 'final', text: '回答：好好。' },
  ]
  const anchor = blockKey(ref)
  const saved = frames.slice(0, 2).reduce(mergeStream, {})
  let stream: Stream = JSON.parse(JSON.stringify(saved))
  expect(stream[anchor]!.text).toBe('回答：')
  const otherBlocks = [{ sessionId: 's2' }, { turnId: 't2' }, { messageId: 'm2' }, { blockId: 'b2' }]
  for (const other of otherBlocks) stream = mergeStream(stream, { ...frames[0]!, ...other })
  stream = frames.slice(1, 4).reduce(mergeStream, stream)
  expect(stream[anchor]!.text).toBe('回答：好好')
  expect(mergeStream(stream, frames[2]!)).toBe(stream)
  stream = mergeStream(stream, frames[4]!)
  const late = mergeStream(stream, frames[3]!)
  expect(late[anchor]!.text).toBe('回答：好好。')
  expect(mergeStream(late, { ...frames[3]!, version: 6 })).toBe(late)
  for (const other of otherBlocks) expect(late[blockKey({ ...ref, ...other })]!.text).toBe('回答')
})
