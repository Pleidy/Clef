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
const chunk = 49152

export class Transfer {
  readonly ids: string[]
  received = 0
  index = 0
  private stream?: Reader
  private hash = sha256.create()
  private cancelled = false
  private hashed = 0
  private pending = Promise.resolve<void | boolean>(undefined)
  private photos: Photo[]
  private files: Files
  private send: (frame: Upload) => void
  private resumable: boolean
  private named: boolean

  constructor(photos: Photo[], files: Files, send: (frame: Upload) => void, resumable = false, named = false) {
    this.resumable = resumable
    this.named = named
    this.files = files
    this.send = send
    this.photos = photos
    this.ids = photos.map(() => randomId())
  }
  get total() { return this.photos.reduce((n, p) => n + p.size, 0) }
  get current() { return this.photos[this.index] }
  get currentPercent() {
    if (!this.current?.size) return 0
    const completed = this.photos.slice(0, this.index).reduce((n, p) => n + p.size, 0)
    return Math.max(0, Math.min(100, Math.floor(100 * (this.received - completed) / this.current.size)))
  }
  private write(part: Upload['part']) {
    this.send({ type: 'phone.upload', id: this.ids[this.index], part })
  }
  begin() {
    const { file, size, extension, name } = this.current
    const resumeId = this.resumable ? bytesToHex(sha256(utf8ToBytes(file))) : undefined
    this.write({ kind: 'begin', size, extension, ...(resumeId && { resumeId }), ...(this.named && name && { name }) })
  }
  private reset() {
    this.stream?.close()
    this.stream = undefined
    this.hash = sha256.create()
    this.hashed = 0
  }
  retry(remove: boolean) {
    this.reset()
    this.pending = Promise.resolve()
    this.received = this.photos.slice(0, this.index).reduce((n,p)=>n+p.size,0)
    this.write({ kind: 'cancel' })
    if (remove) {
      this.photos.splice(this.index, 1)
      this.ids.splice(this.index, 1)
    } else this.ids[this.index] = randomId()
    if (!this.current) return true
    this.begin()
  }
  advance(progress: Progress) {
    return this.pending = this.pending.then(() => this.pump(progress))
  }
  private async pump(progress: Progress) {
    if (this.cancelled || progress.id !== this.ids[this.index]) return
    if (progress.status === 'failed') throw Error(progress.reason || '电脑未接收文件')
    if (progress.status === 'ready') {
      if (progress.revision) this.current.revision = progress.revision
      if (progress.name) this.current.name = progress.name
      this.reset()
      if (++this.index === this.photos.length) return true
      this.begin()
      return
    }
    const photo = this.current
    const offset = progress.received
    this.received = this.photos.slice(0, this.index).reduce((n, p) => n + p.size, offset)
    if (offset > photo.size) throw Error('上传进度异常')
    // Hash a resumed prefix locally, then keep eight chunks in flight.
    const end = Math.min(photo.size, offset + chunk * 8)
    while (this.hashed < end) {
      this.stream ??= this.files.open(photo)
      const start = this.hashed
      const data = await this.stream.readBytes(Math.min(chunk, (start < offset ? offset : end) - start))
      if (this.cancelled || progress.id !== this.ids[this.index]) return
      if (!data.length) throw Error('无法读取文件')
      this.hash.update(data)
      this.hashed += data.length
      if (start >= offset) this.write({ kind: 'chunk', offset: start, data: b64(data) })
    }
    if (offset === photo.size) this.write({ kind: 'finish', sha256: b64(this.hash.digest()) })
  }
  cancel(notify = true) {
    this.cancelled = true
    this.stream?.close()
    if (notify) for (const id of this.ids.slice(0, this.index + 1)) this.send({ type: 'phone.upload', id, part: { kind: 'cancel' } })
  }
}
