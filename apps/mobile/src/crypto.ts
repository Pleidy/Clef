import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { hmac } from '@noble/hashes/hmac.js'
import { equalBytes } from '@noble/ciphers/utils.js'
import { fromByteArray, toByteArray } from 'base64-js'
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate'
import {
  _unstable_crypto_kdf_hkdf_sha256_expand as expand,
  _unstable_crypto_kdf_hkdf_sha256_extract as extract,
  crypto_box_keypair, randombytes_buf,
} from 'react-native-libsodium'

const wire = ['com.clef.next.wire', 1] as const
const json = (value: unknown) => strToU8(JSON.stringify(value))
export const b64 = fromByteArray
export const randomId = () => b64(randombytes_buf(18)).replaceAll('+', '-').replaceAll('/', '_')
export function bytes(value: unknown, length?: number) {
  if (typeof value !== 'string') throw Error('无效编码')
  const data = toByteArray(value)
  if (b64(data) !== value || (length && data.length !== length)) throw Error('无效字节')
  return data
}
const word = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, 4).getUint32(0)

export function frame(value: unknown, gzip = false) {
  const data = json(value)
  const body = gzip ? gzipSync(data) : data
  const out = new Uint8Array(4 + body.length)
  new DataView(out.buffer).setUint32(0, body.length + (gzip ? 0x80000000 : 0))
  out.set(body, 4)
  return out
}

function decode(data: Uint8Array) {
  const length = word(data)
  if ((length & 0x7fffffff) !== data.length - 4) throw Error('帧长度错误')
  const body = data.subarray(4)
  return JSON.parse(strFromU8(length >= 0x80000000 ? gunzipSync(body) : body))
}

// One binary WebSocket message contains at most 1028 bytes. Keep slices until complete.
export function reader(consume: (value: unknown) => void) {
  let size = 0, pending = 0
  let parts: Uint8Array[] = []
  const header = new Uint8Array(4)
  return (data: Uint8Array, ready: boolean) => {
    while (data.length) {
      if (size < 4) {
        const n = Math.min(data.length, 4 - size)
        header.set(data.subarray(0, n), size)
        data = data.subarray(n)
        size += n
        if (size < 4) return
        pending = word(header)
        if (!pending || pending > (ready ? 0x7fffffff : 1024)) throw Error('帧长度错误')
      }
      const part = data.subarray(0, pending)
      parts.push(part)
      size += part.length
      pending -= part.length
      data = data.subarray(part.length)
      if (pending) return
      const body = new Uint8Array(size - 4)
      let offset = 0
      for (const part of parts) { body.set(part, offset); offset += part.length }
      parts = []
      size = 0
      consume(JSON.parse(strFromU8(body)))
    }
  }
}

function cipher(key: Uint8Array, role: 'phone' | 'mac', seq: number) {
  const nonce = new Uint8Array(12)
  const view = new DataView(nonce.buffer)
  view.setUint32(4, Math.floor(seq / 2 ** 32))
  view.setUint32(8, seq)
  return chacha20poly1305(key, nonce, json([...wire, role, String(seq)]))
}

export class InvalidComputerProof extends Error {}

// The native binding exposes X25519 key generation and HKDF, but only XChaCha AEAD.
// Wire v1 uses raw X25519 and IETF ChaCha (96-bit nonce).
export function handshake(host: string, deviceId: string, salt: Uint8Array, pair: boolean,
  ephemeral = crypto_box_keypair(), random = pair ? randombytes_buf(32) : undefined) {
  const reveal = random ? b64(random) : null
  const offer = ['connect', ...wire, 1, host, deviceId, b64(ephemeral.publicKey), random ? b64(sha256(random)) : null]
  function accept(answer: unknown) {
    if (!Array.isArray(answer) || answer.length !== 5 || answer[0] !== 'accept'
      || answer[1] !== wire[0] || answer[2] !== wire[1]) throw Error('握手不兼容')
    const transcript = b64(sha256(json([offer, answer.slice(0, 4)])))
    const shared = x25519.getSharedSecret(ephemeral.privateKey, bytes(answer[3], 32))
    ephemeral.privateKey.fill(0)
    const prk = extract(shared, salt)
    shared.fill(0)
    const derive = (role: string, purpose = 'traffic') =>
      expand(prk, JSON.stringify([...wire, role, purpose, transcript]), 32)
    const proof = hmac(sha256, derive('mac', 'proof'), strToU8(transcript))
    if (!equalBytes(proof, bytes(answer[4], 32))) throw new InvalidComputerProof('电脑证明无效')
    const tx = derive('phone'), rx = derive('mac')
    prk.fill(0)
    let sent = 0, received = 0
    const code = String(word(sha256(json([...wire, 'check', transcript, reveal]))) % 1_000_000).padStart(6, '0')
    return {
      code, reveal, transcript,
      receipt: (key: Uint8Array) => b64(hmac(sha256, key, json([...wire, 'saved', transcript]))),
      seal(message: unknown, gzip = false) {
        const seq = sent++
        const data = cipher(tx, 'phone', seq).encrypt(frame(message, gzip))
        return ['sealed', String(seq), b64(data)]
      },
      open(value: unknown) {
        if (!Array.isArray(value) || value.length !== 3 || value[0] !== 'sealed'
          || value[1] !== String(received)) throw Error('帧序号错误')
        const raw = cipher(rx, 'mac', received).decrypt(bytes(value[2]))
        received++
        return decode(raw)
      },
      destroy() { tx.fill(0); rx.fill(0) },
    }
  }
  return { offer, accept }
}
