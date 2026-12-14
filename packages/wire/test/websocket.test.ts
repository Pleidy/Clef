import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import {
  connectWebSocket, decodeFrame, encodeFrame, listenWebSocket, Pairing, PROTOCOL,
  type Check, type Json, type MacOptions,
} from '../src/index.js'
import { agree, Cipher, derive, ephemeral, type Answer, type Offer } from '../src/crypto.js'

const secret = randomBytes(32)
const identity = { macId: 'mac-01', phoneId: 'phone-01' }
const client = { ...identity, key: secret, onMessage: vi.fn() }
const servers: Array<{ close(): Promise<void> }> = []
const sockets: WebSocket[] = []

async function listen(overrides: Partial<MacOptions> = {}) {
  const server = await listenWebSocket({
    host: '127.0.0.1', port: 0, macId: identity.macId,
    keyFor: () => secret, onSession: vi.fn(), onMessage: vi.fn(), ...overrides,
  })
  servers.push(server)
  return 'ws://127.0.0.1:' + server.port
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate()
  for (const server of servers.splice(0)) await server.close()
  vi.useRealTimers()
})

async function open(url: string) {
  const socket = new WebSocket(url)
  sockets.push(socket)
  await once(socket, 'open')
  return socket
}

async function start(url: string) {
  const socket = await open(url)
  const keys = ephemeral()
  const offer: Offer = ['connect', PROTOCOL, 1, 1, identity.macId, identity.phoneId, keys.publicKey, null]
  const accepted = once(socket, 'message')
  socket.send(encodeFrame(offer))
  const answer = (decodeFrame((await accepted)[0]) as Json[]).slice(0, 4) as Answer
  const shared = agree(keys.privateKey, answer[3])
  const cipher = new Cipher('phone', derive(shared, secret, offer, answer))
  return { socket, cipher }
}

it('pairs over WebSocket, activates after save and reconnects using only the new key', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const macCheck = Promise.withResolvers<Check>()
  const phoneCheck = Promise.withResolvers<Check>()
  const events: string[] = []
  let stored: Buffer | undefined
  let active: Buffer | undefined
  const mac = new Pairing({
    role: 'mac', onCheck: macCheck.resolve,
    async activate(_id, key) { active = key; events.push('activated') },
  })
  const phone = new Pairing({
    role: 'phone', invitationKey: mac.invitationKey, onCheck: phoneCheck.resolve,
    async save(key) { stored = key; events.push('saved') },
  })
  const url = await listen({
    pairing: mac, keyFor: () => active,
    onSession: () => events.push('ready'),
    onMessage: (message, session) => session.send(message, true),
  })
  const connected = connectWebSocket(url, { ...identity, pairing: phone, onMessage: vi.fn() })
  const [a, b] = await Promise.all([macCheck.promise, phoneCheck.promise])
  expect(a.code).toMatch(/^\d{6}$/)
  expect(a.code === b.code).toBe(true)
  expect(events).toEqual([])
  vi.advanceTimersByTime(6001)
  b.confirm()
  a.confirm()
  const session = await connected
  expect(events).toEqual(['saved', 'activated', 'ready'])
  expect(active?.equals(stored!)).toBe(true)
  expect(() => mac.invitationKey).toThrow()
  expect(() => phone.invitationKey).toThrow()
  session.close()

  const reply = Promise.withResolvers<Json>()
  const next = await connectWebSocket(url, { ...identity, key: stored!, onMessage: reply.resolve })
  const large = { content: '多段消息'.repeat(1024) }
  next.send(large)
  expect(await reply.promise).toEqual(large)
  next.close()
})

it('disconnects for invalid proof and rechecks revocation before opening the session', async () => {
  const onSession = vi.fn()
  const url = await listen({ onSession })
  await expect(connectWebSocket(url, { ...client, key: randomBytes(32) })).rejects.toThrow('proof')
  const revoked = await listen({ onSession, keyFor: vi.fn().mockReturnValueOnce(secret) })
  await expect(connectWebSocket(revoked, client)).rejects.toThrow('closed')
  expect(onSession).not.toHaveBeenCalled()
})

it('rejects the seventeenth handshake immediately and releases slots on disconnect', async () => {
  const url = await listen()
  const pending = await Promise.all(Array.from({ length: 16 }, () => open(url)))
  const rejected = new WebSocket(url)
  sockets.push(rejected)
  await once(rejected, 'close')
  const closed = once(pending[0]!, 'close')
  pending[0]!.close()
  await closed
  const session = await connectWebSocket(url, client)
  session.close()
})

it('expires stalled handshakes and frees the network slots', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const url = await listen()
  const pending = await Promise.all(Array.from({ length: 16 }, () => open(url)))
  const closed = pending.map(socket => once(socket, 'close'))
  vi.advanceTimersByTime(6000)
  await Promise.all(closed)
  const session = await connectWebSocket(url, client)
  session.close()
})

it('never delivers oversized handshakes, plaintext data or encrypted data before hello', async () => {
  const onSession = vi.fn()
  const onMessage = vi.fn()
  const url = await listen({ onSession, onMessage })
  for (const raw of [encodeFrame(['data', 1]), Buffer.from([0, 0, 4, 1])]) {
    const socket = await open(url)
    const closed = once(socket, 'close')
    socket.send(raw)
    await closed
  }
  const { socket, cipher } = await start(url)
  const closed = once(socket, 'close')
  socket.send(encodeFrame(cipher.seal(['data', 'early'], 1024)))
  await closed
  expect(onSession).not.toHaveBeenCalled()
  expect(onMessage).not.toHaveBeenCalled()
})

it('closes the transport for an invalid tag, a gap or a configured post-hello limit', async () => {
  const onMessage = vi.fn()
  const url = await listen({ maxFrameBytes: 2048, onMessage })
  const offers = new Set<string>()
  for (const reason of ['tag', 'gap']) {
    const { socket, cipher } = await start(url)
    const ready = once(socket, 'message')
    const hello = encodeFrame(cipher.seal(['hello', null], 1024))
    offers.add(hello.toString('base64'))
    socket.send(hello)
    await ready
    if (reason === 'gap') cipher.seal(['data', 0], 1024)
    const message = cipher.seal(['data', 1], 1024)
    if (reason === 'tag') {
      const combined = Buffer.from(message[2] as string, 'base64')
      combined[0] = combined[0]! ^ 1
      message[2] = combined.toString('base64')
    }
    const closed = once(socket, 'close')
    socket.send(encodeFrame(message))
    await closed
  }
  expect(offers.size).toBe(2)
  const session = await connectWebSocket(url, client)
  session.send('x'.repeat(4096), true)
  await session.closed
  expect(onMessage).not.toHaveBeenCalled()
})
