import { createZstdDecompress } from 'node:zlib'
import { createHash } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'

// The engine creates an unguessable UUID directory per upload. Never accept a path from the page.
export const attachmentRef = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/(?!\.{1,2}$)[^/\\\p{Cc}]+$/iu
export async function previewImage(root: string, ref: string, original: boolean, digest?: string) {
  if (!attachmentRef.test(ref)) throw Error('invalid-attachment')
  return readImage(join(await realpath(root), ref), original, digest)
}

const thumbnails = new Map<string,string>()
let pending = Promise.resolve()
export function previewToolImage(key: string, original: boolean, load: () => Promise<string>) {
  const work = pending.then(async () => {
    const cached = !original && thumbnails.get(key)
    if (cached) return cached
    await new Promise<void>(resolve=>setImmediate(resolve))
    const src = await load()
    if (!original) {
      thumbnails.set(key,src)
      if (thumbnails.size > 64) thumbnails.delete(thumbnails.keys().next().value!)
    }
    return src
  })
  pending = work.then(() => {}, () => {})
  return work
}

// Only the engine supplies transcript ranges. The renderer can request a known image ID.
const ranges = new Map<string,[string,number,number,number]>()
export function registerToolImage(nativeId:string, image:{file:string;name:string}) {
  const id=createHash('sha256').update(nativeId).update(image.file).digest('hex')
  ranges.set(id,JSON.parse(image.file))
  if (ranges.size > 4096) ranges.delete(ranges.keys().next().value!)
  image.file=id
}

export function brainFor(brainRoot:string,id:string) {
  return existsSync(join(brainRoot,id)) ? brainRoot : join(brainRoot,'../../antigravity-cli/brain')
}
export async function previewExternalImage(brainRoot: string, nativeId: string, file: string, original: boolean) {
  const range=ranges.get(file)
  if (range) return previewToolImage(file,original,async()=>{
    const [path,ino,position,size]=range
    await using fd=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW)
    if ((await fd.stat()).ino!==ino) throw Error('attachment-mismatch')
    const data=Buffer.alloc(size)
    if(path.endsWith('.zst')){
      const input=fd.createReadStream({autoClose:false})
      const stream=input.pipe(createZstdDecompress())
      input.on('error',error=>stream.destroy(error))
      let offset=0
      try {
        for await(const chunk of stream){
          if(offset+chunk.length>position)chunk.copy(data,Math.max(0,offset-position),Math.max(0,position-offset))
          offset+=chunk.length
          if(offset>=position+size)break
        }
      }finally{input.destroy()}
    }else await fd.read(data,0,size,position)
    return previewBuffer(Buffer.from(data.toString('ascii'),'base64'),original)
  })
  if (!attachmentRef.test(nativeId + '/' + file) || file.includes('..')) throw Error('invalid-attachment')
  return readImage(join(await realpath(brainFor(brainRoot,nativeId)), nativeId, '.user_uploaded', file), original)
}

async function readImage(path: string, original: boolean, digest?: string) {
  if (await realpath(path) !== path) throw Error('invalid-attachment')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 24 * 1024 * 1024) throw Error('invalid-attachment')
    const buffer = await file.readFile()
    if (digest && createHash('sha256').update(buffer).digest('hex') !== digest) throw Error('attachment-mismatch')
    return await previewBuffer(buffer,original)
  } finally { await file.close() }
}

export async function previewBuffer(buffer:Buffer,original:boolean,type=imageType(buffer), limit=260) {
  if (!type) throw Error('unsupported-image')
  if (!original) {
    const { nativeImage } = await import('electron')
    const img = nativeImage.createFromBuffer(buffer)
    const { width, height } = img.getSize()
    if (!img.isEmpty() && Math.max(width, height) > limit)
      return img.resize(width > height ? { width: limit } : { height: limit }).toDataURL()
  }
  return 'data:image/' + type + ';base64,' + buffer.toString('base64')
}

export function imageType(buffer: Buffer) {
  return buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'png'
    : buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255 ? 'jpeg'
    : buffer.toString('ascii', 0, 3) === 'GIF' ? 'gif'
    : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : undefined
}
