import { readFileSync, renameSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expired, minute, type DialCommand, type DialState, type Feed, type Platform } from '../modeldial.ts'
import { cache, parseAdvice, parseBoard, parseStatus } from './modeldial-parse.ts'

const urls={
  status:'/api/status/summary', overview:'/data/overview.json', ranking:'/leaderboard/coding',
  advice:'/api/v1/radar/agent-profile.json',
}
type Resource=keyof typeof urls
const limits={status:512000,overview:6000000,ranking:2500000,advice:512000}
export async function download(key:Resource,signal:AbortSignal){
  const response=await fetch('https://modeldial.com'+urls[key],{credentials:'omit',redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])})
  if(!response.ok||!response.body)throw Error('Unavailable')
  let size=0
  const chunks:Uint8Array[]=[]
  for await(const chunk of response.body){
    size+=chunk.byteLength
    if(size>limits[key])throw Error('Size limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

type Alarm=Partial<Record<Platform,{official:boolean;measured:boolean}>>
export function transitions(state:DialState,previous:Alarm,notify:(id:Platform,active:boolean)=>void){
  if(expired(state)||!state.status)return
  for(const row of state.status.products){
    const official=!row.stale&&row.official!=='unknown'
    const measured=!state.status.stale&&['normal','elevated'].includes(row.signal)
    // Only a fresh recovery in the affected data source can clear its alert.
    const old=previous[row.id]??{official:false,measured:false}
    const next={official:official?row.official!=='operational':old.official,
      measured:measured?row.signal==='elevated':old.measured}
    const active=next.official||next.measured
    previous[row.id]=next
    if((old.official||old.measured)!==active&&state.alerts)notify(row.id,active)
  }
}
export function modelDial(directory:string,change:(state:DialState)=>void,notify:(id:Platform,active:boolean)=>void,
  get=download){
  const file=join(directory,'modeldial.json')
  const initial=(enabled=false):DialState=>({enabled,alerts:false,loading:false,failed:{},updated:{}})
  let state=initial(), alarms:Alarm={}
  try{
    if(statSync(file).size<1024*1024){
      const saved=cache.parse(JSON.parse(readFileSync(file,'utf8')))
      state={...saved.data,loading:false}
      alarms=saved.alarms
    }
  }catch{/* No cache on first use. */}
  let paused=false, worker:AbortController|undefined, timer:NodeJS.Timeout|undefined
  const attempts:Partial<Record<Feed,number>>={}
  let pending=false
  const ttl={status:15*minute,board:720*minute,advice:720*minute}
  function publish(){
    try{
      writeFileSync(file+'.tmp',JSON.stringify({version:1,data:state,alarms}),{mode:0o600})
      renameSync(file+'.tmp',file)
    }catch{/* Keep the in-memory view when the cache directory is unavailable. */}
    change(state)
  }
  function stop(){
    clearTimeout(timer)
    worker?.abort()
    worker=undefined
    pending=false
    state.loading=false
  }
  function schedule(){
    clearTimeout(timer)
    if(paused||!state.enabled)return
    const due=Math.max((state.updated.status||0)+ttl.status,(attempts.status||0)+5*minute)
    timer=setTimeout(()=>void update(false,false),Math.max(1000,due-Date.now()))
    timer.unref()
  }
  async function update(manual:boolean,benchmarks:boolean){
    if(paused||!state.enabled)return
    if(worker){pending ||= benchmarks;return}
    const now=Date.now()
    const keys:Feed[]=benchmarks?['status','board','advice']:['status']
    const work=keys.filter(k=>now-Math.max(attempts[k]||0,state.updated[k]||0)>=(manual?minute:state.failed[k]?5*minute:ttl[k]))
    if(!work.length){schedule();return}
    const active=worker=new AbortController()
    state.loading=true
    change(state)
    const load=(k:Resource)=>get(k,active.signal)
    await Promise.all(work.map(async k=>{
      attempts[k]=now
      try{
        if(k==='status'){
          const raw=await load('status')
          if(active.signal.aborted)return
          state.status=parseStatus(JSON.parse(raw))
        }else if(k==='board'){
          const [json,html]=await Promise.all([load('overview'),load('ranking').catch(()=>'')])
          if(active.signal.aborted)return
          state.board=parseBoard(JSON.parse(json),html)
        }else{
          const raw=await load('advice')
          if(active.signal.aborted)return
          state.advice=parseAdvice(JSON.parse(raw))
        }
        state.failed[k]=false
        state.updated[k]=Date.now()
        if(k==='status')transitions(state,alarms,notify)
        if(work.length>1)change(state)
      }catch{if(!active.signal.aborted)state.failed[k]=true}
    }))
    if(active.signal.aborted)return
    state.loading=false
    worker=undefined
    publish()
    if(pending){pending=false;void update(false,true)}else schedule()
  }
  function command(op:DialCommand){
    if(op==='disable'){
      stop()
      state=initial()
      for(const key of Object.keys(attempts) as Feed[])delete attempts[key]
      alarms={}
      publish()
    }else if(op==='enable'&&!state.enabled){
      state.enabled=true
      publish()
      void update(false,true)
    }else if(op==='mute'||op==='notify'){
      state.alerts=op==='notify'&&state.enabled
      publish()
    }else if(op==='refresh'||op==='benchmarks')void update(op==='refresh',true)
    return state
  }
  schedule()
  return {command,stop,suspend(enabled:boolean){
    paused=enabled
    if(paused)stop()
    else {change(state);schedule()}
  }}
}
