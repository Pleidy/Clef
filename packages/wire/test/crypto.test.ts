import { expect, it } from 'vitest'
import vectors from '../fixtures/crypto-test-vectors.json' with { type: 'json' }
import {
  aad, agree, bytes, checkCode, Cipher, derive, ephemeral, hash, nonce,
  PROTOCOL, receipt, VERSION, verifyProof, type Answer, type Offer, type Role,
} from '../src/crypto.js'
import { encodeFrame } from '../src/frames.js'
import type { Json } from '../src/ports.js'

function keys(v: typeof vectors.pair | typeof vectors.reconnect) {
  const phone = ephemeral(bytes(v.phoneScalar))
  const mac = ephemeral(bytes(v.macScalar))
  const offer = v.offer as Offer
  const answer = v.accept.slice(0, 4) as Answer
  expect(offer.slice(1, 4)).toEqual([PROTOCOL, VERSION, VERSION])
  expect(offer[6]).toBe(phone.publicKey)
  expect(answer[3]).toBe(mac.publicKey)
  const shared = agree(phone.privateKey, mac.publicKey)
  expect(shared.equals(agree(mac.privateKey, phone.publicKey))).toBe(true)
  expect(shared.equals(bytes(v.shared))).toBe(true)
  return derive(shared, bytes(v.salt), offer, answer)
}

for (const scenario of ['pair', 'reconnect'] as const) {
  it('matches the libsodium ' + scenario + ' transcript and every encrypted byte', () => {
    const v = vectors[scenario]
    const derived = keys(v)
    expect(derived.transcript).toBe(v.transcript)
    expect(derived.mac.equals(bytes(v.macKey))).toBe(true)
    expect(derived.phone.equals(bytes(v.phoneKey))).toBe(true)
    expect(derived.phone.equals(derived.mac)).toBe(false)
    verifyProof(derived.proof, v.accept[4])
    const peers = { phone: new Cipher('phone', derived), mac: new Cipher('mac', keys(v)) }
    for (const p of v.packets) {
      const role = p.role as Role
      const seq = BigInt(p.sealed[1]!)
      expect(nonce(seq).equals(bytes(p.nonce))).toBe(true)
      expect(aad(role, seq).equals(bytes(p.aad))).toBe(true)
      const sealed = peers[role].seal(p.message as Json, 1024)
      expect(sealed).toEqual(p.sealed)
      expect(encodeFrame(sealed).equals(bytes(p.frame))).toBe(true)
      const decoded = peers[role === 'mac' ? 'phone' : 'mac'].open(sealed, 1024)
      expect(JSON.stringify(decoded) === JSON.stringify(p.message)).toBe(true)
    }
  })
}

it('binds the commitment, check and receipt to the pairing transcript', () => {
  const v = vectors.pair
  const reveal = v.packets[0]!.message[1] as string
  expect(hash(bytes(reveal))).toEqual(bytes(v.offer[7]))
  expect(checkCode(v.transcript, reveal)).toBe(v.checkCode)
  expect(receipt(bytes(v.newKey), v.transcript)).toEqual(bytes(v.packets[3]!.message[1] as string))
  expect(() => verifyProof(keys(v).proof, vectors.wrongProof.accept[4])).toThrow('proof')
  expect(() => agree(ephemeral().privateKey, Buffer.alloc(32).toString('base64'))).toThrow()
})

it('fails closed for an old connection, duplicate, skipped sequence or bad tag', () => {
  const v = vectors.reconnect
  const hello = v.packets[0]!.sealed
  const mac = () => new Cipher('mac', keys(v))
  const replay = mac()
  replay.open(hello, 1024)
  expect(() => replay.open(hello, 1024)).toThrow('sequence')
  expect(() => mac().open(v.packets[2]!.sealed, 1024)).toThrow('sequence')
  expect(() => mac().open(vectors.oldFrame.sealed, 1024)).toThrow()
  const receiver = mac()
  const corrupted = bytes(hello[2])
  corrupted[corrupted.length - 1] = corrupted.at(-1)! ^ 1
  expect(() => receiver.open(['sealed', '0', corrupted.toString('base64')], 1024)).toThrow()
  expect(() => receiver.open(hello, 1024)).toThrow('closed')
  expect(() => receiver.seal(null, 1024)).toThrow('closed')
  expect(() => nonce(1n << 64n)).toThrow()
})
