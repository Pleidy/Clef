import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectWebSocket, Pairing, versions, type Check } from '@clef/wire'
import { expect, it, vi } from 'vitest'
import { fileSettings } from '../../main/settings'
import { phonePairing, phoneCatalog } from './phone'
import { startEngine } from '../../../../../packages/engine/src/server.ts'
import { DirectInvite, PhoneCatalog } from '@clef/contracts'
import { shellLink } from '../../main/link'
import type { PairState } from './types'
import { extensionHost } from '../../main/extensions'
import entry from './main'
vi.mock('electron',()=>({clipboard:{}}))

let invite: DirectInvite
vi.mock('qrcode-generator', () => ({ default: () => ({
  addData(value: string) {
    invite = DirectInvite.parse(JSON.parse(Buffer.from(decodeURIComponent(value.split('#')[1]), 'base64').toString()))
  },
  make() {}, createSvgTag() { return '<svg/>' },
}) }))
vi.mock('node:os', async original => ({
  ...await original<typeof import('node:os')>(),
  networkInterfaces: () => ({ local: [{ address: '127.0.0.1', family: 'IPv4', internal: false }] }),
}))
const saved = vi.hoisted(() => new Map<string, string>())
vi.mock('@clef/keychain', async original => ({
  ...await original<typeof import('@clef/keychain')>(),
  macKeychain: () => ({
    async delete(ref:{account:string}){saved.delete(ref.account)},
    async set(ref: { account: string }, secret: string) { saved.set(ref.account, secret) },
    async get(ref: { account: string }) {
      if (!saved.has(ref.account)) throw Error('missing key')
      return saved.get(ref.account)!
    },
  }),
}))

it('pairs over an isolated encrypted socket after both confirmations and the phone receipt', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'sh-phone-'))
  saved.clear()
  const server = await startEngine(dir.path)
  const device = phonePairing(dir.path,()=>{})
  const updates:unknown[]=[]
  const shell=shellLink(dir.path,()=>{},()=>{},undefined,undefined,event=>updates.push(event))
  shell.start()
  try {
    await vi.waitFor(()=>expect(updates).toMatchObject([{type:'desktop.phoneDevicesSnapshot',revision:0,devices:[],browserDevices:[]}]))
    expect(await device.devices({ projects: [], profiles: [{ routeId: 'codex' }] })).toEqual([])
    const session=await pair(dir.path)
    expect(await device.devices()).toEqual(['phone'])
    expect(await device.manage({ kind: 'readOnly', deviceId: 'phone' })).toMatchObject([{ access: 'readOnly' }])
    await session.closed
    expect(await device.manage({ kind: 'revoke', deviceId: 'phone' })).toEqual([])
    await vi.waitFor(()=>expect(updates.slice(1)).toMatchObject([
      {revision:1,reason:'activated'}, {revision:2,reason:'readOnly'}, {revision:3,reason:'revoked'}
    ]))
  } finally {
    shell.close()
    device.close()
    await server.close()
  }
})

it('reads preview profiles with CLI defaults and publishes both Antigravity choices under agy', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'profiles-'))
  const profile = { id: 'default', alias: '默认' }
  writeFileSync(join(dir.path, 'settings.json'), JSON.stringify({ providers: {
    opencode: { modelProfiles: [{ ...profile, model: '', effort: '' }] },
    antigravity: { modelProfiles: [profile, { id: 'deep', alias: '深度', effort: 'high' }] },
  } }))
  const settings = await fileSettings(dir.path).read()
  expect(settings.providers?.opencode?.modelProfiles).toEqual([profile])
  const { profiles } = PhoneCatalog.parse(phoneCatalog(settings, []))
  expect(profiles.filter(p => p.routeId === 'agy').map(p => p.profile)).toEqual(['默认', '深度'])
})

it('publishes the default and configured conflict policies with the project', () => {
  const settings = { providerKeys: {}, preventSleep: false, idleSleep: false, project: '/demo' }
  expect(phoneCatalog(settings, []).projects[0]).toMatchObject({ isolation: 'auto', conflictPolicy: 'parallel' })
  const projects = [{ projectId: '/demo', name: 'Demo' }]
  expect(phoneCatalog({ ...settings, workspaceConflictPolicy: 'queue' }, projects).projects)
    .toMatchObject([{ isolation: 'auto', conflictPolicy: 'queue', name: 'Demo' }])
})

