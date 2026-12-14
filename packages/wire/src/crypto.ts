import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey,
  createPublicKey, diffieHellman, hkdfSync, randomBytes, timingSafeEqual,
  type KeyObject,
} from 'node:crypto'
import { decodeFrame, encodeFrame } from './frames.ts'
import type { Json } from './ports.ts'

export const PROTOCOL = 'com.clef.next.wire'
export const VERSION = 1
export type Role = 'mac' | 'phone'
export type Offer = ['connect', string, number, number, string, string, string, string | null]
export type Answer = ['accept', string, number, string]

export function bytes(value: Json | undefined, length?: number): Buffer {
  if (typeof value !== 'string') throw new Error('Expected base64')
  const raw = Buffer.from(value, 'base64')
  if (raw.toString('base64') !== value || (length !== undefined && raw.length !== length)) {
    throw new Error('Invalid binary field')
  }
  return raw
}

export function ephemeral(scalar: Buffer = randomBytes(32)) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), scalar]),
    type: 'pkcs8', format: 'der',
  })
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  return { privateKey, publicKey: publicKey.subarray(-32).toString('base64') }
}

export function agree(privateKey: KeyObject, remote: string): Buffer {
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), bytes(remote, 32)]),
    type: 'spki', format: 'der',
  })
  const shared = diffieHellman({ privateKey, publicKey })
  if (timingSafeEqual(shared, Buffer.alloc(32))) throw new Error('Invalid X25519 result')
  return shared
}

export function hash(input: Buffer | string): Buffer {
  return createHash('sha256').update(input).digest()
}

export function derive(shared: Buffer, salt: Uint8Array, offer: Offer, answer: Answer) {
  if (salt.length !== 32) throw new Error('Invalid pairing key length')
  const transcript = hash(JSON.stringify([offer, answer])).toString('base64')
  function expand(role: Role, purpose: string) {
    const info = JSON.stringify([PROTOCOL, VERSION, role, purpose, transcript])
    return Buffer.from(hkdfSync('sha256', shared, salt, info, 32))
  }
  const proofKey = expand('mac', 'proof')
  const proof = createHmac('sha256', proofKey).update(transcript).digest()
  proofKey.fill(0)
  return { mac: expand('mac', 'traffic'), phone: expand('phone', 'traffic'), transcript, proof }
}

export function verifyProof(expected: Buffer, received: Json | undefined) {
  if (!timingSafeEqual(expected, bytes(received, 32))) throw new Error('Invalid Mac proof')
}

export function checkCode(transcript: string, reveal: string): string {
  const digest = hash(JSON.stringify([PROTOCOL, VERSION, 'check', transcript, reveal]))
  return String(digest.readUInt32BE() % 1_000_000).padStart(6, '0')
}

export function receipt(key: Buffer, transcript: string): Buffer {
  return createHmac('sha256', key)
    .update(JSON.stringify([PROTOCOL, VERSION, 'saved', transcript])).digest()
}

export function nonce(seq: bigint): Buffer {
  const value = Buffer.alloc(12)
  value.writeBigUInt64BE(seq, 4)
  return value
}

export function aad(role: Role, seq: bigint): Buffer {
  return Buffer.from(JSON.stringify([PROTOCOL, VERSION, role, seq.toString()]))
}

export class Cipher {
  #tx = 0n
  #rx = 0n
  #closed = false
  readonly #peer: Role

  private role: Role
  private keys: ReturnType<typeof derive>

  constructor(role: Role, keys: ReturnType<typeof derive>) {
    this.role = role
    this.keys = keys
    this.#peer = role === 'phone' ? 'mac' : 'phone'
  }

  destroy() {
    this.#closed = true
    this.keys.mac.fill(0)
    this.keys.phone.fill(0)
  }

  seal(message: Json, limit: number, gzip = false): Json[] {
    if (this.#closed) throw new Error('Cipher closed')
    const plaintext = encodeFrame(message, limit, gzip)
    const seq = this.#tx++
    const cipher = createCipheriv('chacha20-poly1305', this.keys[this.role], nonce(seq), {
      authTagLength: 16,
    })
    cipher.setAAD(aad(this.role, seq), { plaintextLength: plaintext.length })
    const combined = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
    return ['sealed', seq.toString(), combined.toString('base64')]
  }

  open(message: Json, limit: number): Json {
    if (this.#closed) throw new Error('Cipher closed')
    try {
      const seq = this.#rx
      if (!Array.isArray(message) || message.length !== 3 || message[0] !== 'sealed'
        || message[1] !== seq.toString()) throw new Error('Unexpected sequence')
      const combined = bytes(message[2])
      if (combined.length < 16) throw new Error('Missing tag')
      const cipher = createDecipheriv('chacha20-poly1305', this.keys[this.#peer], nonce(seq), {
        authTagLength: 16,
      })
      cipher.setAAD(aad(this.#peer, seq), { plaintextLength: combined.length - 16 })
      cipher.setAuthTag(combined.subarray(-16))
      const plaintext = Buffer.concat([cipher.update(combined.subarray(0, -16)), cipher.final()])
      this.#rx++
      return decodeFrame(plaintext, limit)
    } catch (error) {
      this.destroy()
      throw error
    }
  }
}
