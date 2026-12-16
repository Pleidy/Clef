import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'

// The engine creates an unguessable UUID directory per upload. Never accept a path from the page.
export const attachmentRef = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/(?!\.{1,2}$)[^/\\\p{Cc}]+$/iu
export async function previewImage(root: string, ref: string, original: boolean, digest?: string) {
  if (!attachmentRef.test(ref)) throw Error('invalid-attachment')
  return readImage(join(await realpath(root), ref), original, digest)
}

export async function previewExternalImage(brainRoot: string, nativeId: string, file: string, original: boolean) {
  if (!attachmentRef.test(nativeId + '/' + file) || file.includes('..')) throw Error('invalid-attachment')
  return readImage(join(await realpath(brainRoot), nativeId, '.user_uploaded', file), original)
}

async function readImage(path: string, original: boolean, digest?: string) {
  if (await realpath(path) !== path) throw Error('invalid-attachment')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 24 * 1024 * 1024) throw Error('invalid-attachment')
    const buffer = await file.readFile()
    if (digest && createHash('sha256').update(buffer).digest('hex') !== digest) throw Error('attachment-mismatch')
    const type = imageType(buffer)
    if (!type) throw Error('unsupported-image')
    if (!original) {
      const { nativeImage } = await import('electron')
      const img = nativeImage.createFromBuffer(buffer)
      const { width, height } = img.getSize()
      if (!img.isEmpty() && Math.max(width, height) > 260)
        return img.resize(width > height ? { width: 260 } : { height: 260 }).toDataURL()
    }
    return 'data:image/' + type + ';base64,' + buffer.toString('base64')
  } finally { await file.close() }
}

export function imageType(buffer: Buffer) {
  return buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'png'
    : buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255 ? 'jpeg'
    : buffer.toString('ascii', 0, 3) === 'GIF' ? 'gif'
    : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : undefined
}
