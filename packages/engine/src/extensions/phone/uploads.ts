import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { PhoneFrame, Upload } from '@clef/contracts'

type Photo = { key?: string, path: string, size: number, received: number, hash: ReturnType<typeof createHash>, revision?: string }
type Progress = Extract<PhoneFrame, { type: 'phone.progress' }>

function filename(name: string, extension: string) {
  const leaf = name.split(/[\\/]/).pop()!.replace(/\p{Cc}/gu, '').trim().replace(/^\.+/, '')
  if (!leaf) return '文件.' + extension
  const suffix = extname(leaf)
  const tail = suffix.length <= 13 ? suffix : ''
  let stem = ''
  for (const c of leaf.slice(0, leaf.length - tail.length)) {
    if (Buffer.byteLength(stem + c + tail) > 240) break
    stem += c
  }
  return stem + tail
}

const revisions = new Map<string, string>()
export function inputKey(path: string, meta: import('node:fs').Stats) {
  return JSON.stringify([path, meta.dev, meta.ino, meta.size, meta.mtimeMs, meta.ctimeMs])
}
export async function inputRevision(key: string, size: number, read: (offset: number, length: number) => Promise<Buffer>) {
  const known = revisions.get(key)
  if (known) return known
  const hash = createHash('sha256')
  for (let i = 0; i < size; i += 1024 * 1024) hash.update(await read(i, Math.min(size - i, 1024 * 1024)))
  const revision = hash.digest('hex')
  revisions.set(key, revision)
  return revision
}

const paused = new Map<string, { photo: Photo, timer: NodeJS.Timeout }>()
function take(key: string) {
  const saved = paused.get(key)
  if (saved) {
    clearTimeout(saved.timer)
    paused.delete(key)
    return saved.photo
  }
}
function discard(photo: Photo) {
  return rm(dirname(photo.path), { recursive: true, force: true })
}
function expire(key: string) {
  const photo = take(key)
  if (photo) void discard(photo).catch(() => {})
}
function suspend(photo: Photo) {
  const key = photo.key!
  expire(key)
  while (paused.size >= 32) expire(paused.keys().next().value!)
  const timer = setTimeout(() => expire(key), 15 * 60 * 1000)
  timer.unref()
  paused.set(key, { photo, timer })
}

export async function closeUploads(directory:string) {
  for(const [key,item] of paused){
    if(JSON.parse(key)[0]!==directory)continue
    clearTimeout(item.timer)
    paused.delete(key)
    await discard(item.photo)
  }
}

export function uploads(directory: string, pairing?: { deviceId: string, generation: number }) {
  const owner = pairing && [directory, pairing.deviceId, pairing.generation]
  const photos = new Map<string, Photo>()
  async function remove(id: string) {
    const photo = photos.get(id)
    if (photo) {
      photos.delete(id)
      await discard(photo)
    }
  }
  async function receive({ id, part }: Upload): Promise<Progress> {
    const progress = (status: Progress['status'], reason?: string): Progress => {
      const photo = photos.get(id)
      return { type: 'phone.progress', id, status, received: photo?.received ?? 0, reason,
        ...(photo?.revision && { revision: photo.revision, name: basename(photo.path) }) }
    }
    const photo = photos.get(id)
    if (part.kind === 'cancel') {
      await remove(id)
      return progress('cancelled')
    }
    if (part.kind === 'begin' && !photo) {
      if (!part.size) return progress('failed', '文件为空')
      if (part.size > 32 * 1024 * 1024) return progress('failed', '超过 32 MB')
      if (photos.size >= 64) return progress('failed', '同时上传的附件已达 64 个，请稍后重试')
      const key = owner && part.resumeId ? JSON.stringify([...owner, part.resumeId, part.extension, part.size, part.name]) : undefined
      const saved = key && take(key)
      if (saved) {
        photos.set(id, saved)
        return progress(saved.revision ? 'ready' : 'uploading')
      }
      const dir = join(directory, 'attachments', randomUUID())
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const path = join(dir, filename(part.name ?? '', part.extension))
      photos.set(id, { key, path, received: 0, size: part.size, hash: createHash('sha256') })
      await writeFile(path, '', { flag: 'wx', mode: 0o600 })
      return progress('uploading')
    }
    if (photo && !photo.revision) {
      if (part.kind === 'chunk' && photo.received === part.offset) {
        const bytes = Buffer.from(part.data, 'base64')
        if (photo.received + bytes.length <= photo.size) {
          await appendFile(photo.path, bytes)
          photo.hash.update(bytes)
          photo.received += bytes.length
          return progress('uploading')
        }
      }
      if (part.kind === 'finish' && photo.received === photo.size) {
        const digest = photo.hash.digest()
        if (digest.toString('base64') === part.sha256) {
          const meta = await stat(photo.path)
          photo.revision = digest.toString('hex')
          revisions.set(inputKey(await realpath(photo.path), meta), photo.revision)
          return progress('ready')
        }
      }
    }
    await remove(id)
    return progress('failed', '文件传输不完整')
  }
  return {
    receive,
    paths(ids: string[]) {
      const paths = ids.map(id => photos.get(id)).filter(p => p?.revision).map(p => p!.path)
      return paths.length === ids.length ? paths : undefined
    },
    retain(ids: string[]) { for (const id of ids) photos.delete(id) },
    async close(keep = false) {
      for (const [id, photo] of photos) {
        if (keep && photo.key && photo.received) {
          photos.delete(id)
          suspend(photo)
        } else await remove(id)
      }
    },
  }
}
