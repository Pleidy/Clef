import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { bytesToHex, concatBytes, hexToBytes } from '@noble/ciphers/utils.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { toByteArray } from 'base64-js'
import { strToU8 } from 'fflate'
import { randombytes_buf } from 'react-native-libsodium'
import type { PhoneCredential } from '@clef/contracts'
import { b64 } from './crypto'

const proof = (key: Uint8Array, ...fields: string[]) =>
  hmac(sha256, key, strToU8(JSON.stringify(['clef-relay/v1', ...fields])))

// The relay sees an authenticated room and ciphertext. Wire still authenticates both endpoints.
export function relayChannel(socket: WebSocket, credential: PhoneCredential, key: Uint8Array) {
  const { deploymentId, roomId, deviceId, generation, role, deviceKey, ticket, expiresAt } = credential
  const scope = { deploymentId, roomId, deviceId, generation, role }
  let sessionId: string
  let sent = false, received = false
  const secret = (role: string) => proof(key, 'handshake', sessionId, role)
  return {
    send(data: Uint8Array, lane: 'bulk' | 'control') {
      if (!sent) {
        const nonce = randombytes_buf(12)
        data = concatBytes(nonce, chacha20poly1305(secret('phone'), nonce).encrypt(data))
        sent = true
      }
      const ciphertext = b64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
      socket.send(JSON.stringify({ type: 'frame', lane, sessionId, ciphertext }))
    },
    receive(raw: string, start: () => void) {
      const msg = JSON.parse(raw)
      if (msg.type === 'challenge' && msg.deploymentId === deploymentId) {
        const renew = Date.now() >= expiresAt
        const type = renew ? 'renew' : 'auth'
        const mac = proof(hexToBytes(renew ? deviceKey : ticket), type, msg.nonce)
        socket.send(JSON.stringify({ ...scope, type, ...(!renew && { expiresAt }), proof: bytesToHex(mac) }))
        return
      }
      if (msg.type === 'ready' && msg.role === 'phone') {
        sessionId = msg.sessionId
        start()
        return
      }
      if (msg.type !== 'frame' || msg.sessionId !== sessionId || (msg.lane !== 'control' && msg.lane !== 'bulk')) throw Error('中继会话错误')
      const text = msg.ciphertext as string
      const bytes = toByteArray(text.padEnd(Math.ceil(text.length / 4) * 4, '='))
      if (received) return { bytes, bulk: msg.lane === 'bulk' }
      received = true
      return { bytes: chacha20poly1305(secret('mac'), bytes.subarray(0, 12)).decrypt(bytes.subarray(12)), bulk: false }
    },
  }
}
