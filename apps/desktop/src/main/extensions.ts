import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keychainServices, MissingKey, type macKeychain } from '@clef/keychain'
import type { ExtensionStates, Settings, SettingsStore, SessionRow, Route, SettingsPage } from '../ports'
import { related, type Manifest } from '../extensions/manifest'
import { extensionControl } from './extension-control'
import type { DesktopNotice, ListPatch, ShellMessage, ProjectList } from '@clef/contracts'
import type { shellLink } from './link'
import type { Sessions } from './sessions'

type Desktop = {
  catalogChanged:Set<(settings:Settings,projects:ProjectList)=>Promise<void>>
  mainDirectory:string
  home:string
  link:ReturnType<typeof shellLink>
  summaries:Map<string,SessionRow>
  notices:DesktopNotice[]
  chats:ListPatch['chats']
  masterTitles:Map<string,string>
  watch(ids:string[]|null):void
  sessions():Sessions|undefined
  navigate(route:Route):void
  openLink(href:string):Promise<unknown>
  popup():boolean
  running():number
  locked():boolean
  alarm():string|undefined
}

export type Context = {
  store:SettingsStore
  directory:string
  keychain:ReturnType<typeof macKeychain>
  desktop:Desktop
  dependencies:Record<string,unknown>
  open():void
  publish(value:unknown,target?:'popup'|'window'):void
  notify(title:string, body:string):void
  t(zh:string,en:string):string
}
type Runtime = {
  provide?:unknown
  connected?():void
  offline?():void
  windowClosed?():void
  settingsChanged?():void
  message?(event:ShellMessage):void
  menu?():{items:Electron.MenuItemConstructorOptions[];tooltip:string;extraHeight:number}|undefined
  popupSettings?:SettingsPage
  activity?:{
    running(count:number):void
    invalidate():void
    changed():void
    expanded():boolean
    dispose():void
    redraw():void
    tray():{key:string;title:string;tooltip:string;image():Electron.NativeImage|undefined}
  }
  command?(value:unknown):unknown
  suspend?(paused:boolean):void | Promise<void>
  alarm?():string | undefined
  stop(quitting:boolean):Promise<void>
}
export type MainExtension = {
  engine?:boolean
  manifest:Manifest
  initial(settings:Settings,directory:string):boolean
  canResume?(directory:string):boolean
  start?(context:Context):Runtime | Promise<Runtime>
  count?(directory:string):number
  accounts?(directory:string,service:string):string[]
}
type Host = Omit<Context,'dependencies'|'open'|'publish'|'notify'> & {
  open(id:string):void
  notify(id:string,title:string,body:string):void
  publish(channel:string,value:unknown,target?:'popup'|'window'):void
}

function failure(id:string,error:unknown) {
  const message=error instanceof Error ? error.message : String(error)
  const safe=message.split(/[\r\n]/,1)[0]
    .replace(/(?:bearer|token|password|secret|key|密钥|令牌|地址).*/i,'…')
    .replace(/\S*(?::\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[\w-]+\.[a-z]{2,}\b|[\w-]{24,})\S*/gi,'…')
  console.error(id,safe)
}

