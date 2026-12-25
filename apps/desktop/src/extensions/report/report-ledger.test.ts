import {appendFileSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {expect,it} from 'vitest'
import {LocalIndex} from '../../main/metrics-index'
import {difference,fields,zero,ReportLedger} from './report-ledger'
import {windowSpeed} from '../../main/metric-speed'

for(const gap of [200,800])it('Claude replacement '+gap+'ms: cumulative growth, duplicate files, cold and unlock rescans',()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-')),a=join(dir,'a.jsonl'),b=join(dir,'b.jsonl')
  const index=new LocalIndex(':memory:',ReportLedger),now=Date.now()-5000
  try{
    index.select(new Map([a,b].map(file=>[file,new Set(['claude' as const])])))
    expect(index.ledger).toBeUndefined()
    index.sampleFrom(now)
    function write(file:string,t:number,out:number,done=false,id='req'){
      const message={id,model:'claude-opus-4.8',stop_reason:done?'end_turn':null,
        usage:{input_tokens:5,cache_read_input_tokens:10,cache_creation_input_tokens:8,output_tokens:out}}
      appendFileSync(file,JSON.stringify({timestamp:now+t,type:out?'assistant':'user',sessionId:'private',message:out?message:undefined})+'\n')
      index.read(file,'claude')
    }
    write(a,-2000,8,true,'old')
    write(a,0,0)
    write(a,2000,10)
    const first=index.ledger!.snapshot()
    write(a,2000+gap,40,true)
    const second=index.ledger!.snapshot()
    write(b,0,0)
    write(b,2000,10)
    write(b,2000+gap,40,true)
    expect(index.ledger!.snapshot()).toEqual(second)
    expect(index.db.prepare('SELECT ms FROM samples WHERE out=40 AND at=?').get(now+2000+gap)?.ms).toBe(2000+gap)
    expect(second).toEqual([{source:'claude',model:'claude-opus-4-8',total:{...zero(),requests:1,input:23,output:40,cachedInput:10,
      cacheWriteInput:8,measuredOutput:40,measuredMs:2000+gap}}])
    const delta=difference(second,first)[0].total
    expect(delta.output).toBe(30)
    for(const k of fields)expect(delta[k]+first[0].total[k]).toBe(second[0].total[k])
    index.sampleFrom()
    expect(index.ledger).toBeUndefined()
    index.sampleFrom(now+4000)
    index.db.exec('DELETE FROM cursor')
    index.read(a,'claude')
    expect(index.ledger!.snapshot()).toEqual([])
  }finally{index.db.close();rmSync(dir,{recursive:true,force:true})}
})
it('uses the same three second window for input and output',()=>{
  const trace={samples:[{at:4000,ms:4000,inp:360,out:40}]}
  expect(windowSpeed(trace,4000,true).rate).toBe(100)
  expect(windowSpeed(trace,4000).rate).toBe(10)
})

it('ignores a pre-enable stream even when its final row is fresh, and enforces the 120s bound',()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-age-')),file=join(dir,'a.jsonl')
  const index=new LocalIndex(':memory:',ReportLedger),now=Date.now()
  try{
    index.select(new Map([[file,new Set(['claude' as const])]]))
    function add(t:number,id:string){
      appendFileSync(file,JSON.stringify({timestamp:now+t,type:'assistant',sessionId:'s',
        message:{id,usage:{input_tokens:80,output_tokens:40},stop_reason:'end_turn'}})+'\n')
      index.read(file,'claude')
    }
    add(-210000,'old')
    index.sampleFrom(now-200000)
    add(-1000,'old')
    add(-130000,'late')
    expect(index.ledger!.snapshot()).toEqual([])
    add(-500,'fresh')
    expect(index.ledger!.snapshot()[0].total.requests).toBe(1)
    expect(index.recentAgents(now).size).toBe(1)
    expect(index.recentAgents(now+601000).size).toBe(0)
  }finally{index.db.close();rmSync(dir,{recursive:true,force:true})}
})
