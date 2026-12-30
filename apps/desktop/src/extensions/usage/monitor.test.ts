import { it, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { defaults, mergeSettings } from './source-defaults'
import { statusWindows } from './local-quotas'
import { pinnedQuota, quotaKey, sourceIds } from './metric-sources'
import { TranscriptWatch } from './metric-watch'
import { runningCount, meterPhase } from './metric-sources'
import { externalAgents, titleFor, trayFields } from './meter'
import { appendFileSync, utimesSync, mkdirSync, readFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktopWindows, LocalIndex, localDay, quota } from './metrics-index'
import { cooldownMs, freshWindows, manualRead, totals, trafficSample } from './meter'
import type { MetricSnapshot, MetricSource } from './types'

function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'clef-local-'))
  const path=join(dir,'log.jsonl')
  const index=new LocalIndex(join(dir,'index.sqlite'))
  const select=(...paths:string[])=>index.select(new Map(paths.map(p=>[p,new Set<MetricSource>(['codex','claude','desktop'])])))
  select(path)
  return {path,index,select,[Symbol.dispose](){index.db.close();rmSync(dir,{recursive:true,force:true})}}
}
const now=Date.now()-10000
const line=(obj:unknown)=>JSON.stringify(obj)+'\n'
const meta=line({type:'session_meta',payload:{id:'native-1'}})

const codexEvent=(type:string,at:number,extra:object={})=>line({
  timestamp:at,type:type.startsWith('custom_tool')?'response_item':'event_msg',payload:{type,...extra},
})
it('tracks a silent Codex turn, tool and question independently from the speed and menu preference',()=>{
  using f=fixture()
  const read=(record:string,t=now)=>{
    appendFileSync(f.path,record)
    f.index.read(f.path,'codex')
    return externalAgents(f.index.summary(t,true).current,t)
  }
  const start=now-180000
  const agents=read(meta+codexEvent('task_started',start,{turn_id:'private-turn'})+
    usage(1,start)+usage(2,start+1000)+codexEvent('custom_tool_call',start+2000,{name:'exec',input:'private-text'}))
  const view={running:0,agents}
  expect(agents).toMatchObject([{phase:'tool',rate:0}])
  expect(runningCount(view)).toBe(1)
  expect(meterPhase(view)).toBe('tool')
  expect(JSON.stringify(f.index.db.prepare('SELECT state FROM cursor').all())).not.toMatch(/private-turn|private-text/)
  expect(read(codexEvent('custom_tool_call_output',now-3000))[0].phase).toBe('generating')
  expect(read(codexEvent('custom_tool_call',now-2000,{name:'request_user_input'}))[0].phase).toBe('waiting')
  expect(read(codexEvent('turn_aborted',now-1000,{turn_id:'private-turn'})+usage(3))).toEqual([])
  expect(read(codexEvent('task_started',now,{turn_id:'new'})+codexEvent('task_complete',now,{turn_id:'private-turn'}))).toHaveLength(1)
  expect(read(codexEvent('task_complete',now,{turn_id:'new'}))).toEqual([])
  expect(meterPhase({running:0,agents:[]})).toBe('idle')
})
it('recovers a pre-upgrade cursor, excludes native turns and drops closed, expired and deselected sessions',()=>{
  using f=fixture()
  const {index,path}=f
  writeFileSync(path,meta+codexEvent('task_started',now))
  index.read(path,'codex')
  index.db.exec("UPDATE cursor SET state=json_remove(state,'$.tracked','$.activity')")
  const current=()=>index.summary(now+90000,true).current
  index.read(path,'codex')
  expect(current()).toMatchObject([{phase:'generating',rate:0}])
  expect(index.summary(now+7*3600000,true).current).toEqual([])
  index.setNative([['native-1',now,0]])
  expect(current()).toEqual([])
  index.setNative([])
  expect(current()).toHaveLength(1)
  const copy=path+'.copy'
  writeFileSync(copy,meta+codexEvent('task_started',now)+codexEvent('task_complete',now+50))
  f.select(path,copy)
  index.read(copy,'codex')
  index.read(path,'codex')
  expect(current()).toEqual([])
  f.select()
  expect(current()).toEqual([])
})
it('separates Code and Desktop lifecycles and honors the selected Claude source',()=>{
  using f=fixture()
  const {index,path}=f
  const step=(type:string,message:object={},entrypoint='claude-desktop')=>{
    appendFileSync(path,line({timestamp:now,sessionId:'local',type,entrypoint,message}))
    index.read(path,'claude')
    return index.summary(now,false).current
  }
  expect(step('user')[0].name).toContain('Claude Desktop')
  expect(step('assistant',{stop_reason:'tool_use',content:[{type:'tool_use',name:'AskUserQuestion'}]})[0].phase).toBe('waiting')
  expect(step('user')[0].phase).toBe('generating')
  expect(step('assistant',{stop_reason:'end_turn'})).toEqual([])
  index.select(new Map([[path,new Set<MetricSource>(['claude'])]]))
  expect(step('user')).toEqual([])
  expect(step('assistant',{stop_reason:'tool_use'},'cli')[0]).toMatchObject({phase:'tool',name:expect.stringContaining('Claude Code')})
})
it('tracks Antigravity planner tool calls, pending confirmation, and final response',()=>{
  using f=fixture()
  const {index,path}=f
  index.select(new Map([[path,new Set<MetricSource>(['agy'])]]))
  const step=(type:string,status='DONE',extra:object={})=>{
    appendFileSync(path,line({created_at:now,type,status,...extra}))
    index.read(path,'agy')
    return index.summary(now,false).current
  }
  expect(step('USER_INPUT')[0].phase).toBe('generating')
  expect(step('PLANNER_RESPONSE','DONE',{tool_calls:[{}]})[0].phase).toBe('tool')
  expect(step('GENERIC','PENDING_APPROVAL')[0].phase).toBe('waiting')
  expect(step('PLANNER_RESPONSE','DONE',{content:'answer'})).toEqual([])
})
it('watches the transcript itself without a recursive directory listener',async()=>{
  using f=fixture()
  writeFileSync(f.path,meta)
  let changed!: (path:string)=>void
  const notification=new Promise<string>(resolve=>{changed=resolve})
  const watch=new TranscriptWatch(path=>changed(path))
  try{
    watch.add(f.path,false)
    watch.start()
    // Let the OS register the kqueue watcher before simulating the next append.
    await new Promise(resolve=>setTimeout(resolve,100))
    appendFileSync(f.path,codexEvent('task_started',now))
    expect(await notification).toBe(f.path)
  }finally{watch.clear()}
})

