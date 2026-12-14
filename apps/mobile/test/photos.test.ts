import { expect, it, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { createHash } from 'node:crypto'
import type { Upload } from '../../../packages/contracts/src/phone.ts'
import { Transfer } from '../src/photos'

it('advances photos on acknowledged bytes, checks the digest and cancels remaining chunks', async () => {
  await ready
  const photo = { file: 'photo', size: 5, extension: 'jpg' as const }
  const data = Buffer.from('hello')
  const close = vi.fn()
  const frames: Upload[] = []
  const transfer = new Transfer([photo, photo], { open: () => ({ readBytes: async () => data, close }), remove() {} }, f => frames.push(f))
  transfer.begin()
  const [id, second] = transfer.ids
  const progress = { type: 'phone.progress', id, received: 0, status: 'uploading' } as const
  await transfer.advance(progress)
  expect(frames.at(-1)!.part).toEqual({ kind: 'chunk', data: data.toString('base64'), offset: 0 })
  await transfer.advance({ ...progress, received: 5 })
  expect(transfer.received / transfer.total).toBe(0.5)
  expect(frames.at(-1)!.part).toEqual({ kind: 'finish', sha256: createHash('sha256').update(data).digest('base64') })
  await transfer.advance({ ...progress, received: 5, status: 'ready' })
  expect(frames.at(-1)!.id).toBe(second)
  const late = transfer.advance({ ...progress, id: second })
  transfer.cancel()
  await late
  expect(close).toHaveBeenCalledTimes(2)
  expect(frames.slice(-2).map(f => f.part.kind)).toEqual(['cancel', 'cancel'])
})

it('rebuilds a local digest after reconnect and sends only the unacknowledged suffix', async () => {
  await ready
  const photo = { file: 'a-random-local-file.png', size: 7, extension: 'png' as const }
  const frames: Upload[] = []
  const files = { open() {
    let offset = 0
    return { readBytes: async (n: number) => Buffer.from('abcdefg').subarray(offset, offset += n), close() {} }
  }, remove() {} }
  const first = new Transfer([photo], files, f => frames.push(f), true)
  first.begin()
  first.cancel(false)
  const next = new Transfer([photo], files, f => frames.push(f), true)
  next.begin()
  expect(first.ids).not.toEqual(next.ids)
  expect(frames[0].part).toEqual(frames[1].part)
  expect(JSON.stringify(frames)).not.toContain(photo.file)
  const progress = { type: 'phone.progress', id: next.ids[0], status: 'uploading' } as const
  await next.advance({ ...progress, received: 3 })
  expect(frames.at(-1)?.part).toEqual({ kind: 'chunk', offset: 3, data: Buffer.from('defg').toString('base64') })
  await next.advance({ ...progress, received: 7 })
  expect(frames.at(-1)?.part).toEqual({ kind: 'finish', sha256: createHash('sha256').update('abcdefg').digest('base64') })
})
