import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { PhoneFrame, Upload } from '@clef/contracts'
import { b64, randomId } from './crypto'
import type { Photo } from './tasks'

type Reader = { readBytes(length: number): Promise<Uint8Array>, close(): void }
export type Files = {
  open(photo: Photo): Reader
  remove(photo: Photo): void
}
type Progress = Extract<PhoneFrame, { type: 'phone.progress' }>

export class Transfer {
  readonly ids: string[]
  readonly total: number
  received = 0
  private index = 0
  private stream?: Reader
  private hash = sha256.create()
  private photos: Photo[]
  private files: Files
  private send: (frame: Upload) => void
  private cancelled = false
  private resumable: boolean
  private hashed = 0

  constructor(photos: Photo[], files: Files, send: (frame: Upload) => void, resumable = false) {
    this.resumable = resumable
    this.files = files
    this.send = send
    this.photos = photos
    this.ids = photos.map(() => randomId())
    this.total = photos.reduce((n, p) => n + p.size, 0)
  }
  private write(part: Upload['part']) {
    this.send({ type: 'phone.upload', id: this.ids[this.index], part })
  }
  begin() {
    const { file, size, extension } = this.photos[this.index]
    const resumeId = this.resumable ? bytesToHex(sha256(utf8ToBytes(file))) : undefined
    this.write({ kind: 'begin', size, extension, ...(resumeId && { resumeId }) })
  }
  async advance(progress: Progress) {
    if (this.cancelled || progress.id !== this.ids[this.index]) return
    if (progress.status === 'failed') throw Error('照片上传失败')
    if (progress.status === 'ready') {
      this.stream?.close()
      this.stream = undefined
      this.hash = sha256.create()
      this.hashed = 0
      if (++this.index === this.photos.length) return true
      this.begin()
      return
    }
    const photo = this.photos[this.index]
    const offset = progress.received
    this.received = this.photos.slice(0, this.index).reduce((n, p) => n + p.size, offset)
    if (offset > photo.size || offset < this.hashed) throw Error('无效的上传进度')
    // Rebuild the digest from local bytes only. Never retransmit an acknowledged prefix.
    while (this.hashed < offset) {
      this.stream ??= this.files.open(photo)
      const prefix = await this.stream.readBytes(Math.min(49152, offset - this.hashed))
      if (this.cancelled) return
      if (!prefix.length) throw Error('无法恢复照片')
      this.hash.update(prefix)
      this.hashed += prefix.length
    }
    if (offset === photo.size) return this.write({ kind: 'finish', sha256: b64(this.hash.digest()) })
    this.stream ??= this.files.open(photo)
    const data = await this.stream.readBytes(Math.min(49152, photo.size - offset))
    if (this.cancelled) return
    if (!data.length) throw Error('无法读取照片')
    this.hash.update(data)
    this.hashed += data.length
    this.write({ kind: 'chunk', offset, data: b64(data) })
  }
  cancel(notify = true) {
    this.cancelled = true
    this.stream?.close()
    if (notify) for (const id of this.ids.slice(0, this.index + 1)) this.send({ type: 'phone.upload', id, part: { kind: 'cancel' } })
  }
}