it('detects missed appends and replacements even without any directory notifications',()=>{
  using f=fixture()
  writeFileSync(f.path,meta)
  const changes:string[]=[]
  const watch=new TranscriptWatch(path=>changes.push(path))
  try{
    watch.add(f.path,false)
    watch.sweep()
    expect(changes).toEqual([])
    appendFileSync(f.path,codexEvent('task_started',now))
    watch.sweep()
    expect(changes).toEqual([f.path])
    watch.sweep()
    expect(changes).toHaveLength(1)
    renameSync(f.path,f.path+'.old')
    writeFileSync(f.path,meta)
    watch.sweep()
    expect(changes).toHaveLength(2)
    watch.clear()
    appendFileSync(f.path,usage(1))
    watch.sweep()
    expect(changes).toHaveLength(2)
  }finally{watch.clear()}
})

function usage(id:number,at=now){
  return line({timestamp:at,payload:{type:'token_count',rate_limits:{secondary:{window_minutes:10080,used_percent:38,resets_at:at+600000}},
   info:{total_token_usage:{total_tokens:id*100},last_token_usage:{input_tokens:70,output_tokens:30,cached_input_tokens:10}}}})
}
it('resumes at the last newline, counts a cumulative event only once and excludes overlapping native spans',()=>{
  using f=fixture()
  const {index,path}=f
  writeFileSync(path,meta+usage(1)+usage(1)+usage(2,now+2000).trimEnd())
  index.read(path,'codex')
  const data=()=>index.summary(now+2500,true)
  expect(data().daily[localDay(now)].Codex).toMatchObject({count:1,input:70,cache:10,output:30})
  appendFileSync(path,'\n')
  index.read(path,'codex')
  expect(index.read(path,'codex')).toEqual({more:false,changed:false})
  expect(data().current[0].rate).toBe(10) // 30 tokens in the trailing 3 seconds
  expect(data().daily[localDay(now)].Codex).toMatchObject({ms:2000,timed:30})
  expect(totals(undefined,data(),now).total.count).toBe(2)
  expect(data().quotas[0]).toMatchObject({usedPercent:38,window:'weekly'})
  index.setNative([['native-1',now,now]])
  expect(totals(undefined,data(),now).total.count).toBe(1)
  index.setNative([['native-1',now,0]])
  expect(data().daily).toEqual({})
  index.setNative([])
  expect(totals(undefined,data(),now).total.count).toBe(2)
  expect(index.summary(now,false).quotas).toEqual([])
})
it('handles copies, deselection, truncation and rotation without retaining text',()=>{
  using f=fixture()
  const {index,path}=f
  const copy=path+'.copy'
  writeFileSync(path,meta+usage(1)+usage(2))
  writeFileSync(copy,meta+usage(1))
  f.select(path,copy)
  const count=()=>totals(undefined,index.summary(now,true),now).total.count
  index.read(path,'codex')
  index.read(copy,'codex')
  expect(count()).toBe(2)
  writeFileSync(path,'')
  index.read(path,'codex')
  expect(count()).toBe(1)
  f.select(path)
  expect(count()).toBe(0)
  renameSync(copy,path)
  index.read(path,'codex')
  expect(count()).toBe(1)
  expect(JSON.stringify(index.db.prepare('SELECT * FROM cursor').all())).not.toContain('native-1')
})
it('skips oversized unrelated lines and reads subsequent events',()=>{
  using f=fixture()
  writeFileSync(f.path,'x'.repeat(1024*1024*2+1)+'\n'+meta+usage(1))
  while(f.index.read(f.path,'codex').more){ /* bounded index passes */ }
  expect(f.index.summary(now,true).files.codex).toBe(1)
})
it('separates desktop from terminal, includes cache once and updates cumulative request usage',()=>{
  using f=fixture()
  const entry=(entrypoint:string,n:number)=>line({type:'assistant',timestamp:now,entrypoint,requestId:entrypoint,
    sessionId:entrypoint,message:{usage:{input_tokens:7,cache_read_input_tokens:3,cache_creation_input_tokens:2,output_tokens:n}}})
  writeFileSync(f.path,entry('claude-desktop',2)+entry('cli',3)+entry('cli',4))
  f.index.read(f.path,'claude')
  const daily=f.index.summary(now,false).daily[localDay(now)]
  expect(daily['Claude Code']).toMatchObject({input:12,cache:3,output:4,count:1})
  expect(daily['Claude Desktop']).toMatchObject({input:12,cache:3,output:2,count:1})
  f.index.select(new Map([[f.path,new Set(['desktop' as const])]]))
  expect(f.index.summary(now,false).files).toEqual({desktop:1})
})
it('discards invalid quota samples, flags past resets and keeps the most recent window',()=>{
  const data=desktopWindows({samples:[{t:now,u:{fh:40,sd:112}}]},now)
  expect(data).toHaveLength(1)
  expect(data[0]).toMatchObject({window:'5h',usedPercent:40,source:'Claude Desktop',resetsAt:null})
  const q=quota('codex','weekly',84,now,now+90000)
  expect(freshWindows([q,{...q,updatedAt:now-500,usedPercent:4}],now+100000)).toMatchObject([{stale:true,usedPercent:84}])
  expect(freshWindows(data,now+3600001)[0].stale).toBe(true)
})
it('manual mode defaults off, persists its lock before the call, blocks double clicks and pauses on failure',async()=>{
  const state={cooldown:0,settings:{manual:false},message:''}
  const saved:number[]=[]
  let reads=0
  const run=(at:number)=>manualRead(state,at,()=>saved.push(state.cooldown),async()=>{
    expect(saved.at(-1)).toBe(at+cooldownMs)
    reads++
    if(reads===2)throw Error('rate limited')
  })
  await run(now)
  expect(reads).toBe(0)
  state.settings.manual=true
  await Promise.all([run(now),run(now)])
  await run(now+cooldownMs-1)
  expect(reads).toBe(1)
  await run(now+cooldownMs)
  await run(now+cooldownMs*3)
  expect(reads).toBe(2)
  expect(state).toMatchObject({message:'paused',settings:{manual:false}})
})
it('uses per-PID network deltas and ignores new, reset and unrelated processes',()=>{
  const a=trafficSample('Codex.12,4000,500,\nCodex Helper.34,300,210,\nMail.5,1200,450,',1000)
  const b=trafficSample('Codex.12,5000,400,\nCodex Helper.34,700,610,\nMail.5,6000,550,\nCodex.11,9000,1300,',3000,a)
  expect(b.traffic).toEqual([{name:'Codex',rx:700,tx:200}])
  expect(b.rows.size).toBe(3)
})

