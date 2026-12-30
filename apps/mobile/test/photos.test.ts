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
  expect(close).toHaveBeenCalledTimes(1)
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

it('pipelines sequential blocks and retries just the failed file with a fresh handle', async () => {
  await ready
  const p = {file:'local',name:'源码.ts',extension:'ts',size:49152*10}
  const frames: Upload[] = []
  const t = new Transfer([p,p], {open:()=>({readBytes:async n=>new Uint8Array(n), close(){}}),remove(){}}, f=>frames.push(f),true,true)
  t.begin()
  expect(frames[0].part).toMatchObject({name:p.name})
  const [first,second] = t.ids
  const progress = {type:'phone.progress',id:second,received:0,status:'uploading'} as const
  await t.advance({...progress,id:first,status:'ready'})
  await t.advance(progress)
  expect(frames.slice(2).map(f=>f.part.kind==='chunk' && f.part.offset)).toEqual(Array.from({length:8},(_,i)=>i*49152))
  await expect(t.advance({...progress,status:'failed',reason:'电脑无法写入文件'})).rejects.toThrow('电脑无法写入文件')
  t.retry(false)
  expect(t.ids[0]).toBe(first)
  expect(t.ids[1]).not.toBe(second)
  expect(frames.at(-1)?.part.kind).toBe('begin')
  t.cancel()
})

it('shows acknowledged bytes for just the active photo, resetting after retry and completion',async()=>{
  await ready
  const files={open:()=>({readBytes:async(n:number)=>new Uint8Array(n),close(){}}),remove(){}}
  const t=new Transfer([{file:'first',extension:'jpg',size:100},{file:'second',extension:'png',size:25}],files,()=>{})
  const progress={type:'phone.progress',id:t.ids[0],received:0,status:'uploading'} as const
  t.begin()
  expect(t.currentPercent).toBe(0)
  await t.advance({...progress,received:64})
  expect(t.currentPercent).toBe(64)
  await t.advance({...progress,status:'ready',received:100})
  expect(t.currentPercent).toBe(0)
  await t.advance({...progress,id:t.ids[1],received:10})
  expect(t.currentPercent).toBe(40)
  t.retry(false)
  expect(t.currentPercent).toBe(0)
  await t.advance({...progress,id:t.ids[1],received:25})
  expect(t.currentPercent).toBe(100)
  expect(await t.advance({...progress,id:t.ids[1],received:25,status:'ready'})).toBe(true)
  expect(t.current).toBeUndefined()
})
