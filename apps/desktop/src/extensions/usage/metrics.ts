import type { SessionRow } from '../../ports'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { cpus } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Worker } from 'node:worker_threads'
import { dialog, shell } from 'electron'
import { defaults, mergeSettings } from './source-defaults'
import { duration, windowSpeed, speedChart, windowMs, windowRate, type SpeedTrace } from './metric-speed'
import { systemMemory } from './tray-metrics'
import type { Sample } from './usage-source'
import { critical, metricSources, sourceIds, quotaKey, runningCount } from './metric-sources'
import { agyQuota } from '@clef/usage'
import type { UsageReport } from '@clef/contracts'
import type { MetricCommand, MetricFlag, MetricSnapshot, MetricSource, NativeStats, MeterQuota } from './types'
import type { shellLink } from '../../main/link'
import { externalAgents, freshWindows, localDay, quotaExpired, manualRead, totals, trafficSample } from './meter'

const exec=promisify(execFile)
const empty=():NativeStats=>({daily:{},files:{},current:[],quotas:[],busy:false,errors:0})
type Live={turnId:string;session:string;native?:string;at:number;start:number;output:number;provider:string;model?:string;effort?:string}
function ticks(){
  let idle=0,sum=0
  for(const {times} of cpus()){
    idle+=times.idle
    sum+=times.user+times.nice+times.sys+times.irq+times.idle
  }
  return {idle,sum}
}
export function monitor(mainDirectory:string,directory:string,home:string,link:ReturnType<typeof shellLink>,summaries:Map<string,SessionRow>,popup:()=>boolean,
    changed:(snapshot:MetricSnapshot,details:boolean)=>void) {
  const file=join(directory,'local-metrics.json')
  // Publish only the windows enabled on this Mac. The phone never needs the usage index.
  const quotaFile=join(directory,'quota-windows.json')
  let published:string|undefined
  function publishQuotas(rows:MeterQuota[]){
    const data=JSON.stringify(rows.filter(q=>!q.stale && q.usedPercent!=null)
      .map(({routeId,family,window,usedPercent,resetsAt,updatedAt})=>({routeId,family,window,usedPercent,resetsAt,updatedAt})))
    if(data===published)return
    try{
      writeFileSync(quotaFile+'.tmp',data,{mode:0o600})
      renameSync(quotaFile+'.tmp',quotaFile)
      published=data
    }catch{ /* Retry with the next metrics update. */ }
  }
  const settings=defaults(home)
  let manual:MeterQuota[]=[], report:UsageReport|undefined
  const s:MetricSnapshot={settings,rate:0,peak:0,cpu:null,memory:null,trend:[],traffic:[],networkError:false,networkReady:false,agents:[],
    running:0,updated:0,data:empty(),quotas:[],cooldown:0,message:'',...totals(undefined,empty(),Date.now())}
  try{
    const saved=JSON.parse(readFileSync(file,'utf8'))
    if(saved.settings?.sources&&saved.settings?.folders)Object.assign(settings,mergeSettings(home,saved.settings))
    if(Number.isSafeInteger(saved.cooldown))s.cooldown=saved.cooldown
    if(Array.isArray(saved.manual))manual=saved.manual
    if(saved.message==='paused')s.message='paused'
  }catch{ /* first start */ }
  function save(){
    if(stopped)return
    writeFileSync(file+'.tmp',JSON.stringify({settings,manual,cooldown:s.cooldown,message:s.message}),{mode:0o600})
    renameSync(file+'.tmp',file)
  }
  let suspended=false,stopped=false,version=0
  let worker:Worker|undefined, spans:[string,number,number][]=[]
  let day=localDay(Date.now()), lastTick=0
  let pending:NodeJS.Timeout|undefined, loading=false, lastLoad=0
  let network:ReturnType<typeof trafficSample>|undefined
  let sampleTimer:NodeJS.Timeout|undefined
  let sampleAbort:AbortController|undefined
  const manualAbort=new AbortController()
  function readProcess(file:string,args:string[],options:{timeout:number;maxBuffer:number;signal:AbortSignal}){
    const result=exec(file,args,{...options,encoding:'utf8'})
    trackExit(new Promise(resolve=>result.child.once('close',()=>resolve())))
    return result
  }
  let lastCount=0
  let sequence=0
  const live=new Map<string,Live&{trace:SpeedTrace;sid?:string}>()
  let recentAgents:Map<string,Sample['agents'][number]>|undefined
  let sampleSince:number|undefined, counters:Sample['counters']=[]
  let latest=new Map<string,SpeedTrace>(),networkMs=0
  const identify=(name:string)=>sourceIds.find(id=>name===id||name===metricSources[id][0]||name.startsWith(metricSources[id][0]+' · '))
  function sample():Sample{
    const agents:Sample['agents']=[]
    const bound=new Set<string>()
    for(const r of live.values()){
      const id=r.sid??r.turnId,trace=latest.get(id),row=known.get(r.turnId)
      const source=trace?.source??identify(row?.provider??r.provider)
      bound.add(id)
      if(source&&settings.sources[source])agents.push({source,at:r.at,phase:row?.pending||row?.state==='waiting'?'waiting':trace?.phase??'generating',model:row?.model??r.model})
    }
    if(recentAgents)for(const [sid,a] of recentAgents){
      if(!bound.has(sid)&&settings.sources[a.source])agents.push(a)
    }
    else for(const a of s.data.current){
      if(a.sid&&bound.has(a.sid))continue
      const source=identify(a.name)
      if(source&&settings.sources[source])agents.push({source,at:a.at,phase:a.phase,model:a.model})
    }
    const traces=[...latest.values()].filter(t=>t.source&&settings.sources[t.source])
    const traffic=network&&s.networkReady?{at:network.at,ms:networkMs,rows:s.traffic.flatMap(r=>{
      const source=identify(r.name)
      return source&&settings.sources[source]?[{source,rx:r.rx,tx:r.tx}]:[]
    })}:undefined
    return {sourceIds,windowSpeed,counters,traces,agents,network:settings.enabled&&settings.network,error:s.networkError,traffic}
  }
  function reporting(since?:number){
    recentAgents=undefined
    sampleSince=since
    counters=[]
    worker?.postMessage({sampleSince})
  }
  let speeds=new Map<string,SpeedTrace>()
  let speedTick:NodeJS.Timeout|undefined
  const known=new Map<string,SessionRow>()
  // The local history snapshot may be up to 30s old. Exclude newly bound turns
  // immediately and release those transient spans as their live meters close.
  function currentSpans(){
    const extra:[string,number,number][]=[]
    for(const item of live.values())if(item.native)extra.push([item.native,item.start,0])
    return [...spans,...extra]
  }
  function update(detail=false,notify=false){
    if(stopped||suspended)return
    const now=Date.now()
    if(day!==localDay(now)){day=localDay(now);s.peak=0;s.trend=[];detail=true}
    if(detail){
      Object.assign(s,totals(report,s.data,now))
      s.updated=now
    }
    s.quotas=freshWindows([...(report?.quotas??[]),...s.data.quotas,...manual].filter(q=>{
      if(q.routeId==='codex')return settings.codexQuota&&settings.sources.codex
      if(q.routeId==='agy')return settings.agyQuota&&settings.sources.agy
      if(q.routeId==='Claude Desktop')return settings.desktopQuota&&settings.sources.desktop
      if(q.routeId==='claude')return settings.sources.claude
      return true
    }),now)
    if(detail)publishQuotas(s.quotas)
    const traces=new Map(speeds)
    const bound=new Set<string>()
    s.agents=[...live.values()].map(r=>{
      const row=known.get(r.turnId)
      const sid=r.sid??r.turnId
      bound.add(sid)
      const raw=speeds.get(sid)
      const native=s.data.current.find(a=>a.sid===sid)
      // Prefer the original per-request intervals over cumulative engine counters.
      let trace=raw&&Math.max(raw.start??0,raw.samples.at(-1)?.at??0)>=r.start?raw:r.trace
      const phase=row?.pending||row?.state==='waiting'?'waiting':trace.phase??native?.phase??'generating'
      if(phase!=='generating'&&trace.start)trace={...trace,start:undefined}
      traces.set(sid,trace)
      return {session:r.session,turnId:r.turnId,start:r.start,title:row?.title??r.provider,model:row?.model??r.model,effort:r.effort,provider:row?.provider??r.provider??'Clef',
        phase,at:r.at,...windowRate(trace,now)}
    })
    s.agents.push(...externalAgents(s.data.current.filter(a=>!a.sid||!bound.has(a.sid)),now,speeds))
    latest=traces
    let rate=0,estimated=false,advance=false
    for(const trace of traces.values()){
      const value=windowRate(trace,now)
      rate+=value.rate
      estimated ||= value.estimated
      advance ||= value.rate>0||(trace.samples.at(-1)?.at??0)>now-windowMs||
        !!trace.start&&now-trace.start<windowMs
    }
    s.rate=Math.round(rate)
    s.estimated=s.rate>0&&estimated
    if(detail||now-lastTick>=950||!advance&&s.trend.at(-1)){
      lastTick=now
      const chart=speedChart([...traces.values()],now)
      s.trend=chart.trend
      s.peak=Math.max(s.peak,chart.peak)
    }
    // Advance partial windows in memory. No new filesystem, engine or network calls.
    if(advance&&!speedTick) speedTick=setTimeout(()=>{speedTick=undefined;update()},500)
    const count=runningCount(s)
    changed(s,detail||notify||lastCount!==count)
    lastCount=count
  }
  const exits=new Set<Promise<void>>()
  function trackExit(exit:Promise<void>){
    exits.add(exit)
    void exit.then(()=>exits.delete(exit))
  }
  function closeWorker(){
    worker?.postMessage({stop:true})
    worker=undefined
  }
  function start(){
    if(stopped||suspended)return
    version++
    if(!settings.all){
      closeWorker()
      counters=[]
      recentAgents=undefined
      speeds.clear()
      s.data=empty()
      update(true)
      return
    }
    if(!worker){
      if(sampleSince!=null)sampleSince=Date.now()
      const w=worker=new Worker(join(mainDirectory,'metrics-worker.js'),{workerData:{directory,home}})
      trackExit(new Promise(resolve=>w.once('exit',()=>resolve())))
      w.on('message',msg=>{
        if(w!==worker||msg.version!==version)return
        if(msg.sample&&msg.sample.since===sampleSince){
          counters=msg.sample.counters
          recentAgents=msg.sample.agents
        }
        speeds=msg.speeds
        s.data=msg.result
        update(true)
      })
      w.on('error',()=>{
        if(worker!==w)return
        worker=undefined
        s.data.busy=false
        s.data.errors++
        update(true)
      })
    }
    s.data.busy=true
    worker.postMessage({settings,version,sampleSince,spans:currentSpans()})
    update(true)
  }
  async function load(){
    pending=undefined
    if(stopped||suspended)return
    if(loading){invalidate();return}
    lastLoad=Date.now()
    loading=true
    try{
      const [r,n]=await Promise.all([link.query({type:'provider.admin',requestId:randomUUID(),command:{kind:'usage'}}),
        link.item('metrics/native').catch(()=>undefined)])
      if(r.kind==='usage')report=r
      if(Array.isArray(n)){
        spans=n as typeof spans
        worker?.postMessage({spans:currentSpans()})
      }
      update(true)
    }catch{ /* service reconnect will refresh */ }
    finally{loading=false}
  }
  function invalidate(){
    if(!pending&&!stopped&&!suspended)pending=setTimeout(load,Math.max(600,lastLoad+30000-Date.now()))
  }
  let fetching=false
  async function active(){
    if(fetching||!s.running||suspended||stopped)return
    fetching=true
    try{
      const items=await link.item('metrics/live') as Live[]
      if(suspended||!s.running||!Array.isArray(items))return
      const ids=new Set(items.map(i=>i.turnId))
      for(const id of known.keys())if(!ids.has(id))known.delete(id)
      for(const row of summaries.values())if(ids.has(row.turnId))known.set(row.turnId,row)
      let spansChanged=false
      for(const [id,item] of live)if(!ids.has(id)){
        if(item.native)spansChanged=true
        live.delete(id)
      }
      for(const i of items){
        const prev=live.get(i.turnId)
        if(i.native&&i.native!==prev?.native)spansChanged=true
        if(prev?.at===i.at&&prev.native===i.native&&prev.output===i.output)continue
        const sid=i.native?createHash('sha256').update(i.native).digest('hex').slice(0,32):undefined
        const trace:SpeedTrace=prev?.trace??{source:identify(i.provider),samples:[],inferred:true}
        const out=i.output-(prev?.output??0)
        const ms=duration(trace.samples.at(-1)?.at??i.start,i.at)
        if(out>0&&ms){
          trace.samples=trace.samples.filter(s=>s.at>i.at-45000)
          trace.samples.push({at:i.at,ms,out})
        }
        live.set(i.turnId,{...i,trace,sid})
      }
      if(spansChanged)worker?.postMessage({spans:currentSpans()})
      update()
    }catch{live.clear()}finally{fetching=false}
  }
  let tick:NodeJS.Timeout|undefined, last:ReturnType<typeof ticks>|undefined
  function syncSystem(){
    const needed=settings.floating||settings.enabled&&(settings.cpu||settings.memory||popup())
    if(tick&&needed===!!last)return
    clearInterval(tick)
    last=needed?ticks():undefined
    s.memory=needed?systemMemory():null
    s.cpu=null
    tick=setInterval(system,needed?5000:30000)
  }
  function system(){
    if(suspended||stopped)return
    const {cpu,memory}=s
    syncSystem()
    if(last){
      const current=ticks()
      if(current.sum>last.sum)s.cpu=Math.max(0,Math.round(100*(1-(current.idle-last.idle)/(current.sum-last.sum))))
      last=current
      s.memory=systemMemory()
    }
    const now=Date.now()
    const expired=s.quotas.some(q=>!q.stale&&quotaExpired(q,now))
    if(cpu===s.cpu&&memory===s.memory&&!expired&&day===localDay(now)&&!s.agents.length&&!live.size&&!s.data.current.length)return
    update(expired,critical(cpu)!==critical(s.cpu)||critical(memory)!==critical(s.memory))
  }
  // Use a baseline immediately, then one short interval for the first rate.
  // Thereafter this is a single local sample every five seconds, independent of UI refreshes.
  function restartTraffic(){
    sequence++
    clearTimeout(sampleTimer)
    sampleAbort?.abort()
    network=undefined
    s.traffic=[]
    s.networkError=false
    s.networkReady=false
    if(settings.enabled&&settings.network&&!suspended&&!stopped)void sampleTraffic(sequence)
  }
  async function sampleTraffic(seq:number){
    if(seq!==sequence)return
    const controller=sampleAbort=new AbortController()
    try{
      const r=await readProcess('/usr/bin/nettop',['-P','-n','-x','-L','1','-J','bytes_in,bytes_out'],
        {timeout:3000,maxBuffer:1024*1024,signal:controller.signal})
      if(seq!==sequence)return
      s.networkReady=network!==undefined
      const at=Date.now()
      networkMs=network?at-network.at:0
      network=trafficSample(r.stdout,at,network)
      s.traffic=network.traffic
      s.networkError=false
    }catch{
      if(seq!==sequence)return
      s.networkError=true
      s.networkReady=false
      s.traffic=[]
      network=undefined
    }
    sampleAbort=undefined
    sampleTimer=setTimeout(()=>void sampleTraffic(seq),s.networkError?30000:s.networkReady?5000:1000)
    update(false,true)
  }
  async function command(cmd:MetricCommand){
    if(cmd.action==='read')syncSystem()
    else if(cmd.action==='gaugeSize'){
      // While dragging, resize only the floating window. Commit on release.
      settings.gaugeSize=cmd.size
      if(!cmd.preview){
        save()
        changed(s,true)
      }
    }else if(cmd.action==='pin'){
      if(cmd.key&&!s.quotas.some(q=>quotaKey(q)===cmd.key))return s
      settings.pin=cmd.key
      if(cmd.key)settings.weekly=true
      save()
      update(true)
    }else if(cmd.action==='reveal'){
      const path=settings.folders[cmd.source][cmd.index]
      if(path&&existsSync(path))shell.showItemInFolder(path)
    }else if(cmd.action==='toggle'||cmd.action==='folder'){
      let sources=false
      if(cmd.action==='toggle'){
        if(Object.hasOwn(settings.sources,cmd.key)){
          settings.sources[cmd.key as MetricSource]=cmd.value
          sources=true
        }else{
          settings[cmd.key as MetricFlag]=cmd.value
          sources=['all','codexQuota','desktopQuota','agyQuota'].includes(cmd.key)
          syncSystem()
          if(cmd.key==='network'||cmd.key==='enabled')restartTraffic()
          if(cmd.key==='manual'&&cmd.value)s.message=''
        }
      }else{
        const folders=settings.folders[cmd.source]
        if(cmd.reset)settings.folders[cmd.source]=defaults(home).folders[cmd.source]
        else if(cmd.remove!=null){if(folders.length>1)folders.splice(cmd.remove,1)}
        else{
          const {canceled,filePaths}=await dialog.showOpenDialog({properties:['openDirectory','multiSelections']})
          if(canceled||stopped)return s
          for(const path of filePaths)if(!folders.includes(path))folders.push(path)
        }
        sources=true
      }
      save()
      if(sources){speeds.clear();s.data=empty();start()}
      else update(true)
    }else if(cmd.action==='quota'){
      await manualRead(s,Date.now(),save,async()=>{
        update(true)
        const cli=[join(home,'.local/bin/agy'),'/opt/homebrew/bin/agy','/usr/local/bin/agy'].find(p=>existsSync(p))
        if(!cli)throw Error('missing')
        const result=await readProcess(cli,['usage'],{timeout:10000,maxBuffer:128*1024,signal:manualAbort.signal})
        const quotas=agyQuota(result.stdout,Date.now()).filter(q=>q.usedPercent!=null&&q.usedPercent>=0&&q.usedPercent<=100)
        if(!quotas.length)throw Error('unavailable')
        manual=quotas.map(q=>({...q,routeId:'agy',remainingMs:null,stale:false}))
      })
      update(true)
    }else if(cmd.action==='reload'){
      start()
      invalidate()
    }
    return s
  }
  syncSystem()
  restartTraffic()
  let fast:NodeJS.Timeout|undefined
  start()
  invalidate()
  return {
    command,invalidate,sample,reporting,redraw:()=>changed(s,false),usage:()=>report,
    network:()=>settings.enabled&&settings.network,all:()=>settings.all,
    running(n:number){
      if(stopped||n===s.running)return
      s.running=n
      if(n&&!fast){fast=setInterval(active,1250);void active()}
      if(!n){clearInterval(fast);fast=undefined;live.clear();known.clear();worker?.postMessage({spans})}
      invalidate()
      update()
    },
    suspend(value:boolean){
      if(value===suspended)return
      suspended=value
      restartTraffic()
      if(value){clearTimeout(speedTick);speedTick=undefined;closeWorker()}
      else{start();invalidate()}
    },
    async stop(){
      publishQuotas([])
      stopped=true
      clearTimeout(speedTick)
      clearInterval(tick)
      clearInterval(fast)
      clearTimeout(pending)
      restartTraffic()
      manualAbort.abort()
      closeWorker()
      await Promise.all(exits)
    },
  }
}