it('seeds 23 sources per home, discovers T3 locally, upgrades old tray defaults and retains custom folders',()=>{
  using f=fixture()
  const t3=join(f.path,'.t3/userdata/providers/antigravity/example/antigravity-acp')
  mkdirSync(t3,{recursive:true})
  const d=defaults(f.path)
  expect(sourceIds).toHaveLength(23)
  expect(d.folders.agy).toEqual([join(f.path,'.gemini/antigravity-cli'),join(f.path,'.gemini/antigravity'),t3])
  expect(d.folders.claude).toEqual(d.folders.desktop)
  expect(sourceIds.filter(id=>!d.sources[id])).toEqual(['dsh','opencode','gemini','omp','workbuddy','buddyai'])
  const saved:Partial<typeof d>={...d,memory:false,desktopQuota:false}
  d.folders.codex=['/my/custom/root']
  d.sources.claude=false
  delete saved.pin
  const s=mergeSettings(f.path,saved)
  expect(s).toMatchObject({pin:'',sources:{claude:false,agy:true},folders:{codex:['/my/custom/root']},
    memory:true,desktopQuota:true,manual:false})
  expect(mergeSettings(f.path,{...s,memory:false,desktopQuota:false})).toMatchObject({memory:false,desktopQuota:false})
})

it('keeps one pinned provider and window even when the selected value expires or disappears',()=>{
  const weekly=quota('codex','weekly',87,now,null)
  const hours=quota('Claude Desktop','5h',35,now,null)
  const quotas=[hours,weekly]
  const settings=defaults('/test')
  expect(pinnedQuota(quotas,'')).toBe(weekly)
  settings.pin=quotaKey(hours)
  const s={settings,quotas,rate:120,cpu:52,memory:86,running:0} as MetricSnapshot
  expect(trayFields(s)).toEqual(['120','52%','86%','5h','65%','','内存','',''])
  hours.stale=true
  expect(trayFields(s)[4]).toBe('—')
  s.quotas=[weekly]
  expect(trayFields(s).slice(3,5)).toEqual(['5h','—'])
  settings.pin=''
  expect(trayFields(s).slice(3,5)).toEqual(['7d','13%'])
  s.quotas=[]
  expect(trayFields(s).slice(3,5)).toEqual(['额度','—'])
  settings.weekly=false
  expect(trayFields(s).slice(3,5)).toEqual(['',''])
})

