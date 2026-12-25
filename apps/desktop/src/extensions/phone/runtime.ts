import { clipboard } from 'electron'
import { PhoneCatalog, type RelayStatus } from '@clef/contracts'
import { z } from 'zod'
import relayInstructions from '../../../../../packages/relay/DEPLOY.txt?raw'
import type { Context } from '../../main/extensions'
import { connectedClients } from '../../main/extension-control'
import { relaySettings } from './relay'
import { phonePairing, phoneAddresses } from './phone'
import { phonePort, saveRelay } from './settings'

const id=z.string().min(1)
const relayAddress = z.url({ protocol: /^wss$/ }).pipe(z.string().refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.search && !url.hash
}))

const request=z.discriminatedUnion('method',[
  z.strictObject({method:z.enum(['connected','cancelPair','relayStatus'])}),
  z.strictObject({ method: z.literal('getSettings') }),
  z.strictObject({ method: z.literal('preparePairing') }),
  z.strictObject({ method: z.literal('saveRelay'), address: relayAddress, password: z.string().min(1) }),
  z.strictObject({ method: z.literal('testRelay') }),
  z.strictObject({ method: z.literal('revokeRelay'), deviceId: z.string().min(1) }),
  z.strictObject({ method: z.literal('copyRelayInstructions') }),
  z.strictObject({ method: z.literal('phoneSettings'), address: id.optional() }),
  z.strictObject({ method: z.literal('devices'), action: z.strictObject({ kind: z.enum(['revoke', 'readOnly']), deviceId: id }).optional() }),
  z.strictObject({ method: z.literal('publishPhoneCatalog'), catalog: PhoneCatalog }),
  z.strictObject({ method: z.literal('startPair'), address: id.optional(), copied: z.boolean().optional() }),
  z.strictObject({ method: z.literal('confirmPair'), code: id }),
])

export function startPhone({desktop,directory,store,keychain,publish}:Context) {
  const phone=phonePairing(directory,pair=>publish({pair}))
  const engine=relaySettings(directory)
  let status:RelayStatus|undefined
  let watch:ReturnType<typeof engine.watchRelay>|undefined
  function connected(){
    void watch?.then(link=>link.close(),()=>{})
    const current=watch=engine.watchRelay(relay=>{
      status=relay
      publish({relay})
    })
    const offline=()=>{
      if(watch!==current)return
      status={type:'relay.status',status:'error',reason:'network',devices:[]}
      publish({relay:status})
    }
    void current.then(link=>link.closed.then(offline),offline)
  }
  connected()
  desktop.catalogChanged.add(phone.catalogChanged)
  return {
    provide:phone,
    connected,
    windowClosed:phone.cancel,
    async stop(){
      desktop.catalogChanged.delete(phone.catalogChanged)
      phone.close()
      const closing=watch
      watch=undefined
      await closing?.then(link=>link.close(),()=>{})
    },
    async command(value:unknown){
      const call=request.parse(value)
      switch(call.method){
        case 'connected':return connectedClients(directory,'phone')
        case 'relayStatus':return status
        case 'devices': return phone.manage(call.action)
        case 'phoneSettings': {
          const state = await phone.status(call.address ? { kind: 'listen', address: call.address } : { kind: 'list' })
          return { ...state, addresses: phoneAddresses() }
        }
        case 'publishPhoneCatalog': return phone.devices(call.catalog)
        case 'startPair': return phone.start(call.address, call.copied)
        case 'confirmPair': return phone.confirm(call.code)
        case 'cancelPair': return phone.cancel()
        case 'getSettings': {
          const { relay, phonePort } = await store.read()
          return { relayAddress: relay?.address ?? '', phonePort: phonePort ?? null }
        }
        case 'preparePairing':
          return phonePort(store)
        case 'saveRelay':
          await saveRelay(store, keychain, call.address, call.password)
          await engine.reloadRelay()
          return
        case 'revokeRelay':
          return engine.revokeRelay(call.deviceId)
        case 'copyRelayInstructions':
          return clipboard.writeText(relayInstructions)
        case 'testRelay': {
          const { relay } = await store.read()
          if (!relay) return { status: 'unavailable' }
          const result = await engine.testRelay()
          return result.status === 'connected'
            ? { status: result.status, path: result.path, latencyMs: result.latencyMs }
            : { status: result.status, reason: result.reason }
        }
      }
    },
  }
}
