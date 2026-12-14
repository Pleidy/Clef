import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { SNAPSHOT_PAGE_SIZE, WireFrame } from '@clef/contracts'
import { keychainServices, type KeyRef } from '@clef/keychain'
import { openStore } from '@clef/store'
import {
  connectUnix, connectWebSocket, decodeFrame, encodeFrame, FrameReader, listenWebSocket,
  localHost, MAX_BYTES, Pairing, PROTOCOL, VERSION, versions, type Check, type Json,
} from '@clef/wire'
import { afterEach, expect, it, vi } from 'vitest'
import { RelayGrant, RelayStatus } from '../../../contracts/src/relay.ts'
import { phoneAuth } from '../../../relay/src/auth.ts'
import { Outbox } from '../../../relay/src/outbox.ts'
import { createRelay } from '../../../relay/src/server.ts'
import { agree, Cipher, derive, ephemeral, verifyProof, type Answer, type Offer } from '../../../wire/src/crypto.ts'
import { startEngine } from '../server.ts'
import { protectHandshake } from './channel.ts'

const secrets = vi.hoisted(() => new Map<string, string>())
vi.mock('@clef/keychain', async importOriginal => ({
  ...await importOriginal<typeof import('@clef/keychain')>(),
  macKeychain: () => ({
    async get(ref: KeyRef) { return secrets.get(ref.account)! },
    async set(ref: KeyRef, value: string) { secrets.set(ref.account, value) },
  }),
}))

const loopback = Object.values(networkInterfaces()).flat().find(i => i?.internal && i.family === 'IPv4')!.address
const Native = WebSocket
const phoneId = randomUUID()
const sample = 'wss://relay.example.com'
const marker = 'private-' + randomUUID()
const root = () => randomBytes(32).toString('hex')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  secrets.clear()
})

async function seed(path: string) {
  const db = await openStore(path)
  try {
    await db.commit({
      operationId: 'seed', target: 'test', content: null,
      events: Array.from({ length: SNAPSHOT_PAGE_SIZE + 1 }, (_, i) => ({
        runId: 'run', parentId: null, sessionId: 'task', type: 'delivered',
        payload: { type: 'delivered', operationId: String(i), at: i, delivery: {
          deliveryId: String(i), sessionId: 'task', attemptId: 'attempt', runId: 'run', kind: 'completion',
          outcome: { work: 'succeeded', checks: 'not-run', summary: marker },
        } },
      })),
    }, 'control')
  } finally {
    await db.close()
  }
}

async function joinRelay(url: string, grant: RelayGrant) {
  const socket = new Native(url)
  const stream = new PassThrough({ objectMode: true })
  const messages = stream[Symbol.asyncIterator]()
  const closed = new Promise<void>(resolve => {
    socket.onclose = () => { stream.end(); resolve() }
  })
  socket.onmessage = event => stream.write(JSON.parse(String(event.data)))
  const next = async () => (await messages.next()).value
  const challenge = await next()
  socket.send(JSON.stringify(phoneAuth(grant.credential, challenge.nonce, Date.now())))
  const ready = await next()
  return { socket, ready, next, closed }
}

