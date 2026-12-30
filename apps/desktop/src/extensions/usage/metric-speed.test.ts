import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LocalIndex, localDay } from './metrics-index'
import { speedChart, windowRate, type SpeedTrace } from './metric-speed'
import { totals, trayFields } from './meter'
import { defaults } from './source-defaults'
import type { MetricSnapshot } from './types'

const now=Date.now()-60000
const event=(ms:number,type:string,payload:object)=>JSON.stringify({timestamp:now+ms,type,payload})+'\n'
const msg=(ms:number,type:string)=>event(ms,'event_msg',{type})
const item=(ms:number,type:string,name?:string)=>event(ms,'response_item',{type,name})
const start=event(0,'session_meta',{id:'sample'})+msg(0,'task_started')
const usage=(ms:number,id:string,out:number)=>event(ms,'token_usage_record',{
  response_id:id,usage:{input_tokens:91,output_tokens:out,cached_input_tokens:50,reasoning_output_tokens:12},
  thread_token_usage:{total_tokens:90000,output_tokens:8000},
})
const duplicate=event(10000,'event_msg',{type:'token_count',info:{total_token_usage:{total_tokens:9999},
  last_token_usage:{input_tokens:91,output_tokens:200}},rate_limits:{secondary:{used_percent:10,window_minutes:10080}}})

function fixture(source:'codex'|'claude'|'desktop'|'agy'='codex'){
  const dir=mkdtempSync(join(tmpdir(),'clef-rate-'))
  const index=new LocalIndex(join(dir,'test.sqlite')),path=join(dir,'test.jsonl')
  index.select(new Map([[path,new Set([source])]]))
  const read=(data:string,at:number)=>{
    appendFileSync(path,data)
    index.read(path,source)
    return index.summary(now+at,true)
  }
  return {index,path,read,[Symbol.dispose](){index.db.close();rmSync(dir,{recursive:true,force:true})}}
}

const user=(timestamp:number,tool=false)=>JSON.stringify({type:'user',timestamp,
  message:tool?{content:[{type:'tool_result'}]}:undefined})+'\n'
const assistant=(timestamp:number,out:number)=>JSON.stringify({type:'assistant',timestamp,sessionId:'sample',
  requestId:'req',message:{usage:{output_tokens:out}}})+'\n'

for(const gap of [200,800])it('times Claude through the last line after '+gap+'ms across rescans and copies',()=>{
  using f=fixture('claude')
  const first=user(now)+assistant(now+2000,10)
  const ms=2000+gap
  const last=(gap===800?user(now+2100,true):'')+assistant(now+ms,40)
  const check=()=>{
    const data=f.index.summary(now+ms,false)
    expect(data.daily[localDay(now+ms)]['Claude Code']).toMatchObject({count:1,ms,timed:40,output:40})
    expect([...data.speeds.values()][0].samples).toMatchObject([{ms,out:40}])
  }
  f.read(first,2000)
  f.read(last,ms)
  check()
  f.index.db.exec('DELETE FROM cursor')
  f.index.read(f.path,'claude')
  check()
  const copy=f.path+'.copy'
  writeFileSync(copy,first+last)
  f.index.select(new Map([f.path,copy].map(path=>[path,new Set(['claude' as const])])))
  f.index.read(copy,'claude')
  check()
})

it('rebuilds Claude timing once when reading the shared directory as desktop',()=>{
  using f=fixture('desktop')
  f.read(user(now)+assistant(now+2000,10)+assistant(now+2200,40),2200)
  f.index.db.exec("UPDATE cursor SET state=json_remove(state,'$.timed'); UPDATE samples SET ms=10000")
  expect(f.index.read(f.path,'desktop').changed).toBe(true)
  expect(f.index.db.prepare('SELECT ms FROM samples').get()?.ms).toBe(2200)
  expect(f.index.read(f.path,'desktop').changed).toBe(false)
})