it('keeps local management and the other phone available after a port collision and a missing key', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'sh-direct-'))
  await using occupied = createServer().listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  const { port } = occupied.address() as import('node:net').AddressInfo
  const host = 'test-mac'
  const key = randomBytes(32)
  saved.set(host, randomBytes(32).toString('hex'))
  saved.set(host + '/good', key.toString('base64'))
  writeFileSync(join(dir.path, 'phones.json'), JSON.stringify({ host, address: '127.0.0.1', port,
    devices: ['bad', 'good'].map(deviceId => ({ host, deviceId, name: deviceId, status: 'active', access: 'control', generation: 1 })),
  }))
  const engine = await startEngine(dir.path)
  const phone = phonePairing(dir.path, () => {})
  try {
    expect(await phone.status()).toMatchObject({ port, listenError: { code: 'EADDRINUSE', port }, missingKeys: ['bad'], browserDevices: [] })
    const repaired = await phone.status({ kind: 'listen', address: '127.0.0.1' })
    expect(repaired.port).not.toBe(port)
    const link = await connectWebSocket('ws://127.0.0.1:' + repaired.port, {
      macId: host, phoneId: 'good', key, onMessage() {},
    })
    link.close()
  } finally {
    await engine.close()
    saved.clear()
  }
})

it('publishes only the custom profile when Gemini is already a route', () => {
  const settings = { providerKeys: {}, preventSleep: false, idleSleep: false, customProviders: [
    { id: 'gemini', name: 'Proxy', protocol: 'openai-chat' as const, baseUrl: 'https://example.invalid', defaultModel: 'custom' },
  ] }
  expect(phoneCatalog(settings, []).profiles.filter(p => p.routeId === 'gemini')).toEqual([{ routeId: 'gemini', model: 'custom' }])
})

function desktop(directory:string){
  return extensionHost([entry],{
    directory,store:fileSettings(directory),
    desktop:{catalogChanged:new Set()} as never,
    keychain:{get:vi.fn(),set:vi.fn(),delete:async ref=>{saved.delete(ref.account)}},
    t:zh=>zh,open:vi.fn(),publish:vi.fn(),notify:vi.fn(),
  })
}

it('keeps a paired phone connected on desktop quit, clears all keys on explicit erase and pairs again',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'sh-erase-'))
  saved.clear()
  const server=await startEngine(dir.path)
  const first=desktop(dir.path)
  const second=desktop(dir.path)
  try{
    await first.initialize()
    const session=await pair(dir.path)
    const identity=invite.host
    await first.stop()
    expect(server.extensions.has('phone')).toBe(true)
    expect(await phonePairing(dir.path,()=>{}).devices()).toEqual(['phone'])
    expect(await (await import('../../main/extension-control')).connectedClients(dir.path,'phone')).toBe(1)
    await second.initialize()
    saved.set('deployment','test')
    await second.manage('phone','disable')
    await session.closed
    expect(saved.size).toBe(3)
    await second.manage('phone','clear')
    expect(saved.size).toBe(0)
    await second.manage('phone','enable')
    expect(await phonePairing(dir.path,()=>{}).devices()).toEqual([])
    const fresh=await pair(dir.path)
    expect(invite.host===identity).toBe(false)
    fresh.close()
  }finally{
    await second.stop()
    await server.close()
    saved.clear()
  }
})

async function pair(directory:string){
  const mac=Promise.withResolvers<Extract<PairState,{kind:'verify'}>>()
  const mobile=Promise.withResolvers<Check>()
  const device=phonePairing(directory,event=>{if(event.kind==='verify')mac.resolve(event)})
  let receipt:string|undefined
  await device.start()
  expect(invite.name).toBe((await import('node:os')).hostname())
  const phone = new Pairing({ role: 'phone', invitationKey: Buffer.from(invite.invitationKey, 'base64'),
    onCheck: mobile.resolve, async save(key) { receipt = key.toString('base64') } })
  const initial = Promise.withResolvers<void>()
  const confirmed = Promise.withResolvers<void>()
  const link = connectWebSocket(invite.candidates[0].address, {
    phoneId: 'phone', macId: invite.host, pairing: phone, onMessage(value) {
      if (!value || typeof value !== 'object' || !('type' in value)) return
      if (value.type === 'phone.summary' && 'more' in value && !value.more) initial.resolve()
      if (value.type === 'phone.probe') confirmed.resolve()
    },
  })
  const [left, right] = await Promise.all([mac.promise, mobile.promise])
  expect(left.code === right.code).toBe(true)
  device.confirm(left.code)
  expect(saved.size).toBe(0)
  right.confirm()
  const session = await link
  session.send({ type: 'hello', client: 'mobile', versions })
  await initial.promise
  expect(saved.has(invite.host + '/phone')).toBe(false)
  session.send({ type: 'phone.probe' })
  await confirmed.promise
  expect(!!receipt && saved.get(invite.host + '/phone') === receipt).toBe(true)
  device.close()
  return session
}
