import { gunzipSync, gzipSync } from 'node:zlib'
import type { Json } from './ports.ts'

export const HANDSHAKE_BYTES = 1024
export const MAX_BYTES = 0x7fffffff
const GZIP = 0x80000000
const utf8 = new TextDecoder('utf-8', { fatal: true })

function checkSize(size: number, limit: number) {
  if (size === 0 || size > limit || size > MAX_BYTES) throw new Error('Invalid frame length')
}

export function encodeFrame(message: Json, limit = MAX_BYTES, gzip = false): Buffer {
  const json = Buffer.from(JSON.stringify(message))
  checkSize(json.length, limit)
  const body = gzip ? gzipSync(json) : json
  checkSize(body.length, limit)
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length + (gzip ? GZIP : 0))
  return Buffer.concat([header, body])
}

function parse(body: Buffer, compressed: boolean, limit: number): Json {
  const json = compressed ? gunzipSync(body, { maxOutputLength: limit }) : body
  return JSON.parse(utf8.decode(json))
}

export function decodeFrame(frame: Buffer, limit = MAX_BYTES): Json {
  const word = frame.readUInt32BE()
  const size = word & MAX_BYTES
  checkSize(size, limit)
  if (size !== frame.length - 4) throw new Error('Incomplete or trailing frame')
  return parse(frame.subarray(4), word >= GZIP, limit)
}

// Check the prefix before retaining a body. Never allocate the announced size up front.
export class FrameReader {
  private header = Buffer.alloc(4)
  private offset = 0
  private parts: Buffer[] = []
  private remaining = 0
  private compressed = false
  limit = HANDSHAKE_BYTES
  allowGzip = false;

  *read(chunk: Buffer): Generator<Json> {
    while (chunk.length) {
      if (this.offset < 4) {
        const n = chunk.copy(this.header, this.offset, 0, 4 - this.offset)
        this.offset += n
        chunk = chunk.subarray(n)
        if (this.offset < 4) return
        const word = this.header.readUInt32BE()
        this.remaining = word & MAX_BYTES
        checkSize(this.remaining, this.limit)
        this.compressed = word >= GZIP
        if (this.compressed && !this.allowGzip) throw new Error('Unexpected gzip')
      }
      const n = Math.min(this.remaining, chunk.length)
      if (n) this.parts.push(chunk.subarray(0, n))
      this.remaining -= n
      chunk = chunk.subarray(n)
      if (this.remaining) return

      const body = this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts)
      this.parts = []
      this.offset = 0
      yield parse(body, this.compressed, this.limit)
    }
  }
}
