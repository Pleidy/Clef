import { describe, expect, it, vi } from 'vitest'
import type { Client } from '../src/client'
import { Downloads } from '../src/downloads'
import { cached, clearAttachments, entry, fetchAttachment, type Asset } from '../src/attachments'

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
    list() { return [] }
    delete() { for (const key of files.keys()) if (key.startsWith(this.uri + '/')) files.delete(key) }
  }
  class File {
    uri: string
    constructor(dir: Directory, name: string) { this.uri = dir.uri + '/' + name }
    get exists() { return files.has(this.uri) }
    get size() { return files.get(this.uri) ?? 0 }
    get modificationTime() { return Date.now() }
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
