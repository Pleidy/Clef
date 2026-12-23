import {it,expect} from 'vitest'
import {sourceIds} from '../src/metric-sources'
import {defaults} from '../src/report'
import {ReportWindow,measure,type Sample} from '../src/main/report-body'
import {zero} from '../src/main/report-ledger'
import {parseDiscovery} from '../src/main/report-protocol'
import {initial,schedule} from '../src/main/report-schedule'

const url='http://127.0.0.1'
const service=parseDiscovery(url,{protocol:'agent-speed-report',versions:[1],api:url,limits:{maxModels:2},
  service:{name:'fixture',terms:'https://example.org',privacy:'https://example.org'}})
const ticket={at:5000,seq:1,windowMs:5000,activity:'active' as const,single:false}
const fixture=():Sample=>({
  network:true,traffic:{at:5000,ms:1000,rows:[{source:'codex',rx:120,tx:40}]},
  traces:[{source:'codex',samples:[{at:5000,out:384,inp:3072,ms:3000}]}],
  agents:[{source:'claude',model:'private-model',phase:'generating',at:5000}],
  counters:[{source:'claude',model:'private-model',total:{...zero(),output:30,requests:1}},
    {source:'codex',model:'gpt-5',total:{...zero(),output:384,requests:1}},
    {source:'dsh',model:'local',total:{...zero(),output:20,requests:1}}],
})
function build(w:ReportWindow,s:Sample,sections=defaults,config=service){
  return w.build(s,5000,0,ticket,config,sections,'racer-7k3m9q','device','run')
}
it('orders sources, merges other models, and rounds live speed, title and peaks',()=>{
  const w=new ReportWindow(),s=fixture()
  w.tick(s,5000,5000,false)
  const r=JSON.parse(build(w,s))
  expect(r.live).toMatchObject({totalTokS:1152,outputTokS:128,estimatedShare:0})
  expect(r.peak).toEqual({outputTokS:128,totalTokS:1152})
  expect(r.title).toMatchObject({level:5,heat:Math.round((128/2000)**.6*1000)/1000})
  expect(r.sources.map((v:{source:string})=>v.source)).toEqual(['codex','claudeCode','deepseek'])
  expect(r.models).toMatchObject([{id:'gpt-5',output:384},{id:'other',output:50,sources:['claudeCode','deepseek'],generating:1}])
  expect(r).not.toHaveProperty('traffic')
  expect(build(w,s)).not.toContain('private-model')
  w.discard(s)
  expect(JSON.parse(build(w,s)).delta).toEqual(zero())
})
it('counts each eligible traffic interval once and shares only opted-in sections',()=>{
  const s=fixture(),w=new ReportWindow(4000),sections={sources:false,models:false,traffic:true}
  w.tick(s,5000,5000,true)
  w.tick(s,5500,5500,true)
  const r=JSON.parse(build(w,s,sections))
  expect(r.traffic).toMatchObject({rxBytes:120,txBytes:40,peakRxBytesPerSecond:120})
  expect(r.sources).toBeUndefined()
  expect(r.models).toBeUndefined()
  w.discard(s)
  s.traffic!.at+=16000
  s.traffic!.ms=16000
  w.tick(s,21000,21000,true)
  expect(JSON.parse(build(w,s,sections)).traffic.rxBytes).toBe(0)
  s.network=false
  expect(build(w,s,sections)).not.toContain('traffic')
  expect(build(w,s,defaults,{...service,sections})).not.toMatch(/"sources"|"models"/)
})
it('applies agent staleness and the body cap',()=>{
  const s=fixture(),w=new ReportWindow()
  expect(measure(s,306000).all.agents).toEqual({generating:0,tools:0,active:1})
  expect(measure(s,606000).all.agents.active).toBe(0)
  s.counters=sourceIds.map(source=>({source,model:'gpt-5',total:{...zero(),output:12}}))
  const raw=build(w,s,defaults,{...service,limits:{...service.limits,maxBodyBytes:4096}})
  expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(4096)
  expect(JSON.parse(raw).delta.output).toBe(12*sourceIds.length)
  expect(JSON.parse(raw)).not.toHaveProperty('models')
})
it('keeps at most one in flight and replaces an older queued window',()=>{
  let state=initial()
  for(let at=0;at<=15000;at+=500){
    const result=schedule(state,{at,active:true})
    if(at===5000)expect(result.send?.seq).toBe(1)
    if(at>5000)expect(result.send).toBeUndefined()
    if(at===15000)expect(result.lost).toEqual([2])
    state=result.state
  }
  const done=schedule(state,{at:15100,seq:1,outcome:{kind:'ok',interval:10}})
  expect(done.send?.seq).toBe(3)
  expect(done.state.interval).toBe(10000)
})
