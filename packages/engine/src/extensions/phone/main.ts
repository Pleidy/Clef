import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { keychainServices, macKeychain, MissingKey, type KeyRef } from '@clef/keychain'
import { PhoneAdmin, type ShellMessage } from '@clef/contracts'
import type { Json, WireSession } from '@clef/wire'
import type { EngineContext } from '../control.ts'
import { phoneServer } from './index.ts'
import { relayClient } from './relay-client/index.ts'

export const id='phone'

export async function start({directory,ledger,paused,clock}:EngineContext){
  let stopping=false
  const mobile=await phoneServer(directory,ledger,()=>stopping||paused(),clock)
  const relay=relayClient(directory,{
    onSession(session){
      if(mobile.device(session.phoneId!))return mobile.listener.onSession(session,true)
      session.close()
    },
    onMessage(data,session){
      if(mobile.device(session.phoneId!))return mobile.listener.onMessage(data,session)
      session.close()
    },
  },undefined,mobile.revoke)
  mobile.useRelay(relay)
  if(paused())await mobile.activate()
  return {
    relay,connected:mobile.connected,
    ready(){void relay.reload()},
    subscribe:mobile.subscribe,
    unsubscribe(send:(message:ShellMessage)=>void){mobile.watchers.delete(send)},
    async manage(data:Json,link:WireSession){
      if(stopping)return false
      if(relay.manage(data,link))return true
      if(!data||typeof data!=='object'||!('type' in data)||data.type!=='phone.manage')return false
      const message=PhoneAdmin.parse(data)
      let closed=false
      const notify=(notice:Json)=>{if(!closed)link.send(notice)}
      void link.closed.then(()=>{closed=true;mobile.detach(notify)})
      await mobile.manage(message,notify)
      return true
    },
    async stop(){
      stopping=true
      await ledger.serial(async()=>{})
      await relay.close()
      await mobile.close()
    },
  }
}

export async function clear(directory:string){
  const keys=macKeychain()
  const refs=new Map<string,KeyRef>()
  function read(name:string){
    const file=join(directory,name)
    if(existsSync(file))return JSON.parse(readFileSync(file,'utf8'))
  }
  for(const name of ['phones.json','phones.json.new']){
    const state=read(name)
    if(!state)continue
    refs.set(state.host,{service:keychainServices.relay,account:state.host})
    for(const {deviceId} of state.devices){
      if(state.browsers?.[deviceId])continue
      const account=state.host+'/'+deviceId
      refs.set(account,{service:keychainServices.device,account})
    }
  }
  for(const name of ['relay-devices.json','relay-devices.json.tmp']){
    for(const {keyRef} of read(name)?.devices??[]){
      if(keyRef?.service!==keychainServices.device)continue
      refs.set(keyRef.account,keyRef)
      const [host,id]=keyRef.account.split('/')
      if(id)refs.set(host,{service:keychainServices.relay,account:host})
    }
  }
  for(const ref of refs.values()){
    try{await keys.delete!(ref)}catch(error){if(!(error instanceof MissingKey))throw error}
  }
}
