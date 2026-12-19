import { it, expect } from 'vitest'
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktopWindows, LocalIndex, localDay, quota } from '../src/main/metrics-index'
import { cooldownMs, freshWindows, manualRead, totals, trafficSample } from '../src/main/meter'
import type { MetricSource } from '../src/ports'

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
  expect(data().current[0].rate).toBe(15)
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
  expect(data[0]).toMatchObject({window:'5h',usedPercent:40})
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
