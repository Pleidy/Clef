import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keychainServices, MissingKey, type macKeychain } from '@clef/keychain'
import type { ExtensionStates, Settings, SettingsStore } from '../ports'
import { related, type Manifest } from '../extensions/manifest'
import type { UsageLedger, UsageSource } from './usage-source'

type Context = {
  directory:string
  keychain:ReturnType<typeof macKeychain>
  usage:UsageSource
  open():void
  publish(value:unknown):void
  notify(title:string, body:string):void
  t(zh:string,en:string):string
}
type Runtime = {
  command?(value:unknown):unknown
  suspend?(paused:boolean):void | Promise<void>
  alarm?():string | undefined
  stop(quitting:boolean):Promise<void>
}
export type MainExtension = {
  manifest:Manifest
  initial(settings:Settings,directory:string):boolean
  start?(context:Context):Runtime | Promise<Runtime>
  accounts?(directory:string,service:string):string[]
  ledger?:new (since:number)=>UsageLedger
}
type Host = Omit<Context,'open'|'publish'|'notify'> & {
  store:SettingsStore
  open(id:string):void
  notify(id:string,title:string,body:string):void
  publish(channel:string,value:unknown):void
}

export function extensionHost(entries:MainExtension[], host:Host) {
  const {directory,store,keychain,publish} = host
  const file = join(directory,'extensions.json')
  const manifests = entries.map(e=>e.manifest)
  const registry = new Map(entries.map(e=>[e.manifest.id,e]))
  const running = new Map<string,Runtime>()
  const states:ExtensionStates = {}
  let version = 0
  let enabled:Record<string,boolean> = {}
  function save() {
    writeFileSync(file+'.tmp',JSON.stringify({version:++version,enabled}),{mode:0o600})
    renameSync(file+'.tmp',file)
  }
  const broadcast = () => publish('extensions',states)
  function hasData({data}:Manifest, settings:Settings) {
    return data.files.some(name=>existsSync(join(directory,name))) || data.settings.some(key=>key in settings)
  }
  async function start(id:string) {
    const {manifest,start} = registry.get(id)!
    try {
      if (manifest.requires.some(key=>states[key].phase!=='running')) throw Error('dependency')
      if (start) running.set(id,await start({
        ...host,
        publish:value=>publish('extension/'+id,value),
        open:()=>host.open(id),
        notify:(title,body)=>host.notify(id,title,body),
      }))
      states[id].phase='running'
    } catch {
      states[id].phase='failed'
    }
  }
  async function initialize() {
    const settings = await store.read()
    const fresh = !existsSync(file)
    if (!fresh) ({version,enabled}=JSON.parse(readFileSync(file,'utf8')))
    const order = new Set<string>()
    for (const {manifest,initial,start} of entries) {
      const {id}=manifest
      states[id]={phase:'disabled',managed:!!start,hasData:hasData(manifest,settings)}
      if (fresh) enabled[id]=initial(settings,directory)
      if (enabled[id]) for (const key of related(manifests,id,true)) order.add(key)
    }
    for (const id of order) {
      enabled[id]=true
      states[id].phase='starting'
    }
    if (fresh) save()
    for (const id of order) await start(id)
    broadcast()
  }
  async function clear(entry:MainExtension) {
    const {id,data}=entry.manifest
    if (states[id].phase!=='disabled') return
    for (const service of data.services) {
      for (const account of entry.accounts!(directory,service)) {
        try { await keychain.delete!({service:keychainServices[service],account}) }
        catch (error) { if (!(error instanceof MissingKey)) throw error }
      }
    }
    if (data.settings.length) {
      const settings=await store.read()
      for (const key of data.settings) delete settings[key]
      await store.write(settings)
    }
    for (const name of data.files) rmSync(join(directory,name),{force:true,recursive:true})
    states[id].hasData=false
    broadcast()
  }
  async function manage(id:string,action:'enable'|'disable'|'clear') {
    const entry=registry.get(id)!
    if (!entry.start) return
    if (action==='clear') return clear(entry)
    const enable=action==='enable'
    const order=related(manifests,id,enable).filter(key=>enable ? !running.has(key) && states[key].phase!=='running' : enabled[key])
    for (const key of order) states[key].phase=enable?'starting':'stopping'
    broadcast()
    if (enable) {
      for (const key of order) enabled[key]=true
      save()
      for (const key of order) await start(key)
    } else {
      const settings=await store.read()
      for (const key of order) {
        try {
          await running.get(key)?.stop(false)
          running.delete(key)
          enabled[key]=false
          states[key]={...states[key],phase:'disabled',hasData:hasData(registry.get(key)!.manifest,settings)}
        } catch {
          states[key].phase='stopFailed'
          for (const pending of order) if (states[pending].phase==='stopping') states[pending].phase='running'
          break
        }
      }
      save()
    }
    broadcast()
  }
  let pending=Promise.resolve()
  return {
    initialize,
    states:()=>states,
    manage(id:string,action:'enable'|'disable'|'clear') {
      const operation=pending.then(()=>manage(id,action))
      pending=operation.catch(()=>{})
      return operation
    },
    command:(id:string,value:unknown)=>running.get(id)?.command?.(value),
    alarm:()=>[...running.values()].find(r=>r.alarm)?.alarm?.(),
    suspend(paused:boolean) {
      for (const runtime of running.values()) void runtime.suspend?.(paused)
    },
    async stop() {
      await pending
      for (const runtime of [...running.values()].reverse()) {
        try { await runtime.stop(true) } catch { /* Continue shutting down independent extensions. */ }
      }
    },
  }
}
