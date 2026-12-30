import { randomBytes, randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { once } from 'node:events'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { SNAPSHOT_PAGE_SIZE, WireFrame } from '@clef/contracts'
import { keychainServices, type KeyRef } from '@clef/keychain'
import { openStore } from '@clef/store'
import {
  connectUnix, connectWebSocket, decodeFrame, encodeFrame, listenWebSocket,
  localHost, localVersions, Pairing, PROTOCOL, VERSION, versions, type Check, type Json,
} from '@clef/wire'
import { afterEach, expect, it, vi } from 'vitest'
import { RelayGrant, RelayStatus } from '../../../../../contracts/src/relay.ts'
import { phoneAuth } from '../../../../../relay/src/auth.ts'
import { Outbox } from '../../../../../relay/src/outbox.ts'
import { createRelay } from '../../../../../relay/src/server.ts'
import { agree, Cipher, derive, ephemeral, verifyProof, type Answer, type Offer } from '../../../../../wire/src/crypto.ts'
import type { start } from '../main.ts'
import { startEngine } from '../../../server.ts'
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

async function phone(url: string, grant: RelayGrant, key: Buffer, registered=false) {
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
  write(encodeFrame(cipher.seal(['hello', null], 1024)))
  if(registered){
    write(encodeFrame(cipher.seal(['data',{type:'hello',client:'mobile',versions}],1024)))
    await read()
    return socket
  }
  // This device holds a relay grant but is absent from the engine's phone registry.
  await closed
}

async function localClient(path: string) {
  const stream = new PassThrough({ objectMode: true })
  const messages = stream[Symbol.asyncIterator]()
  const link = await connectUnix(path, { onMessage(data) { stream.write(WireFrame.parse(data)) } })
  const frame = async () => (await messages.next()).value as WireFrame
  link.send({ type: 'hello', client: 'cli', versions: localVersions })
  expect((await frame()).type).toBe('welcome')
  return { send: link.send, frame, close: link.close }
}

it('registers only configured engines, pairs directly, closes unregistered relay phones, replays local pages and drains offline revocation after restart', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cn-relay-'))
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
  const client=()=> (engine.extensions.get('phone') as Awaited<ReturnType<typeof start>>).relay
  let lan: Awaited<ReturnType<typeof listenWebSocket>> | undefined
  try {
    expect(client().status().status).toBe('unconfigured')
    expect(attempts).toBe(0)
    const settings = join(data, 'settings.json')
    writeFileSync(settings, JSON.stringify({ relay: { address: sample } }))
    await client().reload()
    expect(attempts).toBe(0)
    const passwordRef = { account: 'deployment', service: keychainServices.relay }
    writeFileSync(settings, JSON.stringify({ relay: { address: sample, passwordRef } }))
    secrets.set(passwordRef.account, root())
    await client().reload()
    await vi.waitFor(() => expect(client().status()).toMatchObject({ reason: 'auth' }))
    secrets.set(passwordRef.account, secret)
    const watch = Promise.withResolvers<void>()
    const control = await connectUnix(engine.desktopPath, {
      onMessage(data) {
        if (WireFrame.safeParse(data).data?.type === 'welcome') return
        if (RelayStatus.parse(data).status === 'connected') watch.resolve()
      },
    })
    control.send({ type: 'hello', versions, client: 'desktop' })
    control.send({ type: 'relay.watch' })
    control.send({ type: 'relay.reload' })
    await watch.promise
    const probe = Promise.withResolvers<RelayStatus>()
    const test = await connectUnix(engine.desktopPath, { onMessage(data) {
      if (WireFrame.safeParse(data).data?.type !== 'welcome') probe.resolve(RelayStatus.parse(data))
    } })
    test.send({ type: 'hello', versions, client: 'desktop' })
    test.send({ type: 'relay.test' })
    expect(await probe.promise).toMatchObject({ status: 'connected', latencyMs: expect.any(Number) })
    test.close()

    const macCheck = Promise.withResolvers<Check>()
    const mobileCheck = Promise.withResolvers<Check>()
    const paired = Promise.withResolvers<RelayGrant>()
    let key!: Buffer
    const mac = new Pairing({ role: 'mac', onCheck: macCheck.resolve, activate: client().activate })
    const mobile = new Pairing({
      role: 'phone', invitationKey: mac.invitationKey, onCheck: mobileCheck.resolve,
      async save(value) { key = value },
    })
    const macId = client().roomId
    lan = await listenWebSocket({
      host: loopback, port: 0, pairing: mac, macId, keyFor: () => undefined,
      onSession: client().paired, onMessage() {},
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
    await phone(relay.url, grant, key)
    const first = await localClient(engine.path)
    const subscribe = (seq: number) => ({
      type: 'command', operationId: 'op' + seq,
      body: { kind: 'subscribe', subscriptionId: 'sub', cursor: { host: localHost, stream: 'run/run', generation: 1, seq } },
    })
    first.send(subscribe(0))
    expect(await first.frame()).toMatchObject({ type: 'receipt', operationId: 'op0', result: { status: 'accepted' } })
    const page = await first.frame()
    if (page.type !== 'snapshot') throw new Error('Missing page')
    expect(page.watermark.seq).toBe(SNAPSHOT_PAGE_SIZE)
    await vi.waitFor(() => expect(client().status().status).toBe('connected'), { timeout: 3000 })
    await relay.close()
    first.close()
    await vi.waitFor(() => expect(client().status().status).toBe('error'))
    relay = await local()
    await vi.waitFor(() => expect(client().status().status).toBe('connected'), { timeout: 3000 })
    await phone(relay.url, grant, key)
    const second = await localClient(engine.path)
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
    second.close()
    client().revoke(phoneId)
    expect(client().status().devices).toEqual([{ deviceId: phoneId, pending: true }])
    control.close()
    await engine.close()
    relay = await local()
    engine = await startEngine(data)
    await vi.waitFor(() => expect(client().status()).toMatchObject({ devices: [], status: 'connected' }), { timeout: 3000 })
    expect(log.some(entry => 'event' in entry && entry.event === 'revoked')).toBe(true)
    const rejected = await joinRelay(relay.url, grant)
    expect(rejected.ready).toBeUndefined()
    await rejected.closed

    const frames = traffic.mock.calls.map(([value]) => value).filter(value => value.type === 'frame')
    expect(frames.length).toBeGreaterThanOrEqual(6)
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

it('acknowledges after direct and relay shutdown, stays off across restart and restores both without pairing',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-sync-'))
  const data=dir.path
  const secret=root(),host=randomUUID(),roomId=randomUUID(),key=randomBytes(32)
  const relay=createRelay(secret,join(data,'relay.sqlite'))
  relay.server.listen(0,loopback)
  await once(relay.server,'listening')
  const address=relay.server.address()
  if(!address||typeof address==='string')throw Error('test listener')
  const url='ws://'+loopback+':'+address.port+'/clef'
  const computers:WebSocket[]=[]
  vi.stubGlobal('WebSocket',class extends Native {
    constructor(input:string){
      super(input===sample+'/clef'?url:input)
      if(input===sample+'/clef')computers.push(this)
    }
  })
  const write=(name:string,value:object)=>writeFileSync(join(data,name+'.json'),JSON.stringify(value))
  const passwordRef={service:keychainServices.relay,account:'deployment'}
  const keyRef={service:keychainServices.device,account:host+'/'+phoneId}
  secrets.set(host,root())
  secrets.set(keyRef.account,key.toString('base64'))
  secrets.set(passwordRef.account,secret)
  write('settings',{relay:{address:sample,passwordRef}})
  write('phones',{host,address:loopback,port:0,devices:[{deviceId:phoneId,host,name:'test',access:'control',status:'active',generation:1}]})
  write('relay-devices',{roomId,devices:[{deviceId:phoneId,generation:1,keyRef}]})
  let engine=await startEngine(data)
  const saved=()=>JSON.parse(readFileSync(join(data,'phones.json'),'utf8'))
  const port=saved().port
  async function direct(){
    const granted=Promise.withResolvers<RelayGrant>()
    const link=await connectWebSocket('ws://'+loopback+':'+port,{
      macId:host,phoneId,key,onMessage(data){
        const grant=RelayGrant.safeParse(data)
        if(grant.success)granted.resolve(grant.data)
      },
    })
    link.send({type:'hello',client:'mobile',versions})
    return {link,grant:await granted.promise}
  }
  async function apply(version:number,enabled:boolean){
    write('extensions',{version,enabled:{phone:enabled}})
    const ack=Promise.withResolvers<Json>()
    const link=await connectUnix(join(data,'com.clef.extensions.v1.sock'),{onMessage:ack.resolve})
    link.send({version,id:'phone'})
    expect(await ack.promise).toEqual({version,enabled,ok:true})
    link.close()
  }
  async function refused(){
    const socket=connect(port,loopback)
    await expect(once(socket,'connect')).rejects.toMatchObject({code:'ECONNREFUSED'})
  }
  try{
    const first=await direct()
    const remote=await phone(url,first.grant,key,true)
    await vi.waitFor(()=>expect(!!saved().remoteVerifiedAt?.[phoneId]).toBe(true))
    await apply(1,false)
    expect(computers.length).toBeGreaterThan(0)
    expect(computers.every(socket=>socket.readyState===Native.CLOSED)).toBe(true)
    await refused()
    await first.link.closed
    remote!.close()
    await engine.close()
    engine=await startEngine(data)
    expect(engine.extensions.has('phone')).toBe(false)
    await refused()
    await apply(2,true)
    const second=await direct()
    expect(second.grant.credential.roomId===roomId).toBe(true)
    const again=await phone(url,first.grant,key,true)
    expect(again?.readyState).toBe(Native.OPEN)
    again!.close()
    second.link.close()
  }finally{
    await engine.close()
    await relay.close()
  }
})
