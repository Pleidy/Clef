import { critical, pinnedQuota, pinnedWindow, quotaKey, quotaPercent, runningCount, trafficRates } from './metric-sources'
import { windowMs, windowRate, type SpeedTrace } from './metric-speed'
import type { UsageReport } from '@clef/contracts'
import type { MeterQuota, MetricTotal, NativeStats, MetricSnapshot } from './types'

export function localDay(at:number) {
  const d=new Date(at)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
export const zero=():MetricTotal=>({input:0,output:0,cache:0,reasoning:0,count:0,ms:0,timed:0,cost:null})
export function add(a:MetricTotal,b:MetricTotal) {
  for(const key of ['input','output','cache','reasoning','count','ms','timed'] as const)a[key]+=b[key]
  if(b.cost!==null)a.cost=(a.cost??0)+b.cost
  return a
}
export function totals(report:UsageReport|undefined,data:NativeStats,now:number) {
  const history:Record<string,MetricTotal>={},total=zero()
  function accumulate(day:string,t:MetricTotal){
    add(total,t)
    if(day)add(history[day]??=zero(),t)
  }
  for(const t of report?.turns??[]){
    if(t.input==null&&t.output==null)continue
    accumulate(t.updatedAt?localDay(t.updatedAt):'',{input:t.input??0,output:t.output??0,cache:t.cacheRead??0,
      reasoning:t.reasoning??0,count:1,ms:0,timed:0,cost:t.billedUsd??t.estimatedUsd})
  }
  for(const [day,buckets] of Object.entries(data.daily))for(const b of Object.values(buckets))accumulate(day,b)
  for(const [day,timing] of Object.entries(data.nativeTiming??{}))accumulate(day,{...zero(),...timing})
  return {history,total,today:history[localDay(now)]??zero()}
}
export function quotaExpired(q:MeterQuota,now:number){
  const maxAge=q.routeId==='Claude Desktop'?3600000:24*3600000
  return q.resetsAt!==null&&q.resetsAt<=now||now-q.updatedAt>maxAge
}
export function freshWindows(rows:MeterQuota[],now:number){
  const latest=new Map<string,MeterQuota>()
  for(const q of rows){
    const key=quotaKey(q)
    if((latest.get(key)?.updatedAt??-1)>q.updatedAt)continue
    const remainingMs=q.resetsAt===null?null:Math.max(0,q.resetsAt-now)
    latest.set(key,{...q,remainingMs,stale:q.stale||quotaExpired(q,now)})
  }
  return [...latest.values()].sort((a,b)=>Number(a.stale)-Number(b.stale)||b.updatedAt-a.updatedAt)
}
export function externalAgents(current:NativeStats['current'],now:number,speeds?:Map<string,SpeedTrace>):MetricSnapshot['agents']{
  return current.filter(a=>now<(a.until??a.at+windowMs)).map(a=>{
    const trace=a.sid&&speeds?.get(a.sid)
    const rate=trace?windowRate(trace,now):{rate:now-a.at<windowMs?a.rate:0,estimated:a.estimated}
    return {sid:a.sid,start:a.start,title:a.name,provider:'',model:a.model,effort:a.effort,phase:a.phase??'generating',at:a.at,...rate}
  })
}
export function trayFlags(s:MetricSnapshot,alarm:boolean,dark:boolean) {
  return [alarm?'1':'',dark?'1':'',s.settings.cpu&&critical(s.cpu)?'1':'',s.settings.memory&&critical(s.memory)?'1':''] as const
}

export function trayFields(snapshot:MetricSnapshot,english=false){
  const {settings:s,rate,quotas,cpu,memory}=snapshot
  const q=pinnedQuota(quotas,s.pin)
  const pct=(n:number|null)=>n===null?'—':n+'%'
  const period=q?.window??pinnedWindow(s.pin)
  const span=period==='weekly'?'7d':period==='pool'?(english?'Left':'余'):period||(english?'Left':'额度')
  const remaining=!q||q.stale||q.usedPercent==null?'—':pct(quotaPercent(q.usedPercent,'remaining'))
  const [rx,tx]=!s.network?['','']:snapshot.networkReady?trafficRates(snapshot.traffic):
    snapshot.networkError?['—','—']:['…','…']
  return [s.speed?String(rate):'',s.cpu?pct(cpu):'',s.memory?pct(memory):'',s.weekly?span:'',
    s.weekly?remaining:'',s.running?String(runningCount(snapshot)):'',english?'RAM':'内存',rx,tx] as const
}
export function titleFor(snapshot:MetricSnapshot,english=false){
  if(!snapshot.settings.enabled)return ''
  const [speed,cpu,ram,span,pct,count,caption,rx,tx]=trayFields(snapshot,english)
  return [speed&&speed+' tok/s',cpu&&'CPU '+cpu,ram&&caption+' '+ram,
    pct&&(span+' '+pct).trim(),count&&'▶ '+count,rx&&'↓ '+rx,tx&&'↑ '+tx].filter(Boolean).join('  ')
}
type Traffic=MetricSnapshot['traffic'][number]
const agents:[RegExp,string][]=[
  [/^codex(?:$|[- ])/i,'Codex'],[/^(Claude|Claude Helper.*)$/,'Claude Desktop'],
  [/^claude(-.*)?$/,'Claude Code'],[/^(agy|Antigravity.*|language_server.*)$/i,'Antigravity'],
  [/^(gemini|gemini-cli)$/i,'Gemini'],[/^Clef(?: |$)/i,'Clef'],[/^dsh$/i,'DSH']]
export function trafficSample(text:string,at:number,previous?:{at:number;rows:Map<string,Traffic>}) {
  const rows=new Map<string,Traffic>(),diff=new Map<string,Traffic>()
  for(const line of text.split('\n')){
    const m=/^(.+)\.(\d+),(\d+),(\d+),?/.exec(line.trim())
    if(!m)continue
    const name=agents.find(([p])=>p.test(m[1]))?.[1]
    if(!name)continue
    const id=name+'/'+m[2],rx=Number(m[3]),tx=Number(m[4])
    rows.set(id,{name,rx,tx})
    const last=previous?.rows.get(id)
    if(!last||!previous||at<=previous.at)continue
    const d=diff.get(name)??{name,rx:0,tx:0}
    const sec=(at-previous.at)/1000
    d.rx+=Math.max(0,rx-last.rx)/sec
    d.tx+=Math.max(0,tx-last.tx)/sec
    diff.set(name,d)
  }
  return {at,rows,traffic:[...diff.values()].sort((a,b)=>b.rx+b.tx-a.rx-a.tx)}
}
export const cooldownMs=30*60*1000
export async function manualRead(state:{cooldown:number;settings:{manual:boolean};message:string},now:number,
  persist:()=>void,read:()=>Promise<void>){
  if(!state.settings.manual||state.cooldown>now)return
  state.cooldown=now+cooldownMs
  state.message='pending'
  persist()
  try{await read();state.message='ok'}
  catch{state.message='paused';state.settings.manual=false}
  persist()
}
