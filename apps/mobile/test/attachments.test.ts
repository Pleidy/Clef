import { describe, expect, it, vi } from 'vitest'
import type { Client } from '../src/client'
import { mediaBytes, touchMedia, trimMedia } from '../src/cache'
import { Downloads } from '../src/downloads'
import { File, Directory, Paths } from 'expo-file-system'
import { remotePicture, cacheUpload, cached, clearAttachments, entry, fetchAttachment, type Asset } from '../src/attachments'

vi.mock('../src/crypto', () => ({
  bytes(data: string, length: number) {
    const b = Uint8Array.from(atob(data), c => c.charCodeAt(0))
    if (b.length !== length) throw Error('truncated')
    return b
  },
}))
vi.mock('expo-file-system', () => {
  const files = new Map<string, number>()
  class Directory {
    uri: string
    exists = true
    constructor(base: string, name: string) { this.uri = base + '/' + name }
    create() {}
    list() {
      return [...files.keys()].filter(path=>path.startsWith(this.uri+'/')).map(path=>new File(this,path.split('/').at(-1)!))
    }
    delete() { for (const key of files.keys()) if (key.startsWith(this.uri + '/')) files.delete(key) }
  }
  class File {
    uri: string
    constructor(dir: Directory, name: string) { this.uri = dir.uri + '/' + name }
    get exists() { return files.has(this.uri) }
    get size() { return files.get(this.uri) ?? 0 }
    get modificationTime() { return Date.now()-1000 }
    get name(){ return this.uri.split('/').at(-1) }
    delete() { files.delete(this.uri) }
    moveSync(dest: File) { files.set(dest.uri, this.size); this.delete() }
    writeSync() { files.set(this.uri, 0) }
    open() {
      return { offset: 0, writeBytesSync: (data: Uint8Array) => files.set(this.uri, this.size + data.length), close() {} }
    }
  }
  return { Directory, File, FileMode: { ReadWrite: 'rw' }, Paths: { cache: '/cache' } }
})

const base: Asset = { id: 'cap1', input: false, size: 5, name: 'test.pdf', revision: 'c'.repeat(64) }
const item = (asset: Asset, device = 'mac') => entry(device, 'turn', 0, asset)
describe('attachment reuse', () => {
  it('shares concurrent downloads, reuses finished files across subscriptions, and isolates revisions and devices', async () => {
    const download = vi.fn(async (_s, _id, _size, _offset, write) => { write(btoa('hello'), 5) })
    const client = { subscribed: () => true, download } as unknown as Client
    const read = (sub: string, a: Asset) => fetchAttachment(client, sub, item(a), () => {})
    const first = await Promise.all([read('a', base), read('a', base)])
    expect(await read('b', { ...base, id: 'cap2' })).toEqual(first[0])
    expect(download).toHaveBeenCalledTimes(1)
    expect(cached(item(base, 'other'))).toBeUndefined()
    expect(cached(item({ ...base, revision: 'd'.repeat(64) }))).toBeUndefined()
    clearAttachments('mac')
    expect(cached(item(base))).toBeUndefined()
  })
  it('resumes an interrupted image without presenting partial bytes as complete', async () => {
    const a = { ...base, name: '生成图片.png', image: { width: 2, height: 3, preview: { id: 'small', size: 2 } } }
    const download = vi.fn(async (_s, _id, _size, offset, write) => {
      if (!offset) { write(btoa('he'), 2); throw Error('offline') }
      write(btoa('llo'), 3)
    })
    const client = { subscribed: () => true, download } as unknown as Client
    await expect(fetchAttachment(client, 'first', item(a), () => {})).rejects.toThrow('offline')
    expect(cached(item(a))).toBeUndefined()
    await fetchAttachment(client, 'next', item({ ...a, id: 'fresh' }), () => {})
    expect(download.mock.calls[1].slice(0, 4)).toEqual(['next', 'fresh', 5, 2])
    expect(cached(item(a))).toBeTruthy()
    expect(cached(entry('mac', 'turn', 0, a, true))).toBeUndefined()
    clearAttachments('mac')
  })
  it('does not confuse same-sized older workspace files with immutable generated output', () => {
    const a = { ...base, revision: undefined }
    expect(item(a).name).not.toBe(item({ ...a, id: 'other' }).name)
    const generated = { ...a, name: '生成图片.png' }
    expect(item(generated).name).toBe(item({ ...generated, id: 'other' }).name)
  })
})
it('receives three chunks out of order, writes in order, and stops on a switch', async () => {
  const downloads = new Downloads()
  const block = 49152
  const received: number[] = [], requests: number[] = []
  const send = ({ offset }: { offset: number }) => !!requests.push(offset)
  const receive = (n: number) => downloads.receive({ type: 'phone.chunk', subscriptionId: 's',
    id: 'id', offset: n * block, data: String(n), done: n === 3 })
  const read = () => downloads.read('s', 'id', 3 * block + 8, 0, send, data => received.push(Number(data)))
  const first = read()
  expect(requests).toEqual([0, block, block * 2])
  receive(2); receive(1)
  expect(received).toEqual([])
  receive(0); receive(3)
  await first
  expect(received).toEqual([0, 1, 2, 3])
  const second = read()
  downloads.cancel()
  await expect(second).rejects.toThrow('中断')
})