async function phone(url: string, grant: RelayGrant, key: Buffer) {
  const { socket, ready, next, closed } = await joinRelay(url, grant)
  expect(ready?.role).toBe('phone')
  const { sessionId } = ready
  const write = (data: Buffer) => socket.send(JSON.stringify({
    type: 'frame', lane: 'control', sessionId, ciphertext: data.toString('base64url'),
  }))
  const read = async () => Buffer.from((await next()).ciphertext, 'base64url')
  const pair = ephemeral()
  const offer: Offer = ['connect', PROTOCOL, VERSION, VERSION, grant.credential.roomId, phoneId, pair.publicKey, null]
  write(protectHandshake(key, sessionId, 'phone').seal(encodeFrame(offer)))
  const reply = decodeFrame(protectHandshake(key, sessionId, 'mac').open(await read())) as Json[]
  const answer = reply.slice(0, 4) as Answer
  const keys = derive(agree(pair.privateKey, answer[3]), key, offer, answer)
  verifyProof(keys.proof, reply[4])
  const cipher = new Cipher('phone', keys)
  const reader = new FrameReader()
  reader.limit = MAX_BYTES
  async function receive() {
    while (true) {
      for (const sealed of reader.read(await read())) return cipher.open(sealed, MAX_BYTES) as Json[]
    }
  }
  write(encodeFrame(cipher.seal(['hello', null], 1024)))
  expect(await receive()).toEqual(['hello'])
  const send = (data: Json) => write(encodeFrame(cipher.seal(['data', data], MAX_BYTES)))
  const frame = async () => WireFrame.parse((await receive())[1])
  send({ type: 'hello', client: 'mobile', versions })
  expect((await frame()).type).toBe('welcome')
  return { send, frame, closed }
}