it('counts a Claude request crossing midnight only on the final day',()=>{
  using f=fixture('claude')
  const midnight=new Date().setHours(0,0,0,0)
  const first=f.read(user(midnight-2100)+assistant(midnight-100,10),midnight-100-now)
  expect(first.daily[localDay(midnight-100)]['Claude Code'].count).toBe(1)
  const last=f.read(assistant(midnight+100,40),midnight+100-now)
  expect(Object.keys(last.daily)).toEqual([localDay(midnight)])
  expect(last.daily[localDay(midnight)]['Claude Code']).toMatchObject({count:1,ms:2200})
})

it('uses individual request usage, skips duplicate counters but preserves quotas and excludes tool time',()=>{
  using f=fixture()
  const first=f.read(start+item(3900,'custom_tool_call','exec')+usage(4000,'one',200),4000)
  expect(first.current[0]).toMatchObject({phase:'tool',rate:50,estimated:false})
  expect(f.read('',7500).current[0]).toMatchObject({phase:'tool',rate:0})
  const pending=f.read(item(10000,'custom_tool_call_output')+duplicate+usage(4000,'one',200),13000)
  expect(pending.current[0]).toMatchObject({phase:'generating',rate:50,estimated:true})
  expect(pending.quotas[0]).toMatchObject({window:'weekly',usedPercent:10})
  const done=f.read(usage(14000,'two',320)+msg(14005,'task_complete'),14005)
  expect(done.current).toEqual([])
  expect(totals(undefined,done,now).total).toMatchObject({ms:8000,timed:520,count:2,input:182,output:520,reasoning:24})
  const traces=[...done.speeds.values()]
  expect(windowRate(traces[0],now+13000)).toMatchObject({rate:80,estimated:false})
  expect(speedChart(traces,now+14000).trend.at(-2)).toBe(80)
  expect(windowRate(traces[0],now+17000).rate).toBe(0)
})

it('weights the last three responses by duration and never charges predicted tokens to history or peak',()=>{
  const trace={samples:[{at:now-20000,out:900,ms:1000},{at:now-13000,out:60,ms:2000},
    {at:now-10000,out:100,ms:2000},{at:now-5000,out:240,ms:4000}],start:now}
  expect(windowRate(trace,now+1500)).toEqual({rate:25,estimated:true})
  expect(windowRate(trace,now+3000)).toEqual({rate:50,estimated:true})
  expect(windowRate(trace,now+300001).rate).toBe(0)
  expect(windowRate({...trace,samples:[]},now+5000).rate).toBe(0)
  expect(speedChart([trace],now+55000).peak).toBe(0)
  const s={settings:defaults('/test'),quotas:[],rate:50,estimated:true,cpu:null,memory:null} as unknown as MetricSnapshot
  expect(trayFields(s)[0]).toBe('50')
  s.estimated=false
  expect(trayFields(s)[0]).toBe('50')
})

it('reconstructs simultaneous requests by overlap and corrects earlier points when both records arrive',()=>{
  const a:SpeedTrace={samples:[{at:now+13866,out:1009,ms:22753}]}
  const b:SpeedTrace={samples:[{at:now+8770,out:222,ms:7337},{at:now+26111,out:572,ms:17226}]}
  expect(windowRate(a,now+8000).rate+windowRate(b,now+8000).rate).toBeCloseTo(74.603,3)
  expect(windowRate(a,now+9773).rate+windowRate(b,now+9773).rate).toBeCloseTo(74.32,2)
  expect(speedChart([a,b],now+27000).trend.at(-20)).toBe(75)
})

it('preserves the pending request on resume, clears estimates on approval, and honors native ownership',()=>{
  using f=fixture()
  f.read(start+item(3000,'function_call','exec')+usage(3000,'a',90)+item(7000,'function_call_output'),8000)
  expect(f.read('',10500).current[0]).toMatchObject({estimated:true,rate:30})
  const waiting=f.read(item(11000,'function_call','request_user_input')+usage(11020,'b',180),14500)
  expect(waiting.current[0]).toMatchObject({phase:'waiting',rate:0,estimated:false})
  f.index.setNative([['sample',now,0]])
  const native=f.index.summary(now+14500,false)
  expect(native.current).toEqual([])
  expect([...native.speeds.values()][0].phase).toBe('waiting')
  expect(native.daily).toEqual({})
  expect(native.nativeTiming?.[localDay(now+11020)]?.ms).toBeGreaterThanOrEqual(4020)
  expect(totals(undefined,native,now).total).toMatchObject({count:0,output:0,timed:270,ms:7020})
})