it('shows idle running count, active external sessions and independent network throughput',()=>{
  const settings={...defaults('/test'),running:true,network:true}
  const data={daily:{},files:{},current:[],quotas:[],busy:false,errors:0}
  const s:MetricSnapshot={settings,data,...totals(undefined,data,now),quotas:[],rate:0,cpu:25,memory:82,
    running:0,agents:[],traffic:[],peak:0,trend:[],updated:now,cooldown:0,message:'',
    networkReady:false,networkError:false}
  expect(trayFields(s).slice(5)).toEqual(['0','内存','…','…'])
  expect(titleFor(s)).toContain('▶ 0')
  s.running=1
  s.agents=[{provider:'codex',title:'Clef',rate:18,at:now},{provider:'',title:'external',rate:8,at:now},
    {provider:'',title:'idle',rate:0,at:now}]
  s.traffic=[{name:'Codex',rx:2048,tx:0},{name:'Clef',rx:1024,tx:25}]
  s.networkReady=true
  expect(trayFields(s).slice(5)).toEqual(['2','内存','3.0 KB/s','25 B/s'])
  s.networkReady=false
  s.networkError=true
  expect(trayFields(s).slice(7)).toEqual(['—','—'])
  settings.network=false
  expect(trayFields(s).slice(7)).toEqual(['',''])
})

it('uses only native Claude Desktop records and never exports account details',()=>{
  const samples=[{t:now-5000,org:'old',u:{fh:27,sd:65}},{t:now,org:'private',u:{fh:0,sd:32}}]
  const windows=desktopWindows({samples},now)
  expect(windows).toMatchObject([
    {window:'5h',usedPercent:0,source:'Claude Desktop'},
    {window:'weekly',usedPercent:32,source:'Claude Desktop'},
  ])
  expect(JSON.stringify(windows)).not.toContain('private')
  expect(desktopWindows({},now)).toEqual([])
  expect(desktopWindows({samples},now+3600001).every(q=>q.stale)).toBe(true)
})

