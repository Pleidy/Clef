import { Directory, File, FileMode, Paths } from 'expo-file-system'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { PhoneActivity } from '@clef/contracts'
import type { Client } from './client'
import { bytes } from './crypto'

export type Asset = PhoneActivity['assets'][number]
type Entry = { id: string; size: number; directory: Directory; name: string }
type Job = { subscription: string; result: Promise<string>; listeners: Set<(n: number) => void> }
const jobs = new Map<string, Job>()
const digest = (input: string) => bytesToHex(sha256(utf8ToBytes(input)))
const folder = (device: string) => new Directory(Paths.cache, 'clef-media-' + digest(device))
const budget = 128 * 1024 * 1024
const lifetime = 7 * 86400000
export function clearAttachments(device: string) {
  const dir = folder(device)
  if (dir.exists) dir.delete()
}

export function entry(device: string, turn: string, index: number, asset: Asset, preview = false): Entry {
  const small = preview && asset.image?.preview
  // Older engines have no revision. Generated outputs and UUID uploads are
  // immutable. Never reuse a mutable workspace file on name and size alone.
  const immutable = (!asset.input && asset.name === '生成图片.png') ||
    (asset.input && /^[a-f0-9-]{36}\.[a-z0-9]+$/i.test(asset.name))
  const version = asset.revision ?? (immutable ? [turn, index, asset.input] : asset.id)
  const key = digest(JSON.stringify([version, asset.size, asset.name, small ? small.size : 0]))
  const name = small ? 'preview.jpg' : asset.name.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(-56)
  return { id: small ? small.id : asset.id, size: small ? small.size : asset.size, directory: folder(device), name: key + '-' + name }
}

export function cacheUpload(device: string, file: File, asset: Asset) {
  const item = entry(device, '', 0, asset)
  item.directory.create({ idempotent: true })
  file.moveSync(new File(item.directory, item.name), { overwrite: true })
  trim(item.directory, item.name)
}

function fresh(file: File) {
  return file.exists && (file.modificationTime ?? 0) >= Date.now() - lifetime
}
export function cached(item: Entry) {
  const file = new File(item.directory, item.name)
  return fresh(file) && file.size === item.size ? file.uri : undefined
}
export function discard(item: Entry) {
  const file = new File(item.directory, item.name)
  if (file.exists) file.delete()
}
function trim(dir: Directory, keep: string) {
  const entries = dir.list().filter((f): f is File => f instanceof File)
    .map(file => ({ file, time: file.modificationTime ?? 0, size: file.size }))
    .sort((a, b) => b.time - a.time)
  let total = 0
  for (const { file, time, size } of entries) {
    total += size
    if (file.name === keep || jobs.has(file.uri.replace(/\.part$/, ''))) continue
    if (total > budget || time < Date.now() - lifetime) file.delete()
  }
}

let running = 0
const queue: (() => void)[] = []
async function transfer(client: Client, subscription: string, item: Entry, notify: (n: number) => void) {
  // The gallery reads the current picture and both neighbouring originals.
  if (running >= 3) await new Promise<void>(resolve => queue.push(resolve))
  else running++
  try {
    if (!client.subscribed(subscription)) throw Error('会话已切换')
    const { directory, name, size } = item
    directory.create({ idempotent: true })
    const part = new File(directory, name + '.part')
    if (!fresh(part) || part.size >= size) part.writeSync(new Uint8Array(0))
    let offset = part.size
    let last = 0
    const handle = part.open(FileMode.ReadWrite)
    try {
      handle.offset = offset
      await client.download(subscription, item.id, size, offset, (encoded, length) => {
        const data = bytes(encoded, length)
        handle.writeBytesSync(data)
        offset += length
        const now = Date.now()
        if (now - last >= 150) {
          notify(Math.floor(100 * offset / size))
          last = now
        }
      })
    } finally { handle.close() }
    if (offset !== size || part.size !== size || !client.subscribed(subscription)) throw Error('附件不完整')
    discard(item)
    const final = new File(directory, name)
    part.moveSync(final)
    try { trim(directory, name) } catch { /* the OS may evict cache files concurrently */ }
    return final.uri
  } finally {
    const resume = queue.shift()
    if (resume) resume()
    else running--
  }
}

export async function fetchAttachment(client: Client, subscription: string, item: Entry, listener: (n: number) => void): Promise<string> {
  const hit = cached(item)
  if (hit) return hit
  const key = new File(item.directory, item.name).uri
  let job = jobs.get(key)
  if (job && job.subscription !== subscription) {
    await job.result.catch(() => {})
    if (!client.subscribed(subscription)) throw Error('会话已切换')
    return fetchAttachment(client, subscription, item, listener)
  }
  if (!job) {
    const listeners = new Set<(n: number) => void>()
    const result = transfer(client, subscription, item, n => listeners.forEach(fn => fn(n)))
      .finally(() => jobs.delete(key))
    job = { subscription, listeners, result }
    jobs.set(key, job)
  }
  job.listeners.add(listener)
  try { return await job.result } finally { job.listeners.delete(listener) }
}

export type Picture = {name:string,path?:string,ratio?:number,manual?:boolean,load(small?:boolean,progress?:(n:number)=>void):Promise<string>,invalidate?(small:boolean):void}
export function remotePicture(client:Client,session:string,path:string,uploaded=false,asset?:Asset):Picture {
  const assets=new Map<boolean,Asset>()
  if(asset)assets.set(false,asset)
  let connection=client.device
  const cachedEntry=(value:Asset,small:boolean)=>entry(client.mediaKey,session,0,value,small)
  return {path,name:path.split('/').at(-1)!,
    invalidate(small){
      const value=assets.get(small)
      if(value)discard(cachedEntry(value,small))
      assets.delete(small)
    },
    async load(small=false,progress=()=>{}){
      try {
        if(connection!==client.device){
          connection=client.device
          assets.clear()
        }
        let value=assets.get(small)
        if(!value){
          value=(await client.tool({kind:'preview',session,path,uploaded:uploaded || /^[a-f0-9]{64}\.\w+$/.test(path)},small)).asset
          assets.set(small,value!)
        }
        return await fetchAttachment(client,'preview',cachedEntry(value!,small),progress)
      } catch(error){
        assets.delete(small)
        throw error
      }
    }}
}