export function extensionHost(entries:MainExtension[], host:Host) {
  const {directory,store,keychain,publish} = host
  const file = join(directory,'extensions.json')
  const manifests = entries.map(e=>e.manifest)
  const registry = new Map(entries.map(e=>[e.manifest.id,e]))
  const running = new Map<string,Runtime>()
  const states:ExtensionStates = {}
  let quitting=false
  let version = 0
  let enabled:Record<string,boolean> = {}
  const controls=new Map(entries.filter(e=>e.engine&&e.start).map(({manifest:{id}})=>[id,extensionControl(directory,id,()=>version)]))
  function group(id:string) {
    return related(manifests,id,true).find(key=>controls.has(key))
  }
  const syncing=new Map<string,Promise<void>>()
  function enqueue(key:string,operation:()=>Promise<void>){
    const next=(syncing.get(key)?.catch(()=>{})??Promise.resolve()).then(()=>quitting?undefined:operation())
    syncing.set(key,next)
    void next.finally(()=>{if(syncing.get(key)===next)syncing.delete(key)}).catch(()=>{})
    return next
  }
  function save() {
    writeFileSync(file+'.tmp',JSON.stringify({version:++version,enabled}),{mode:0o600})
    renameSync(file+'.tmp',file)
    for(const control of controls.values())control.reconnect()
  }
  const broadcast = () => publish('extensions',states)
  function hasData({data}:Manifest, settings:Settings) {
    return data.files.some(name=>existsSync(join(directory,name))) || data.settings.some(key=>key in settings)
  }
  async function start(id:string,synced=false) {
    const {manifest,start} = registry.get(id)!
    try {
      if (manifest.requires.some(key=>states[key].phase!=='running')) throw Error('dependency')
      const control=controls.get(id)
      if(control&&!synced&&!await control.apply(true))return
      if (start&&!running.has(id)) {
        const runtime=await start({
          ...host,
          dependencies:Object.fromEntries(manifest.requires.map(key=>[key,running.get(key)?.provide])),
          publish:(value,target)=>publish('extension/'+id,value,target),
          open:()=>host.open(id),
          notify:(title,body)=>host.notify(id,title,body),
        })
        if(quitting)return await runtime.stop(true)
        running.set(id,runtime)
      }
      states[id].phase='running'
    } catch (error) {
      failure(id,error)
      states[id].phase='failed'
    }
  }
  function initialize() {
    const settingsFile=join(directory,'settings.json')
    let settings:Settings={providerKeys:{},preventSleep:false,idleSleep:false}
    try { settings=JSON.parse(readFileSync(settingsFile,'utf8')) }
    catch { /* Use initial settings when the file is missing or unreadable. */ }
    try {
      const saved=JSON.parse(readFileSync(file,'utf8'))
      if(saved.enabled) ({version,enabled}=saved)
    } catch { /* Missing or unreadable state is derived below. */ }
    const order=new Set<string>()
    let changed=false
    for(const {manifest,initial,start,canResume,count} of entries) {
      const {id}=manifest
      states[id]={phase:'disabled',managed:!!start,hasData:hasData(manifest,settings),count:count?.(directory)}
      if(!Object.hasOwn(enabled,id)) {
        enabled[id]=initial(settings,directory)
        changed=true
      } else if(enabled[id] && canResume && !canResume(directory)) {
        enabled[id]=false
        changed=true
      }
      if(enabled[id]) for(const key of related(manifests,id,true)) order.add(key)
    }
    for(const id of order) {
      if(!enabled[id]) changed=true
      enabled[id]=true
      states[id].phase='starting'
    }
    if(changed) {
      try { save() } catch (error) { failure('extensions',error) }
    }
    const engineTasks=[...controls.keys()].map(key=>enqueue(key,async()=>{
      for(const id of order)if(group(id)===key){
        if(quitting)return
        await start(id)
        if(!quitting)broadcast()
      }
    }))
    pending=pending.then(async()=>{
      for(const id of order) {
        if(group(id))continue
        if(quitting)return
        await start(id)
        if(!quitting)broadcast()
      }
    })
    return Promise.all([pending,...engineTasks]).then(()=>{})
  }
  function disabled(id:string,settings:Settings){
    const entry=registry.get(id)!
    states[id]={...states[id],phase:'disabled',count:entry.count?.(directory),hasData:hasData(entry.manifest,settings)}
  }
  async function clear(entry:MainExtension) {
    const {id,data}=entry.manifest
    if (states[id].phase!=='disabled') return
    const control=controls.get(id)
    if(control&&!await control.apply(false,true))throw Error('clear cancelled')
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
    const order=related(manifests,id,enable).filter(key=>enable ? states[key].phase!=='running' : states[key].phase!=='disabled')
    for (const key of order) enabled[key]=enable
    save()
    for (const key of order) states[key].phase=enable?'starting':'stopping'
    broadcast()
    if (enable) {
      for (const key of order) {
        if(quitting)return
        await start(key)
      }
    } else {
      const engine=order.find(key=>controls.has(key))
      const ack=engine&&controls.get(engine)!.apply(false)
      if(ack)void ack.catch(()=>{})
      const settings=await store.read()
      for (const key of order) {
        try {
          await running.get(key)?.stop(false)
          running.delete(key)
          if(key===engine&&!await ack)return
          disabled(key,settings)
        } catch (error) {
          failure(key,error)
          states[key].phase='stopFailed'
          for (const pending of order) if (states[pending].phase==='stopping') states[pending].phase='running'
          break
        }
      }
    }
    broadcast()
  }
  let pending=Promise.resolve()
  let shutdown:Promise<void>|undefined
  return {
    initialize,
    states:()=>states,
    manage(id:string,action:'enable'|'disable'|'clear') {
      const key=group(id)
      if(key){
        if(action!=='clear'&&related(manifests,id,action==='enable').includes(key))controls.get(key)!.cancel()
        return enqueue(key,()=>manage(id,action))
      }
      const operation=pending.then(()=>quitting?undefined:manage(id,action))
      pending=operation.catch(()=>{})
      return operation
    },
    connected(){
      if(quitting)return
      for(const runtime of running.values())runtime.connected?.()
      for(const [id,control] of controls){
        if(syncing.has(id)){control.reconnect();continue}
        void enqueue(id,async()=>{
          try {
            if(!await control.apply(enabled[id]))return
            if(!enabled[id])disabled(id,await store.read())
            else {
              if(!running.has(id))await start(id,true)
              else states[id].phase='running'
              for(const key of related(manifests,id,false).reverse()){
                if(key!==id&&enabled[key]&&!running.has(key))await start(key)
              }
            }
          }catch(error){
            failure(id,error)
            states[id].phase=enabled[id]?'failed':'stopFailed'
          }
          broadcast()
        })
      }
    },
    offline(){for(const runtime of running.values())runtime.offline?.()},
    windowClosed(){for(const runtime of running.values())runtime.windowClosed?.()},
    settingsChanged(){for(const runtime of running.values())runtime.settingsChanged?.()},
    message(event:ShellMessage){for(const runtime of running.values())runtime.message?.(event)},
    menu:()=>[...running.values()].find(r=>r.menu)?.menu?.(),
    command:(id:string,value:unknown)=>running.get(id)?.command?.(value),
    activity:()=>[...running.values()].find(r=>r.activity)?.activity,
    popupSettings:()=>[...running.values()].find(r=>r.popupSettings)?.popupSettings,
    alarm:()=>[...running.values()].find(r=>r.alarm)?.alarm?.(),
    suspend(paused:boolean) {
      for (const runtime of running.values()) void runtime.suspend?.(paused)
    },
    stop() {
      return shutdown??=quit()
    },
  }
  async function quit(){
    quitting=true
    for(const control of controls.values())control.cancel()
    let timer:NodeJS.Timeout
    const limit=new Promise<void>(resolve=>{timer=setTimeout(resolve,2000)})
    try{await Promise.race([limit,stopAll()])}finally{clearTimeout(timer!)}
  }
  async function stopAll(){
    if(Object.values(states).some(s=>s.phase==='stopping'))await pending
    for (const [id,runtime] of [...running].reverse()) {
      try { await runtime.stop(true) } catch (error) { failure(id,error) }
    }
  }
}