it('moves confirmed originals into the download cache keyed by the verified content revision', async () => {
  const file = new File(new Directory(Paths.cache,'draft'),'photo.jpg')
  file.writeSync(new Uint8Array())
  file.open().writeBytesSync(new Uint8Array(5))
  const asset = {...base,input:true,name:'照片.jpg'}
  cacheUpload('phone',file,asset)
  expect(file.exists).toBe(false)
  const download = vi.fn()
  const target = entry('phone','turn',1,{...asset,id:'new-handle'})
  expect(await fetchAttachment({download} as unknown as Client,'sub',target,()=>{})).toBe(cached(target))
  expect(download).not.toHaveBeenCalled()
})

it('renews an inline image handle after a failed download and on reconnect for the original',async()=>{
  const tool=vi.fn()
  const download=vi.fn(async (_s,id,_size,_offset,write)=>{
    if(id==='stale')throw Error('断开')
    write(btoa('hello'),5)
  })
  const device={deviceId:'photo'}
  const client={current:device,mediaKey:device.deviceId,device,tool,download,subscribed:()=>true}
  for(const id of ['stale','ok','original','new'])tool.mockResolvedValueOnce({asset:{...base,id,name:'x.png',revision:id==='new'?'d'.repeat(64):base.revision,
    image:{width:1,height:1,preview:{size:5,id:id==='stale'?id:'small'}}}})
  const path='f'.repeat(64)+'.png'
  const picture=remotePicture(client as unknown as Client,'s',path)
  await expect(picture.load(true)).rejects.toThrow('断开')
  await picture.load(true)
  await picture.load()
  expect(tool).toHaveBeenCalledWith({kind:'preview',path,session:'s',uploaded:true},true)
  expect(tool).toHaveBeenLastCalledWith({kind:'preview',path,session:'s',uploaded:true},false)
  client.device={...device}
  await picture.load()
  expect(download.mock.calls.map(c=>c[1])).toEqual(['stale','small','original','new'])
})

it('starts both neighbouring originals while the current gallery image is still downloading',async()=>{
  const gate=Promise.withResolvers<void>()
  const download=vi.fn(async(_s,_id,_size,_offset,write)=>{
    await gate.promise
    write(btoa('hello'),5)
  })
  const client={subscribed:()=>true,download} as unknown as Client
  const reads=['current','left','right'].map(id=>fetchAttachment(client,'s',
    item({...base,id,name:id+'.png'}),()=>{}))
  const started=download.mock.calls.length
  gate.resolve()
  await Promise.all(reads)
  expect(started).toBe(3)
})

it('counts offline media bytes and evicts the least recently used file first',()=>{
  const dir=new Directory(Paths.cache,'lru')
  const cold=new File(dir,'cold')
  const hot=new File(dir,'hot')
  for(const file of [cold,hot])file.open().writeBytesSync(new Uint8Array(4))
  touchMedia(hot)
  expect(mediaBytes(dir)).toBe(8)
  trimMedia(dir,4,0,()=>false)
  expect(cold.exists).toBe(false)
  expect(hot.exists).toBe(true)
  expect(mediaBytes(dir)).toBe(4)
})
