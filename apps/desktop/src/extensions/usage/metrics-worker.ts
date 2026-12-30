import { existsSync, lstatSync, readdirSync, realpathSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import * as registry from '../main'
import { manifest } from './manifest'
import { LocalIndex, desktopWindows } from './metrics-index'
import type { MetricSettings, MetricSource, NativeStats, MeterQuota } from './types'
import { readCache, runningServer } from './local-quotas'
import { sourceIds } from './metric-sources'
import { TranscriptWatch } from './metric-watch'
import { activitySource } from './metric-activity'
import { cooldownMs } from './meter'

const {directory,home}=workerData
const entries:{manifest:{requires:readonly string[]};ledger?:ConstructorParameters<typeof LocalIndex>[1]}[]=Object.values(registry)
const index=new LocalIndex(join(directory,'metrics-v1.sqlite'),entries.find(entry=>entry.ledger&&entry.manifest.requires.includes(manifest.id))?.ledger)
const port=parentPort!
const claude=join(home,'Library/Application Support/Claude')
const watches:FSWatcher[]=[]
let settings:MetricSettings
let version=0, errors=0, dirty=false
let debounce:NodeJS.Timeout|undefined
let work:NodeJS.Timeout|undefined
let files=new Map<string,Set<MetricSource>>()
const updates=new Set<string>()
let reload=false
const transcripts=new TranscriptWatch((path,discover)=>{
  if(discover||!files.has(path))reload=true
  else updates.add(path)
  schedule()
},()=>!!work)

const cooldownFile=join(directory,'local-status.json')
const failures=new Set<MetricSource>()
let paths:NativeStats['paths']={}
let status:MeterQuota[]=[], next=0
try{
  const cached=readCache(cooldownFile,8192)
  if(Number.isSafeInteger(cached.next)&&cached.next<=Date.now()+cooldownMs)next=cached.next
  if(Array.isArray(cached.status))status=cached.status.filter((q:MeterQuota)=>
    q?.routeId==='agy'&&q.window==='pool'&&q.source==='Antigravity')
}catch{ /* no status cached */ }
function lookup(){
  next=Date.now()+cooldownMs
  const save=()=>writeFileSync(cooldownFile,JSON.stringify({next,status}),{mode:0o600})
  try{save()}catch{return}
  void runningServer(home).then(rows=>{
    if(!rows.length||!settings.agyQuota||!settings.sources.agy)return
    status=rows
    save()
    dirty=true
    schedule()
  }).catch(()=>{ /* no running local server */ })
}
setInterval(()=>{if(settings?.agyQuota&&settings.sources.agy){dirty=true;schedule()}},cooldownMs).unref()
let cacheDirty=true, desktopQuotas:MeterQuota[]=[]
function publish(busy=false) {
  const now=Date.now()
  const {speeds,...result}=index.summary(now,settings.codexQuota&&settings.sources.codex)
  const desktop=settings.desktopQuota&&settings.sources.desktop
  const agy=settings.agyQuota&&settings.sources.agy
  if(cacheDirty){
    desktopQuotas=[]
    if(desktop)try{desktopQuotas=desktopWindows(readCache(join(claude,'plan-usage-history.json')),now)}
    catch{ /* Claude Desktop may not have written a local history yet. */ }
    cacheDirty=false
  }
  result.quotas.push(...desktopQuotas)
  if(agy){
    result.quotas.push(...status)
    if(now>=next)lookup()
  }
  const sample=index.ledger&&{since:index.ledger.since,counters:index.ledger.snapshot(),agents:index.recentAgents(now)}
  port.postMessage({version,speeds,sample,result:{...result,busy,errors,paths,failures:[...failures]}})
  dirty=busy
}

function schedule() {
  if(work||debounce)return
  debounce=setTimeout(()=>{
    debounce=undefined
    if(reload)scan()
    else step()
  },350)
}
const excluded=/(^|\/)(node_modules|\.git|worktrees|venv|cache|bin|artifacts|plugins)(\/|$)/
function observe(root:string,cache?:string) {
  try {
    const w=watch(root,{recursive:!cache},(event,name)=>{
      if(cache){
        if(name!==cache)return
        cacheDirty=dirty=true
      } else {
        if(name&&excluded.test(name))return
        if(name&&!/\.(jsonl|json|db|sqlite3?)(-wal)?$/.test(name))return
        const path=name?join(root,name.replace(/-wal$/,'')):''
        if(!files.has(path)||event==='rename')reload=true
        else updates.add(path)
      }
      transcripts.wake()
      schedule()
    })
    w.on('error',()=>{w.close();errors++})
    watches.push(w)
  } catch { errors++ }
}
function accept(source:MetricSource,path:string){
  switch(source){
    case 'agy':return /^[^/]+\/\.system_generated\/logs\/transcript\.jsonl$/.test(path)
    case 'zcode':return /(^|\/)db\.sqlite$/.test(path)
    case 'opencode':return /^opencode[^/]*\.db$/.test(path)
    case 'qoder':return /(^|\/)local\.db$/.test(path)
    case 'hermes':return /^(profiles\/[^/]+\/)?state\.db$/.test(path)
    case 'devin':return /\.(db|sqlite3?)$/.test(path)
    case 'openclaw':return /(^|\/)sessions\/[^/]+\.jsonl$|(^|\/)openclaw-agent\.sqlite$/.test(path)
    case 'gemini':return /(^|\/)chats\/session-[^/]+\.json$/.test(path)
    case 'factory':return path.endsWith('.settings.json')
    case 'openbit':return /\.(json|jsonl)$/.test(path)
    default:return path.endsWith('.jsonl')
  }
}
// Never recurse through an agent's entire installation or working copies.
function descend(id:MetricSource,path:string){
  if(excluded.test(path))return false
  switch(id){
    case 'agy':return /^[^/]+(\/\.system_generated(\/logs)?)?$/.test(path)
    case 'hermes':return /^profiles(\/[^/]+)?$/.test(path)
    case 'opencode':case 'qoder':return false
    case 'zcode':case 'devin':return path.split('/').length<=2
    case 'openclaw':return /^(agents(\/[^/]+(\/sessions)?)?|sessions)$/.test(path)
    case 'openbit':return /^(data|token_usage|records|sessions)(\/[^/]+)*$/.test(path)
    default:return path.split('/').length<=12
  }
}
function collect(root:string,source:MetricSource,parent='') {
  try {
    if(activitySource(source))transcripts.add(join(root,parent),true)
    for(const entry of readdirSync(join(root,parent),{withFileTypes:true})) {
      const path=join(parent,entry.name)
      if(entry.isDirectory()&&descend(source,path))collect(root,source,path)
      else if(entry.isFile()&&accept(source,path)){
        const file=join(root,path)
        if(!files.has(file)&&activitySource(source))transcripts.add(file,false)
        const set=files.get(file)??new Set<MetricSource>()
        set.add(source)
        files.set(file,set)
      }
    }
  }catch{errors++;failures.add(source)}
}
function scan(){
  transcripts.clear()
  for(const watcher of watches.splice(0))watcher.close()
  files=new Map()
  paths={}
  failures.clear()
  reload=false
  dirty=true
  errors=0
  updates.clear()
  const roots=new Set<string>()
  for(const source of sourceIds){
    paths[source]=settings.folders[source].map(path=>{
      try{
        const root=realpathSync(path)
        if(!lstatSync(root).isDirectory())return false
        if(!settings.sources[source]||!settings.all)return true
        const folder=source==='agy'&&!root.endsWith('/brain')?join(root,'brain'):root
        if(!existsSync(folder)||!lstatSync(folder).isDirectory())return true
        roots.add(folder)
        collect(folder,source)
        return true
      } catch { return false }
    })
  }
  transcripts.start()
  for(const root of roots)observe(root)
  const desktop=settings.desktopQuota&&settings.sources.desktop
  if(desktop&&existsSync(claude))observe(claude,'plan-usage-history.json')
  index.select(files)
  cacheDirty=true
  // Local quota files and the previous index are usable while cold history continues in chunks.
  if(files.size)publish(true)
  for(const path of files.keys())updates.add(path)
  step()
}
function step(){
  work=undefined
  const start=performance.now()
  for(const file of updates){
    updates.delete(file)
    try{
      const r=index.read(file,files.get(file)!.values().next().value!)
      dirty ||= r.changed
      if(r.more)updates.add(file)
    } catch {errors++;dirty=true;for(const id of files.get(file)??[])failures.add(id)}
    if(performance.now()-start>12)break
  }
  if(updates.size)work=setTimeout(step,24)
  else {
    if(dirty)publish()
    if(reload)schedule()
  }
}

port.on('message',msg=>{
  if(msg.stop){index.db.close();process.exit(0)}
  if('sampleSince' in msg){
    index.sampleFrom(msg.sampleSince)
    if(!msg.settings){
      if(index.ledger&&settings)publish(!!work)
      return
    }
  }
  if(msg.spans)index.setNative(msg.spans)
  if(msg.settings){
    settings=msg.settings
    version=msg.version
    clearTimeout(work)
    clearTimeout(debounce)
    debounce=undefined
    scan()
  }else if(settings){
    dirty=true
    schedule()
  }
})
