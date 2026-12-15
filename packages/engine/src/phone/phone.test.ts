import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { hkdfSync } from 'node:crypto'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { connectWebSocket, Pairing, versions, type Clock, type Json, type WireSession } from '@clef/wire'
import { DirectInvite, PhoneFrame, type PhoneAdmin, type PhoneNotice } from '@clef/contracts'
import { challenge, phoneAuth, verify } from '@clef/relay/auth'
import { openLedger } from '../ledger.ts'
import { phoneServer } from './index.ts'

it('binds both approvals to one connection, rejects wrong, expired and reused invites, and persists revocation', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-mobile-')
  const ledger = await openLedger(dir.path)
  const secrets = new Map<string, string>()
  let now = Date.now()
  const deadlines = new Set<() => void>()
  const clock: Clock = { now: () => now, schedule(_ms, expire) {
    deadlines.add(expire)
    return () => deadlines.delete(expire)
  } }
  const start = () => phoneServer(dir.path, ledger, () => false, clock, {
    async set(ref, key) { secrets.set(ref.account, key) },
    async delete(ref) { secrets.delete(ref.account) },
    async get(ref) { return secrets.get(ref.account)! },
  })
  let server = await start()
  const updates:unknown[]=[]
  server.subscribe(event=>updates.push(structuredClone(event)))
  let notice: PhoneNotice
  let confirm = Promise.withResolvers<Extract<PhoneNotice, { type: 'phone.check' }>>()
  const manage = (action: PhoneAdmin['action']) => server.manage({ type: 'phone.manage', action }, event => {
    notice = event
    if (event.type === 'phone.check') confirm.resolve(event)
  })
  async function invite(copied = false) {
    confirm = Promise.withResolvers()
    await manage({ kind: 'invite', name: 'Mac', address: '127.0.0.1', copied })
    if (notice.type !== 'phone.invite') throw Error('Invitation missing')
    const data = decodeURIComponent(notice.link.split('#')[1])
    return DirectInvite.parse(JSON.parse(Buffer.from(data, 'base64').toString()))
  }
  const phoneId = 'synthetic-phone'
  let saved: Buffer | undefined
  function pair(info: DirectInvite) {
    const checked = Promise.withResolvers<import('@clef/wire').Check>()
    const pairing = new Pairing({ role: 'phone', invitationKey: Buffer.from(info.invitationKey, 'base64'),
      onCheck: checked.resolve, async save(key) { saved = key } }, clock)
    const connected = connectWebSocket(info.candidates[0].address, {
      macId: info.host, phoneId, pairing, onMessage() {},
    }).catch(() => undefined).finally(() => pairing.cancel())
    return { checked: checked.promise, connected }
  }
  try {
    const wrong = pair(await invite())
    const first = await confirm.promise
    const wrongCheck = await wrong.checked
    wrongCheck.confirm()
    await manage({ kind: 'allow', connectionId: first.connectionId, code: first.code === '000000' ? '111111' : '000000' })
    expect(await wrong.connected).toBeUndefined()
    expect(saved).toBeUndefined()

    const expired = pair(await invite())
    await expired.checked
    now += 120_001
    for (const expire of deadlines) expire()
    expect(await expired.connected).toBeUndefined()
    expect(secrets.size).toBe(0)

    const info = await invite(true)
    expect(info.expiresAt).toBe(now + 600_000)
    now += 120_001
    const current = pair(info)
    const check = await confirm.promise
    const local = await current.checked
    expect(local.code === check.code).toBe(true)
    await manage({ kind: 'allow', connectionId: first.connectionId, code: first.code })
    await manage({ kind: 'allow', connectionId: check.connectionId, code: check.code })
    expect(saved).toBeUndefined()
    local.confirm()
    const link = (await current.connected)!
    expect(secrets.size).toBe(2)
    expect(await pair(info).connected).toBeUndefined()
    await manage({kind:'remoteSecrets',deviceIds:[phoneId]})
    expect(notice!).toMatchObject({type:'phone.remoteSecrets',host:info.host,devices:[{deviceId:phoneId,generation:1,
      authKeyBase64:Buffer.from(hkdfSync('sha256',saved!,info.host,'com.clef.remote.v1/device-key/'+phoneId,32)).toString('base64')}]})
    await manage({kind:'remoteEndpoint',enabled:true,port:5678,allowedDevices:[phoneId],candidates:[]})
    expect(notice!).toMatchObject({type:'phone.devices',browserDevices:[]})
    await manage({ kind: 'readOnly', deviceId: phoneId })
    await manage({kind:'remoteSecrets',deviceIds:[phoneId]})
    expect(notice!).toMatchObject({type:'phone.remoteSecrets',devices:[]})
    const endpoint=Promise.withResolvers<Json>()
    await link.closed
    const receive = Promise.withResolvers<Json>()
    const catalog = Promise.withResolvers<Json>()
    const denied = Promise.withResolvers<Json>()
    function reconnect() {
      return connectWebSocket(info.candidates[0].address, { macId: info.host, phoneId, key: saved!,
        onMessage(value) {
          if (value && typeof value === 'object' && 'type' in value) {
            if (value.type === 'phone.remote') endpoint.resolve(value)
            if (value.type === 'phone.access') receive.resolve(value)
            if (value.type === 'phone.catalog' && Array.isArray(value.projects) && value.projects.length) catalog.resolve(value)
            if (value.type === 'receipt') denied.resolve(value)
          }
        },
      })
    }
    const again: WireSession = await reconnect()
    again.send({ type: 'hello', client: 'mobile', deviceName: 'Test Phone', versions })
    const auth = PhoneFrame.parse(await receive.promise)
    if (auth.type !== 'phone.access') throw Error('Missing credential')
    expect(await endpoint.promise).toEqual({type:'phone.remote',enabled:false,port:0,relayPath:'/clef-remote',candidates:[]})
    expect(auth.device).toMatchObject({ name: 'Test Phone', access: 'readOnly' })
    const profiles = [{ routeId: 'codex', profile: '63A', model: 'fixture' }]
    const project = { id: 'work', name: 'Work', isolation: 'auto', conflictPolicy: 'worktree' } as const
    await manage({ kind: 'catalog', projects: [{ ...project, path: '/private/path' }], profiles })
    expect(PhoneFrame.parse(await catalog.promise)).toEqual({ type: 'phone.catalog', projects: [project], profiles: [{ routeId: 'codex' }, ...profiles], routes: [{ id: 'codex', name: 'codex', driver: 'codex' }] })
    expect(server.device(phoneId)?.name).toBe('Test Phone')
    expect(JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8')).remoteVerifiedAt).toBeUndefined()
    const closed = Promise.withResolvers<void>()
    const remote: WireSession = { phoneId, closed: closed.promise, close: closed.resolve, send() {} }
    server.listener.onSession(remote, true)
    server.listener.onMessage({ type: 'hello', client: 'mobile', versions }, remote)
    await ledger.serial(async () => manage({ kind: 'list' }))
    expect(JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8')).remoteVerifiedAt[phoneId]).toBeGreaterThan(0)
    remote.close()
    const nonce = challenge(info.host)
    const proof = phoneAuth(auth.credential, nonce.nonce, Date.now())
    expect(verify(secrets.get(info.host)!, nonce, { ...proof }, Date.now())).toMatchObject({ deviceId: phoneId, role: 'phone', generation: 1 })
    again.send({ type: 'command', operationId: 'answer', body: { kind: 'answer',
      decision: { requestId: 'q', attemptId: 'a', revision: 1 }, answer: { kind: 'approve', scope: 'once' } } })
    expect(await denied.promise).toMatchObject({ result: { status: 'rejected', reason: 'read-only' } })
    await manage({ kind: 'revoke', deviceId: phoneId })
    expect(secrets.has(info.host + '/' + phoneId)).toBe(false)
    await again.closed
    expect(updates).toMatchObject([{revision:0,devices:[],browserDevices:[]},{revision:1,reason:'activated'},
      {revision:2,reason:'readOnly'},{revision:3,reason:'revoked'}])
    const state = readFileSync(join(dir.path, 'phones.json'), 'utf8')
    expect(state.includes(saved!.toString('base64'))).toBe(false)
    expect(JSON.parse(state).devices[0]).toMatchObject({ status: 'revoked', generation: 2 })
    await server.close()
    server = await start()
    await invite()
    await expect(reconnect()).rejects.toThrow()
  } finally {
    await server.close()
    await ledger.close()
  }
})