it('registers only configured engines, pairs directly, resumes encrypted Wire and drains offline revocation after restart', async () => {
  using dir = mkdtempDisposableSync('/tmp/cn-relay-')
  const data = dir.path
  const log: object[] = []
  const traffic = vi.spyOn(Outbox.prototype, 'send')
  const secret = root()
  const local = async () => {
    const relay = createRelay(secret, join(data, 'relay.sqlite'), undefined, {}, entry => log.push(entry))
    relay.server.listen(0, loopback)
    await once(relay.server, 'listening')
    const addr = relay.server.address()
    if (!addr || typeof addr === 'string') throw new Error('Missing test listener')
    return { ...relay, url: 'ws://' + loopback + ':' + addr.port + '/clef' }
  }
  let relay = await local()
  let attempts = 0
  vi.stubGlobal('WebSocket', class extends Native {
    constructor(input: string) {
      if (input === sample + '/clef') {
        attempts++
        super(relay.url)
      } else if (input.startsWith('ws://' + loopback + ':')) super(input)
      else throw new Error('Unexpected non-test endpoint')
    }
  })

  await seed(data)
  let engine = await startEngine(data)
  let lan: Awaited<ReturnType<typeof listenWebSocket>> | undefined
  try {
    expect(engine.relay.status().status).toBe('unconfigured')
    expect(attempts).toBe(0)
    const settings = join(data, 'settings.json')
    writeFileSync(settings, JSON.stringify({ relay: { address: sample } }))
    await engine.relay.reload()
    expect(attempts).toBe(0)
    const passwordRef = { account: 'deployment', service: keychainServices.relay }
    writeFileSync(settings, JSON.stringify({ relay: { address: sample, passwordRef } }))
    secrets.set(passwordRef.account, root())
    await engine.relay.reload()
    await vi.waitFor(() => expect(engine.relay.status()).toMatchObject({ reason: 'auth' }))
    secrets.set(passwordRef.account, secret)
    const watch = Promise.withResolvers<void>()
    const control = await connectUnix(engine.path, {
      onMessage(data) {
        if (RelayStatus.parse(data).status === 'connected') watch.resolve()
      },
    })
    control.send({ type: 'relay.watch' })
    control.send({ type: 'relay.reload' })
    await watch.promise
    const probe = Promise.withResolvers<RelayStatus>()
    const test = await connectUnix(engine.path, { onMessage: data => probe.resolve(RelayStatus.parse(data)) })
    test.send({ type: 'relay.test' })
    expect(await probe.promise).toMatchObject({ status: 'connected', latencyMs: expect.any(Number) })
    test.close()

    const macCheck = Promise.withResolvers<Check>()
    const mobileCheck = Promise.withResolvers<Check>()
    const paired = Promise.withResolvers<RelayGrant>()
    let key!: Buffer
    const mac = new Pairing({ role: 'mac', onCheck: macCheck.resolve, activate: engine.relay.activate })
    const mobile = new Pairing({
      role: 'phone', invitationKey: mac.invitationKey, onCheck: mobileCheck.resolve,
      async save(value) { key = value },
    })
    const macId = engine.relay.roomId
    lan = await listenWebSocket({
      host: loopback, port: 0, pairing: mac, macId, keyFor: () => undefined,
      onSession: engine.relay.paired, onMessage() {},
    })
    const joining = connectWebSocket('ws://' + loopback + ':' + lan.port, {
      macId, phoneId, pairing: mobile, onMessage: data => paired.resolve(RelayGrant.parse(data)),
    })
    const [a, b] = await Promise.all([macCheck.promise, mobileCheck.promise])
    expect(a.code === b.code).toBe(true)
    a.confirm()
    b.confirm()
    const direct = await joining
    const grant = await paired.promise
    direct.close()
    expect(grant.address === sample + '/clef').toBe(true)
    const first = await phone(relay.url, grant, key)
    const subscribe = (seq: number) => ({
      type: 'command', operationId: 'op' + seq,
      body: { kind: 'subscribe', subscriptionId: 'sub', cursor: { host: localHost, stream: 'run/run', generation: 1, seq } },
    })
    first.send(subscribe(0))
    expect(await first.frame()).toMatchObject({ type: 'receipt', operationId: 'op0', result: { status: 'accepted' } })
    const page = await first.frame()
    if (page.type !== 'snapshot') throw new Error('Missing page')
    expect(page.watermark.seq).toBe(SNAPSHOT_PAGE_SIZE)
    await relay.close()
    await first.closed
    await vi.waitFor(() => expect(engine.relay.status().status).toBe('error'))
    relay = await local()
    await vi.waitFor(() => expect(engine.relay.status().status).toBe('connected'), { timeout: 3000 })
    const second = await phone(relay.url, grant, key)
    second.send({ type: 'receipt.get', operationId: 'op0' })
    expect(await second.frame()).toEqual({ type: 'receipt.error', operationId: 'op0', code: 'unknown' })
    second.send(subscribe(page.watermark.seq))
    expect((await second.frame()).type).toBe('receipt')
    const tail = await second.frame()
    if (tail.type !== 'snapshot') throw new Error('Missing replay')
    const items = [...page.items, ...tail.items].map(item => item.item.kind === 'delivery' && item.item.value.seq)
    expect(items).toEqual(Array.from({ length: SNAPSHOT_PAGE_SIZE + 1 }, (_, i) => i + 1))
    expect(tail.next).toBeNull()

    await relay.close()
    await second.closed
    engine.relay.revoke(phoneId)
    expect(engine.relay.status().devices).toEqual([{ deviceId: phoneId, pending: true }])
    control.close()
    await engine.close()
    relay = await local()
    engine = await startEngine(data)
    await vi.waitFor(() => expect(engine.relay.status()).toMatchObject({ devices: [], status: 'connected' }), { timeout: 3000 })
    expect(log.some(entry => 'event' in entry && entry.event === 'revoked')).toBe(true)
    const rejected = await joinRelay(relay.url, grant)
    expect(rejected.ready).toBeUndefined()
    await rejected.closed

    const frames = traffic.mock.calls.map(([value]) => value).filter(value => value.type === 'frame')
    expect(frames.length).toBeGreaterThan(10)
    const opaque = frames.every(frame => {
      const bytes = Buffer.from(frame.ciphertext, 'base64url')
      return !bytes.includes(marker) && !bytes.includes('subscribe') && !bytes.includes('connect')
    })
    expect(opaque).toBe(true)
    const records = [JSON.stringify(log), JSON.stringify(traffic.mock.calls),
      readFileSync(settings, 'utf8'), readFileSync(join(data, 'relay-devices.json'), 'utf8')]
    for (const record of records) {
      expect([secret, key.toString('base64'), grant.credential.deviceKey, grant.credential.ticket, marker]
        .some(value => record.includes(value))).toBe(false)
    }
    expect(JSON.stringify(log).includes(phoneId)).toBe(false)
  } finally {
    await lan?.close()
    await engine.close()
    if (relay.server.listening) await relay.close()
  }
}, 15000)
