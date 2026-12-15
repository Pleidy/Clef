import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PhoneFrame, Upload } from '@clef/contracts'

type Photo = { key?: string, path: string, size: number, received: number, hash: ReturnType<typeof createHash>, ready: boolean }

// A transfer can be reclaimed during a short outage, but only by the same
// pairing generation. A fresh connection always has to negotiate a new handle.
const paused = new Map<string, { photo: Photo, timer: NodeJS.Timeout }>()
function take(key: string) {
  const saved = paused.get(key)
  if (saved) {
    clearTimeout(saved.timer)
    paused.delete(key)
    return saved.photo
  }
}
function expire(key: string) {
  const photo = take(key)
  if (photo) {
    try { unlinkSync(photo.path) } catch { /* a temporary file may already be gone */ }
  }
}
function suspend(photo: Photo) {
  const key = photo.key!
  expire(key)
  while (paused.size >= 32) expire(paused.keys().next().value!)
  const timer = setTimeout(() => expire(key), 15 * 60 * 1000)
  timer.unref()
  paused.set(key, { photo, timer })
}

export function uploads(directory: string, pairing?: { deviceId: string, generation: number }) {
  const owner = pairing && [directory, pairing.deviceId, pairing.generation]
  const photos = new Map<string, Photo>()
  function remove(id: string) {
    const photo = photos.get(id)
    if (photo) {
      photos.delete(id)
      rmSync(photo.path, { force: true })
    }
  }
  function receive({ id, part }: Upload): Extract<PhoneFrame, { type: 'phone.progress' }> {
    const progress = (status: 'uploading' | 'ready' | 'failed' | 'cancelled') =>
      ({ type: 'phone.progress' as const, id, status, received: photos.get(id)?.received ?? 0 })
    const photo = photos.get(id)
    if (part.kind === 'cancel') {
      remove(id)
      return progress('cancelled')
    }
    if (part.kind === 'begin' && !photo) {
      if (part.size > 32 * 1024 * 1024 || photos.size >= 12) return progress('failed')
      const key = owner && part.resumeId ? JSON.stringify([...owner, part.resumeId, part.extension, part.size]) : undefined
      const saved = key && take(key)
      if (saved) {
        photos.set(id, saved)
        return progress(saved.ready ? 'ready' : 'uploading')
      }
      const dir = join(directory, 'attachments')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const path = join(dir, randomUUID() + '.' + part.extension)
      writeFileSync(path, '', { flag: 'wx', mode: 0o600 })
      photos.set(id, { key, path, received: 0, size: part.size, hash: createHash('sha256'), ready: false })
      return progress('uploading')
    }
    if (photo && !photo.ready) {
      if (part.kind === 'chunk' && photo.received === part.offset) {
        const bytes = Buffer.from(part.data, 'base64')
        if (photo.received + bytes.length <= photo.size) {
          appendFileSync(photo.path, bytes)
          photo.hash.update(bytes)
          photo.received += bytes.length
          return progress('uploading')
        }
      }
      if (part.kind === 'finish' && photo.received === photo.size && photo.hash.digest('base64') === part.sha256) {
        photo.ready = true
        return progress('ready')
      }
    }
    remove(id)
    return progress('failed')
  }
  return {
    receive,
    paths(ids: string[]) {
      const paths = ids.map(id => photos.get(id)).filter(p => p?.ready).map(p => p!.path)
      return paths.length === ids.length ? paths : undefined
    },
    retain(ids: string[]) { for (const id of ids) photos.delete(id) },
    close(keep = false) {
      for (const [id, photo] of photos) {
        if (keep && photo.key && photo.received) {
          photos.delete(id)
          suspend(photo)
        } else remove(id)
      }
    },
  }
}
