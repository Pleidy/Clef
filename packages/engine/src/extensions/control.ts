import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listenUnix, type Json, type WireSession } from '@clef/wire'
import type { ShellMessage } from '@clef/contracts'
import type { openLedger } from '../ledger.ts'
import type { CommandServices } from '../commands/workspace.ts'
import { extensions } from './index.ts'

type Send=(event:ShellMessage)=>void
type Runtime={
  connected():number
  ready():void
  manage(data:Json,link:WireSession):Promise<boolean>
  subscribe(send:Send):void
  unsubscribe(send:Send):void
  stop():Promise<void>
}
export type EngineContext={
  directory:string
  ledger:Awaited<ReturnType<typeof openLedger>>
  paused():boolean
  clock?:CommandServices['clock']
}
export type EngineExtension={
  id:string
  defaultEnabled?:boolean
  start(context:EngineContext):Promise<Runtime>
  clear(directory:string):Promise<void>
}

export function engineExtensions(context:EngineContext){
  const entries=extensions.filter((e):e is EngineExtension=>!!e.start)
  const {directory}=context
  const active=new Map<string,Runtime>()
  const subscribers=new Set<Send>()
  let pending=Promise.resolve()
  let socket:Awaited<ReturnType<typeof listenUnix>>|undefined
  function read():{version:number;enabled:Record<string,boolean>}{
    try{return JSON.parse(readFileSync(join(directory,'extensions.json'),'utf8'))}
    catch{return {version:0,enabled:{}}}
  }
  async function apply(entry:EngineExtension,enable:boolean,boot=false){
    const live=active.get(entry.id)
    if(enable&&!live){
      const runtime=await entry.start(context)
      active.set(entry.id,runtime)
      for(const send of subscribers)runtime.subscribe(send)
      if(!boot)runtime.ready()
    }else if(!enable&&live){
      await live.stop()
      active.delete(entry.id)
    }
  }
  async function handle({id,version,clear,inspect}:{id:string;version:number;clear?:boolean;inspect?:boolean}):Promise<Json>{
    if(inspect)return {connected:active.get(id)?.connected()??0}
    const entry=entries.find(item=>item.id===id)!
    const saved=read()
    const enabled=saved.enabled[id]??entry.defaultEnabled??true
    if(version!==saved.version)return {version:saved.version,ok:false,enabled:active.has(id)}
    try{
      await apply(entry,enabled)
      if(clear&&!enabled)await entry.clear(directory)
      return {version,ok:true,enabled:active.has(id)}
    }catch{return {version,ok:false,enabled:active.has(id)}}
  }
  return {
    active,
    async initialize(){
      const saved=read()
      for(const entry of entries)if(saved.enabled[entry.id]??entry.defaultEnabled??true){
        try{await apply(entry,true,true)}catch{console.error(entry.id,'startup failed')}
      }
    },
    async ready(){
      for(const runtime of active.values())runtime.ready()
      if(!entries.length)return
      socket=await listenUnix(join(directory,'com.clef.extensions.v1.sock'),{
        onSession(){},
        onMessage(data,session){
          pending=pending.then(async()=>{
            session.send(await handle(data as Parameters<typeof handle>[0]))
          }).catch(()=>session.close())
        },
      })
    },
    async manage(data:Json,session:WireSession){
      for(const runtime of active.values())if(await runtime.manage(data,session))return true
      return false
    },
    subscribe(send:Send){
      subscribers.add(send)
      for(const runtime of active.values())runtime.subscribe(send)
    },
    unsubscribe(send:Send){
      subscribers.delete(send)
      for(const runtime of active.values())runtime.unsubscribe(send)
    },
    async close(){
      await socket?.close()
      await pending
      for(const [id,runtime] of active){
        await runtime.stop()
        active.delete(id)
      }
    },
  }
}
