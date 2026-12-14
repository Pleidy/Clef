import { x25519 } from '@noble/curves/ed25519.js'
import vectors from '@clef/wire/crypto-test-vectors.json'
import { b64, bytes, frame, handshake } from '../src/crypto'

function check(ok: boolean) { if (!ok) throw Error('Wire v1 vector mismatch') }
function rejects(fn: () => unknown) {
  try { fn() } catch { return }
  throw Error('Invalid proof or frame accepted')
}

// Same assertions run in Vitest and in the simulator's Hermes entry point.
export function verifyVectors() {
  for (const scenario of ['pair', 'reconnect'] as const) {
    const v = vectors[scenario]
    const reveal = vectors.pair.packets[0].message[1] as string
    function start() {
      const privateKey = bytes(v.phoneScalar)
      return handshake(String(v.offer[4]), String(v.offer[5]), bytes(v.salt), scenario === 'pair',
        { publicKey: x25519.getPublicKey(privateKey), privateKey, keyType: 'x25519' },
        scenario === 'pair' ? bytes(reveal) : undefined)
    }
    const init = start()
    check(JSON.stringify(init.offer) === JSON.stringify(v.offer))
    const channel = init.accept(v.accept)
    check(channel.transcript === v.transcript)
    if (scenario === 'pair') {
      check(channel.code === vectors.pair.checkCode)
      check(channel.receipt(bytes(vectors.pair.newKey)) === vectors.pair.packets[3].message[1])
      rejects(() => start().accept(vectors.wrongProof.accept))
    }
    for (const packet of v.packets) {
      if (packet.role === 'phone') check(b64(frame(channel.seal(packet.message))) === packet.frame)
      else check(JSON.stringify(channel.open(packet.sealed)) === JSON.stringify(packet.message))
    }
    rejects(() => channel.open(v.packets[1].sealed))
    channel.destroy()
  }
}