it('reports Antigravity shared pools without inventing reset windows',()=>{
  const local=statusWindows([{label:'GPT',quotaInfo:{remainingFraction:0.25}},
    {label:'Claude',quotaInfo:{remainingFraction:0.5}},{label:'Gemini',quotaInfo:{remainingFraction:1.2}}],now)
  expect(local).toHaveLength(1)
  expect(local[0]).toMatchObject({family:'Claude/GPT',window:'pool',usedPercent:75,source:'Antigravity',resetsAt:null})
})

it('counts Antigravity steps once and supports Pi usage without reclassifying as Claude',()=>{
  using f=fixture()
  const pi=f.path+'.pi'
  f.index.select(new Map([[f.path,new Set<MetricSource>(['agy'])],[pi,new Set<MetricSource>(['pi'])]]))
  const item=line({type:'PLANNER_RESPONSE',created_at:new Date(now).toISOString(),step_index:3,
    input_tokens:20,cache_read_tokens:10,output_tokens:4})
  writeFileSync(f.path,item+item)
  writeFileSync(pi,line({timestamp:now,message:{usage:{input:8,output:15,cacheRead:2,cacheWrite:3}}}))
  f.index.read(f.path,'agy')
  f.index.read(pi,'pi')
  const d=f.index.summary(now,true).daily[localDay(now)]
  expect(d.Antigravity).toMatchObject({count:1,input:30,output:4,cache:10})
  expect(d.Pi).toMatchObject({input:13,output:15,cache:2})
})

it('indexes a read-only SQLite snapshot, an updated snapshot and a Gemini session',()=>{
  using f=fixture()
  const path=f.path+'.sqlite',gemini=f.path+'.json'
  const db=new DatabaseSync(path)
  db.exec('CREATE TABLE model_usage(id,session_id,started_at,completed_at,duration_ms,input_tokens,output_tokens,reasoning_tokens,cache_creation_input_tokens,cache_read_input_tokens)')
  db.prepare('INSERT INTO model_usage VALUES(1,2,?,NULL,800,10,12,3,2,6)').run(now)
  db.close()
  f.index.select(new Map([[path,new Set<MetricSource>(['zcode'])],[gemini,new Set<MetricSource>(['gemini'])]]))
  const before=readFileSync(path)
  f.index.read(path,'zcode')
  expect(f.index.read(path,'zcode').changed).toBe(false)
  expect(readFileSync(path)).toEqual(before)
  const json=(output:number)=>JSON.stringify({messages:[{timestamp:now,tokens:{input:55,cached:33,output}}]})
  writeFileSync(gemini,json(5))
  f.index.read(gemini,'gemini')
  writeFileSync(gemini,json(21))
  f.index.read(gemini,'gemini')
  const d=f.index.summary(now,true).daily[localDay(now)]
  expect(d.ZCode).toMatchObject({input:18,output:12,cache:6})
  expect(d['Gemini CLI']).toMatchObject({count:1,input:55,output:21,cache:33})
})

it('stops sweeping an empty index and rotates cold files at idle until an append wakes it',()=>{
  using f=fixture()
  const changed=vi.fn()
  const watch=new TranscriptWatch(changed)
  const sweep=vi.spyOn(watch,'sweep')
  vi.useFakeTimers()
  try{
    watch.start()
    expect(watch.empty).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    for(let i=0;i<64;i++){
      const file=f.path+i
      writeFileSync(file,meta)
      utimesSync(file,1000+i,1000+i)
      watch.add(file,false)
    }
    watch.start()
    vi.advanceTimersByTime(60000)
    expect(sweep).toHaveBeenCalledTimes(20)
    expect(sweep).toHaveBeenLastCalledWith(64)
    appendFileSync(f.path+'0',usage(1))
    vi.advanceTimersByTime(14999)
    expect(sweep).toHaveBeenCalledTimes(20)
    vi.advanceTimersByTime(1)
    expect(sweep).toHaveBeenLastCalledWith(16)
    vi.advanceTimersByTime(45000)
    expect(changed).toHaveBeenCalledWith(f.path+'0',false)
    vi.advanceTimersByTime(3000)
    expect(sweep).toHaveBeenLastCalledWith(64)
    watch.clear()
    expect(vi.getTimerCount()).toBe(0)
  }finally{watch.clear();vi.useRealTimers()}
})