it('upgrades legacy cursors once and keeps a second copy of a transcript from doubling the speed',()=>{
  using f=fixture()
  const rows=start+usage(3000,'one',180)+duplicate
  f.read(rows,10000)
  f.index.db.exec("UPDATE cursor SET state=json_remove(state,'$.modern'); UPDATE samples SET ms=10000")
  expect(f.index.read(f.path,'codex').changed).toBe(true)
  expect(f.index.read(f.path,'codex').changed).toBe(false)
  const copy=f.path+'.copy'
  writeFileSync(copy,rows)
  f.index.select(new Map([copy,f.path].map(path=>[path,new Set(['codex' as const])])))
  f.index.read(copy,'codex')
  const data=f.index.summary(now+10000,true)
  expect(data.speeds.size).toBe(1)
  expect([...data.speeds.values()][0].samples).toHaveLength(1)
  expect(totals(undefined,data,now).total).toMatchObject({count:1,timed:180,ms:3000})
})

it('rebuilds legacy Antigravity samples and books only the interval ending on the next event',()=>{
  using f=fixture('agy')
  const midnight=new Date().setHours(0,0,0,0)
  const line=(type:string,at:number,step_index=0)=>JSON.stringify({type,created_at:at,step_index,output_tokens:400,model:'m'})+'\n'
  const record=vi.fn()
  f.index.ledger={since:0,record,has:()=>false,exclude:vi.fn(),snapshot:()=>[]}
  const before=f.read(line('USER_INPUT',midnight-2000)+line('PLANNER_RESPONSE',midnight-2000,1),0)
  expect(before.daily[localDay(midnight-1)].Antigravity).toMatchObject({ms:0,timed:0})
  expect(record.mock.calls[0][0]).toMatchObject({ms:0,start:undefined})
  f.index.db.exec("UPDATE cursor SET state=json_remove(state,'$.agyTimed'); UPDATE samples SET ms=500")
  expect(f.index.read(f.path,'agy').changed).toBe(true)
  expect(f.index.db.prepare('SELECT ms FROM samples').get()?.ms).toBe(0)
  const after=f.read(line('GENERIC',midnight+2000),midnight+2000-now)
  expect(Object.keys(after.daily)).toEqual([localDay(midnight)])
  expect([...after.speeds.values()][0].samples).toMatchObject([{at:midnight+2000,ms:4000,out:400}])
  expect(record.mock.lastCall![0]).toMatchObject({key:record.mock.calls[0][0].key,ms:4000,at:midnight+2000})
  f.read(line('PLANNER_RESPONSE',midnight+3000,2)+line('GENERIC',midnight+3000),0)
  expect(f.index.db.prepare('SELECT ms FROM samples ORDER BY at DESC').get()?.ms).toBe(0)
})

it('does not extrapolate sub-second samples',()=>{
  const samples=[{at:now-5000,out:50,ms:1000},{at:now-4000,out:500,ms:500}]
  expect(windowRate({samples,start:now},now+3000)).toEqual({rate:50,estimated:true})
})

it('suppresses native wait tools until a result resumes the turn',()=>{
  using f=fixture()
  expect(f.read(start+item(1000,'function_call','mcp__clef__agent_wait'),1000).current).toEqual([])
  expect(f.read(item(2000,'function_call_output'),2000).current[0].phase).toBe('generating')
  const wait=event(3000,'response_item',{type:'function_call',name:'exec_command',arguments:'{"cmd":"cd repo && clef wait"}'})
  expect(f.read(wait,3000).current).toEqual([])
})
