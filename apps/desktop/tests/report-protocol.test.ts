import { expect, it } from 'vitest'
import vectors from './report-vectors.json'
import { validateName } from '../src/report'
import { canonical, classify, parseDiscovery } from '../src/main/report-protocol'
import { modelId } from '../src/main/report-models'
import { initial,schedule,type Ticket } from '../src/main/report-schedule'

it('matches all canonical strings and username validation vectors',()=>{
  for(const {headers:h,method,url,body,canonical:expected} of vectors.requests)
    expect(canonical(method,url,h['X-AgentSpeed-Timestamp'],h['X-AgentSpeed-Nonce'],h['X-AgentSpeed-Device'],body)).toEqual(expected)
  for(const v of vectors.usernames.validate)expect(validateName(v.name,vectors.usernames.rules[v.rules as 'default'|'strict'])).toBe(v.expect)
})
it('resolves the upstream model cases as public ids (§11.3)',()=>{
  for(const v of vectors.models){
    // Free entries retain their public id. Price-only speed modes still name the underlying model.
    const id=v.expect==='free'?v.provider?'local':v.model.endsWith('free')?'unknown':v.model:
      v.expect==='unknown'&&/-(ultra)?fast$/.test(v.model)?v.model.replace(/-(ultra)?fast$/,''):v.expect.replace(/ fast$/,'')
    expect(modelId(v.model,v.provider),v.model).toBe(id)
  }
})
it('clamps limits and rejects unsafe discovery and malformed replies',()=>{
  const doc={protocol:'agent-speed-report',versions:[1],api:'http://127.0.0.1',service:{name:'test',terms:'https://example.org',privacy:'https://example.org'},limits:{intervalSeconds:1}}
  expect(parseDiscovery(doc.api,doc).limits.intervalSeconds).toBe(5)
  expect(()=>parseDiscovery('https://example.org',doc)).toThrow()
  expect(()=>parseDiscovery(doc.api,{...doc,api:'http://example.org'})).toThrow()
  expect(classify(503,{},'1',0).outcome).toEqual({kind:'limit',seconds:5})
  expect(classify(429,{},null,0).outcome).toEqual({kind:'limit',seconds:60})
  expect(classify(200,{rank:-1},null,0).rank).toBeUndefined()
})
for(const v of vectors.scheduler)it(v.name,()=>{
  let state=initial(),ledger=0
  const delivered:unknown[]=[],lost:number[]=[],amount=new Map<number,number>(),attempts=new Map<number,number>()
  const outcomes:Partial<Record<string,string[]>>=v.outcomes??{}
  for(const [from,to] of v.ticks)for(let at=from;at<=to;at+=500){
    const active=v.activity.some(([a,b])=>a<=at&&at<=b)
    const event=v.events?.find(e=>e[0]===at)?.[1] as 'pause'|undefined
    let result=schedule(state,{at,active,event})
    if(result.gap)ledger=0
    for(const i of v.increments)if(at>=i.from&&at<=i.to&&(at-i.from)%i.step===0)ledger+=i.output
    const build:Ticket|undefined=result.build
    if(build)amount.set(build.seq,ledger)
    if(build||result.discard)ledger=0
    lost.push(...result.lost)
    while(result.send){
      const ticket:Ticket=result.send,seq=ticket.seq,n=attempts.get(seq)??0
      attempts.set(seq,n+1)
      const response=outcomes[seq]?.[n]??'ok'
      if(response==='ok')delivered.push([seq,ticket.at,ticket.windowMs,ticket.activity,amount.get(seq)])
      result=schedule(result.state,{at,seq,outcome:response==='ok'?{kind:'ok'}:response==='fail'?{kind:'fail'}:{kind:'limit',seconds:Number(response.split(':')[1])}})
      lost.push(...result.lost)
    }
    state=result.state
  }
  expect({delivered,lost}).toEqual(v.expect)
})
