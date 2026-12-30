import { randomUUID } from 'node:crypto'
import { mkdtempDisposableSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fileSettings } from '../../main/settings'
import { keychainServices } from '../../resources'
import { desktopHandler } from '../../main/ipc'
import { extensionHost } from '../../main/extensions'
import entry from './main'
import { phonePort } from './settings'

vi.mock('electron',()=>({clipboard:{}}))
const testRelay=vi.hoisted(()=>vi.fn(async()=>({status:'connected',path:'relay',latencyMs:17})))
vi.mock('./relay',()=>({relaySettings:()=>({
  testRelay,reloadRelay:vi.fn(),watchRelay:async()=>({closed:new Promise(()=>{}),close(){}}),
})}))
async function shell(){
  const dir=mkdtempDisposableSync(join(tmpdir(), 'sh-settings-'))
  const directory=dir.path
  const store=fileSettings(directory)
  const secrets=new Map<string,string>()
  const keychain={get:vi.fn(),async set(ref:{service:string},value:string){secrets.set(ref.service,value)}}
  const extensions=extensionHost([{...entry,engine:false}],{
    directory,store,keychain,desktop:{catalogChanged:new Set()} as never,publish:vi.fn(),open:vi.fn(),notify:vi.fn(),t:zh=>zh,
  })
  await extensions.initialize()
  onTestFinished(async()=>{await extensions.stop();dir.remove()})
  const page='file:///test/renderer/index.html'
  const owner={mainFrame:{url:page}}
  const handle=desktopHandler(owner,page,{extensions,store,keychain,engine:undefined!,sessions:undefined!,subscribeCounts:vi.fn()})
  const call=async(body:{method:string;[key:string]:unknown})=>{
    const data=body.method==='saveProviderKey'?body:{method:'extension',id:'phone',command:body}
    return JSON.parse(await handle({sender:owner,senderFrame:owner.mainFrame},JSON.stringify(data)))
  }
  return {directory,store,secrets,keychain,call}
}

it('rejects open-ended requests, extra fields and credentials in relay URLs', async () => {
  const { call, secrets } = await shell()
  const password = randomUUID()
  for (const body of [
    { method: 'invoke' },
    { method: 'subscribeCounts', stream: 'private' },
    { method: 'saveRelay', address: 'ws://relay.example.com', password },
    { method: 'saveRelay', address: `wss://${password}@relay.example.com`, password }
  ]) {
    const reply = await call(body)
    expect(Boolean(reply.error)).toBe(true)
    expect(JSON.stringify(reply).includes(password)).toBe(false)
  }
  expect(secrets.size).toBe(0)
})

it('allocates a port once and persists it with sleep policies off', async () => {
  const { directory, store, call } = await shell()
  expect(await store.read()).toEqual({ providerKeys: {}, preventSleep: false, idleSleep: false })
  const allocate = vi.fn().mockResolvedValueOnce(50123)
  expect(await phonePort(store, allocate)).toBe(50123)
  expect(await phonePort(fileSettings(directory), allocate)).toBe(50123)
  expect(allocate).toHaveBeenCalledTimes(1)
  expect((await call({ method: 'preparePairing' })).value).toBe(50123)
})

it('writes only references, forwards the stored relay and keeps secrets out of IPC replies', async () => {
  const { directory, call, secrets, keychain } = await shell()
  const address = 'wss://relay.example.com'
  const password = randomUUID()
  const key = randomUUID()
  const relay = { address, passwordRef: { service: keychainServices.relay, account: 'deployment' } }
  await call({ method: 'saveRelay', address, password })
  await call({ method: 'saveProviderKey', provider: 'custom', key })
  expect(secrets.get(keychainServices.relay) === password).toBe(true)
  expect(secrets.get(keychainServices.provider) === key).toBe(true)

  const file = await readFile(join(directory, 'settings.json'), 'utf8')
  expect(file.includes(password) || file.includes(key)).toBe(false)
  expect(JSON.parse(file)).toMatchObject({
    relay, providerKeys: { custom: { service: keychainServices.provider, account: 'custom' } }
  })
  expect((await call({ method: 'getSettings' })).value).toEqual({ relayAddress: address, phonePort: null })
  expect((await call({ method: 'testRelay' })).value).toEqual({ status: 'connected', path: 'relay', latencyMs: 17 })
  expect(testRelay).toHaveBeenCalledOnce()

  keychain.set = async () => { throw new Error(password) }
  const reply = await call({ method: 'saveRelay', address, password })
  expect(Boolean(reply.error)).toBe(true)
  expect(JSON.stringify(reply).includes(password)).toBe(false)
})
