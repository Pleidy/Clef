import { lstatSync, readdirSync, readFileSync, realpathSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { LocalIndex, desktopWindows } from './metrics-index'
import type { MetricSettings, MetricSource } from '../ports'

const {directory,home}=workerData
const index=new LocalIndex(join(directory,'metrics-v1.sqlite'))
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

function publish() {
  const result=index.summary(Date.now(),settings.codexQuota)
  if(settings.desktopQuota) {
    try {
      const path=join(claude,'plan-usage-history.json')
      const stat=lstatSync(path)
      if(stat.isFile()&&stat.size<8*1024*1024)
        result.quotas.push(...desktopWindows(JSON.parse(readFileSync(path,'utf8')),Date.now()))
    } catch { /* no local history yet */ }
  }
  port.postMessage({version,result:{...result,errors}})
  dirty=false
}

function schedule() {
  if(work||debounce)return
  debounce=setTimeout(()=>{
    debounce=undefined
    if(reload)scan()
    else step()
  },800)
}
function observe(root:string,quota=false) {
  try {
    const w=watch(root,{recursive:!quota},(event,name)=>{
      if(quota){
        if(name!=='plan-usage-history.json')return
        dirty=true
      } else {
        if(name&&!name.endsWith('.jsonl')&&event!=='rename')return
        const path=name?join(root,name):''
        if(!files.has(path)||event==='rename')reload=true
        else updates.add(path)
      }
      schedule()
    })
    w.on('error',()=>{w.close();errors++})
    watches.push(w)
  } catch { errors++ }
}
function collect(folder:string,sources:Set<MetricSource>) {
  try {
    for(const entry of readdirSync(folder,{withFileTypes:true})) {
      const file=join(folder,entry.name)
      if(entry.isDirectory())collect(file,sources)
      else if(entry.isFile()&&file.endsWith('.jsonl')){
        const set=files.get(file)??new Set()
        for(const s of sources)set.add(s)
        files.set(file,set)
      }
    }
  }catch{errors++}
}
function scan(){
  for(const watcher of watches.splice(0))watcher.close()
  files=new Map()
  reload=false
  dirty=true
  errors=0
  updates.clear()
  const roots=new Map<string,Set<MetricSource>>()
  for(const source of Object.keys(settings.sources) as MetricSource[]){
    if(!settings.sources[source]||!settings.all)continue
    for(const path of settings.folders[source]){
      try{
        const root=realpathSync(path)
        const set=roots.get(root)??new Set()
        set.add(source)
        roots.set(root,set)
      } catch { /* optional source is not installed */ }
    }
  }
  for(const [root,set] of roots){
    observe(root)
    collect(root,set)
  }
  if(settings.desktopQuota)observe(claude,true)
  index.select(files)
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
    } catch {errors++}
    if(performance.now()-start>12)break
  }
  if(updates.size)work=setTimeout(step,24)
  else {
    if(dirty)publish()
    if(reload)schedule()
  }
}

port.on('message',msg=>{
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
