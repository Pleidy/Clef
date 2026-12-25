import {createPublicKey,createHash,verify,type KeyObject} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {expect,it,vi} from 'vitest'
import {productVersion} from '../../resources'
import {defaults,type ReportState} from './types'
import {liveReport} from './main'
import {zero} from './report-ledger'
import {usage} from '../main'
import type {Sample} from './report-body'
import {required} from './report-vectors.json'

async function fixture(manual=true){
  const directory=mkdtempSync(join(tmpdir(),'live-report-'))
  const keys=new Map<string,string>()
  const keychain={
    get:vi.fn(async({account}:{account:string})=>keys.get(account)!),
    set:vi.fn(async({account}:{account:string},value:string)=>{keys.set(account,value)}),
    delete:vi.fn(async({account}:{account:string})=>{keys.delete(account)}),
  }
  const calls:string[]=[],bodies:any[]=[],errors:unknown[]=[]
  let pub:KeyObject,now=0,url='',busy:boolean|undefined=false
  const sample:Sample={sourceIds:usage.sourceIds,windowSpeed:usage.windowSpeed,counters:[],network:false,
    traces:[{source:'codex',samples:[],start:1}],agents:[{source:'codex',phase:'generating',at:1792656931000,model:'secret-customer-model'}]}
  const wall=()=>1792656931000+now
  const name='racer-7k3m9q'
  const gate=Promise.withResolvers<void>()
  const mock={offline:false,incompatible:false,registration:0,rename:'',all:true,failure:'',privacy:'https://example.org/privacy',
    hold:false,closed:false,block:'',waiting:false}
  const server=createServer(async(req,res)=>{
    const path=req.url!,method=req.method!,headers=req.headers
    calls.push(method+' '+path)
    const chunks:Buffer[]=[]
    for await(const chunk of req)chunks.push(chunk)
    const raw=Buffer.concat(chunks)
    const body=raw.length?JSON.parse(raw.toString()):{}
    if(method===mock.block){
      mock.waiting=true
      res.once('close',()=>{mock.closed=true})
      await gate.promise
    }
    try{
      expect(headers['user-agent']).toBe('Clef/'+productVersion+' (macOS)')
      if(mock.offline){res.destroy();return}
      if(method==='GET'){
        if(mock.incompatible){res.end(JSON.stringify({versions:[2]}));return}
        expect(path).toBe('/.well-known/agent-speed-report')
        res.end(JSON.stringify({protocol:'agent-speed-report',versions:[1],service:{name:'Local',terms:'https://example.org',privacy:mock.privacy},api:url+'/api'}))
        return
      }
      const device=headers['x-agentspeed-device']
      if(path==='/api/v1/devices'){
        expect(Object.keys(body)).toEqual(expect.arrayContaining(required.registration))
        pub=createPublicKey({key:body.publicKey,format:'jwk'})
      }
      const signed=['AGENTSPEED-V1',method,headers.host,path,headers['x-agentspeed-timestamp'],headers['x-agentspeed-nonce'],device,
        createHash('sha256').update(raw).digest('hex')].join('\n')
      expect(verify('sha256',Buffer.from(signed),{key:pub,dsaEncoding:'ieee-p1363'},Buffer.from(String(headers['x-agentspeed-signature']),'base64url'))).toBe(true)
      if(method==='POST')expect(body.client).toMatchObject({app:'AgentSpeed',version:productVersion,via:'Clef',platform:'macOS'})
      if(method==='PATCH'||method==='DELETE')expect(path).toBe('/api/v1/devices/'+device)
      if(path==='/api/v1/reports'){
        bodies.push(body)
        for(const [k,v] of Object.entries({report:body,live:body.live,agents:body.live.agents,client:body.client,tokenDelta:body.delta,
          run:body.run,peak:body.peak,title:body.title,sourceEntry:body.sources?.[0],modelEntry:body.models?.[0]})){
          if(v||!k.endsWith('Entry'))expect(Object.keys(v)).toEqual(expect.arrayContaining(required[k as keyof typeof required]))
        }
        expect(body.deviceId).toBe(device)
        expect(raw.toString()).not.toMatch(/secret-customer|private-session|private-title|private-computer|\/Users\//)
      }
    }catch(e){errors.push(e)}
    if(mock.hold){res.on('close',()=>{mock.closed=true});return}
    if(path==='/api/v1/devices'&&mock.registration){
      res.statusCode=mock.registration
      if(mock.registration===429)res.setHeader('Retry-After','9')
      res.end()
      return
    }
    if(method==='PATCH'&&mock.rename){
      if(mock.rename==='offline'){res.destroy();return}
      res.statusCode=409
      res.end(JSON.stringify({error:{code:mock.rename}}))
      return
    }
    if(mock.failure&&path!=='/api/v1/devices'){
      res.statusCode=409
      res.end(JSON.stringify({error:{code:mock.failure,message:'not for display'}}))
    }else res.end(JSON.stringify({rank:18,intervalSeconds:5}))
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  url='http://127.0.0.1:'+(server.address() as {port:number}).port
  const reporting=vi.fn(),probe=vi.fn(async()=>busy)
  let state:ReportState
  const change=vi.fn((value:ReportState)=>{state=value})
  const create=()=>liveReport({directory,keychain,manual,change,probe,
    metrics:{sample:()=>sample,reporting,all:()=>mock.all,network:()=>sample.network},wall,clock:()=>now})
  let service=create()
  const cmd:typeof service.command=command=>service.command(command)
  async function until(test:()=>boolean){
    await vi.waitFor(()=>expect(test()).toBe(true),{interval:5,timeout:1500})
  }
  return {calls,bodies,keys,cmd,keychain,reporting,probe,mock,sample,get service(){return service},url,name,get state(){return state},until,change,
    release:gate.resolve,
    async restart(waitForReady=true){
      await service.stop()
      calls.length=bodies.length=0
      change.mockClear()
      service=create()
      if(waitForReady)await until(()=>change.mock.calls.length>0&&state.status!=='checking'&&state.status!=='registering')
    },
    file:join(directory,'live-report.json'),busy:(v?:boolean)=>{busy=v},
    async start(){
      await cmd({op:'service',url})
      await cmd({op:'start',username:name,sections:defaults})
    },
    elapse(ms:number){now+=ms},
    async advance(ms:number){
      for(let i=0;i<ms;i+=500){now+=500;await service.tick()}
    },
    async [Symbol.asyncDispose](){
      gate.resolve()
      mock.hold=false
      await service.stop()
      server.closeAllConnections()
      server.close()
      rmSync(directory,{recursive:true,force:true})
      expect(errors).toEqual([])
    }}
}
it('off has no clock, probe, keychain, worker ledger or network',async()=>{
  const timer=vi.spyOn(globalThis,'setInterval')
  try{
    await using f=await fixture(false)
    expect((await f.cmd({op:'read'})).status).toBe('off')
    await f.advance(60000)
    expect(timer).not.toHaveBeenCalled()
    expect(f.calls).toEqual([])
    for(const fn of [f.probe,f.reporting,...Object.values(f.keychain)])expect(fn).not.toHaveBeenCalled()
  }finally{timer.mockRestore()}
})
it('loopback: consent, registration, signed report, rename, pause, resume, deletion',async()=>{
  await using f=await fixture()
  await f.cmd({op:'service',url:f.url})
  const preview=JSON.parse((await f.cmd({op:'preview',username:f.name})).preview!)
  expect(preview).toMatchObject({deviceId:'开启后生成',run:'开启后生成',username:f.name})
  expect(f.keys.size).toBe(0)
  expect(f.calls).toHaveLength(1)
  await f.cmd({op:'start',username:f.name,sections:defaults})
  expect(f.keys.size).toBe(1)
  expect(statSync(f.file).mode&0o777).toBe(0o600)
  expect(readFileSync(f.file,'utf8')).not.toMatch(/PRIVATE|signature|secret-customer/)
  f.sample.counters=[{source:'codex',model:'secret-customer-model',total:{...zero(),output:50,requests:1}}]
  Object.assign(f.sample,{sid:'private-session',title:'private-title',computerName:'private-computer',path:'/Users/private'})
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
  expect(f.state.deviceId).toBe(f.bodies[0].deviceId)
  expect(f.bodies[0]).toMatchObject({activity:'active',delta:{output:50},models:[{id:'unknown'}]})
  expect(f.bodies[0]).not.toHaveProperty('traffic')
  await f.cmd({op:'rename',username:'racer-7k3m9r'})
  await f.cmd({op:'pause'})
  expect(f.state.deviceId).toBe(f.bodies[0].deviceId)
  await f.until(()=>f.bodies.length===2)
  expect(f.bodies[1]).toMatchObject({activity:'leaving',username:'racer-7k3m9r',delta:{output:0}})
  await f.advance(10000)
  expect(f.bodies).toHaveLength(2)
  await f.cmd({op:'resume'})
  await f.cmd({op:'forget'})
  expect(f.state.deviceId).toBeUndefined()
  expect(f.keys.size).toBe(0)
  expect(f.state.enabled).toBe(false)
  expect(f.calls.map(c=>c.split(' ')[0])).toEqual(['GET','POST','POST','PATCH','POST','DELETE'])
})
it('keeps the registered device ID when Keychain is unavailable on restart',async()=>{
  await using f=await fixture()
  await f.start()
  const id=f.state.deviceId
  expect(id).toBeTruthy()
  f.keychain.get.mockRejectedValueOnce(new Error('locked'))
  await f.restart()
  expect(f.state).toMatchObject({problem:'key',deviceId:id})
  expect(f.state.fingerprint).toBeUndefined()
})
it('backs off for Agent Speed and unreadable preferences, then resumes automatically',async()=>{
  await using f=await fixture()
  await f.start()
  await f.advance(500)
  f.busy(true)
  await f.advance(14500)
  expect(f.state.status).toBe('standby')
  expect(f.state.deviceId).toBe(f.bodies[0].deviceId)
  expect(f.bodies.at(-1).activity).toBe('leaving')
  const n=f.bodies.length
  f.busy()
  await f.advance(15000)
  expect(f.state.unknown).toBe(true)
  expect(f.bodies).toHaveLength(n)
  f.busy(false)
  await f.advance(15000)
  expect(f.state.status).toBe('active')
  await f.advance(5000)
  await f.until(()=>f.bodies.length===n+1)
})
it('retains credentials on failed deletion and supports explicit local removal',async()=>{
  await using f=await fixture()
  await f.start()
  f.mock.failure='forbidden'
  expect((await f.cmd({op:'forget'})).problem).toBe('delete')
  expect(f.keys.size).toBe(1)
  await f.cmd({op:'remove'})
  expect(f.state.deviceId).toBeUndefined()
  expect(f.keys.size).toBe(0)
})
it('stops on a taken nickname, filters server messages and requires consent for changed terms',async()=>{
  await using f=await fixture()
  await f.start()
  f.mock.failure='username_taken'
  await f.advance(5000)
  await f.until(()=>f.state.problem==='taken')
  expect(JSON.stringify(f.state)).not.toContain('not for display')
  f.mock.failure=''
  f.mock.privacy='https://example.org/changed'
  expect(await f.cmd({op:'check'})).toMatchObject({confirming:true,problem:'changed'})
  expect(await f.cmd({op:'cancel'})).toMatchObject({enabled:false})
  await f.advance(15000)
  expect(f.bodies).toHaveLength(1)
})
it('sends one departure on lock and starts a fresh ledger on wake',async()=>{
  await using f=await fixture()
  await f.start()
  await f.advance(500)
  await f.service.suspend(true)
  await f.service.suspend(true)
  expect(f.bodies.map(r=>r.activity)).toEqual(['leaving'])
  expect(f.reporting.mock.calls.at(-1)).toEqual([])
  await f.advance(30000)
  await f.service.suspend(false)
  await f.advance(5000)
  await f.until(()=>f.bodies.length===2)
  expect(f.bodies[1].windowMs).toBe(5000)
  expect(f.bodies[1].run.seq).toBeGreaterThan(f.bodies[0].run.seq)
})
it('bounds quit even if the receiver never answers',async()=>{
  await using f=await fixture()
  await f.start()
  await f.advance(500)
  f.mock.hold=true
  const at=performance.now()
  await f.service.stop()
  expect(performance.now()-at).toBeLessThan(1250)
  expect(f.bodies.map(r=>r.activity)).toEqual(['leaving'])
})
it('re-registers unknown devices once per hour and stops on the next rejection',async()=>{
  await using f=await fixture()
  await f.start()
  f.mock.failure='unknown_device'
  await f.advance(5000)
  await f.until(()=>f.calls.length===4&&f.state.status==='idle')
  expect(f.calls.at(-1)).toBe('POST /api/v1/devices')
  await f.advance(5000)
  await f.until(()=>f.state.problem==='rejected')
  expect(f.calls.filter(v=>v==='POST /api/v1/devices')).toHaveLength(2)
})
it('keeps previews local and does not share network traffic without both switches',async()=>{
  await using f=await fixture()
  await f.start()
  f.sample.network=true
  f.sample.traffic={at:1792656931500,ms:500,rows:[{source:'codex',rx:20,tx:10}]}
  await f.advance(500)
  const preview=async()=>JSON.parse((await f.cmd({op:'preview'})).preview!)
  const next=await preview()
  expect(next.traffic).toBeUndefined()
  expect(next.run.seq).toBe(1)
  expect(f.calls.length).toBe(2)
  await f.cmd({op:'sections',sections:{traffic:true,sources:false,models:false}})
  expect((await preview()).traffic.rxBytesPerSecond).toBe(20)
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
  expect(f.bodies[0].run).toEqual(next.run)
  expect(f.bodies[0].traffic.status).toBe('ok')
  expect(f.bodies[0].sources).toBeUndefined()
  expect(f.bodies[0].models).toBeUndefined()
  f.sample.network=false
  await f.advance(500)
  expect(f.state.sections.traffic).toBe(false)
  expect(await preview()).not.toHaveProperty('traffic')
})
it('starts in standby with no reports, reuses identity after disabling and never sends while disabled',async()=>{
  await using f=await fixture()
  f.busy(true)
  await f.start()
  expect(f.state.status).toBe('standby')
  await f.advance(30000)
  expect(f.calls).toHaveLength(1)
  f.busy(false)
  await f.advance(15000)
  expect(f.calls).toHaveLength(2)
  await f.cmd({op:'disable'})
  await f.until(()=>f.bodies.length===1)
  const count=f.calls.length
  await f.advance(50000)
  expect(f.calls.length).toBe(count)
  expect(f.keychain.get).not.toHaveBeenCalled()
  await f.start()
  expect(f.keychain.set).toHaveBeenCalledTimes(1)
  expect(f.keychain.get).toHaveBeenCalledOnce()
})

it('reopens a disabled profile for review without resuming reports',async()=>{
  await using f=await fixture()
  await f.start()
  await f.service.stop(false)
  await f.restart(false)
  const setup=await f.cmd({op:'open'})
  expect(setup).toMatchObject({enabled:false,confirming:true,username:f.name,service:{origin:f.url}})
  await f.advance(30000)
  expect(f.calls).toHaveLength(1)
  expect(f.bodies).toEqual([])
  expect(f.keychain.get).not.toHaveBeenCalled()
})

it('offline restart keeps consent and resumes delivery without user input',async()=>{
  await using f=await fixture(false)
  await f.start()
  f.mock.offline=true
  await f.restart()
  expect(f.state.confirming).toBeFalsy()
  expect(f.state).toMatchObject({status:'idle',enabled:true,username:f.name})
  expect(JSON.parse(readFileSync(f.file,'utf8')).enabled).toBe(true)
  f.elapse(5000)
  await f.until(()=>f.state.status==='retrying')
  f.mock.offline=false
  f.elapse(2000)
  await f.until(()=>f.state.rank===18)
  expect(f.calls.filter(v=>v.startsWith('GET'))).toHaveLength(1)
})
it('paused restart makes zero requests until resumed',async()=>{
  await using f=await fixture()
  await f.start()
  await f.cmd({op:'pause'})
  await f.restart()
  await f.advance(30000)
  expect(f.state.status).toBe('paused')
  expect(f.calls).toEqual([])
  await f.cmd({op:'resume'})
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
})
it('restart with changed policies requires fresh consent before sending',async()=>{
  await using f=await fixture()
  await f.start()
  f.mock.privacy='https://example.org/new'
  await f.restart()
  await f.advance(30000)
  expect(f.state).toMatchObject({confirming:true,problem:'changed'})
  expect(f.state.deviceId).toBeUndefined()
  expect(f.calls).toEqual(['GET /.well-known/agent-speed-report'])
  await f.cmd({op:'start',username:f.name,sections:defaults})
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
})
it('registration after standby retries transient errors with backoff and Retry-After',async()=>{
  await using f=await fixture()
  f.busy(true)
  await f.start()
  f.busy(false)
  f.mock.registration=500
  await f.advance(15000)
  expect(f.state.status).toBe('retrying')
  expect(f.state.deviceId).toBeUndefined()
  await f.advance(1500)
  expect(f.calls.length).toBe(2)
  await f.advance(500)
  expect(f.calls.length).toBe(3)
  f.mock.registration=429
  await f.advance(3500)
  expect(f.calls.length).toBe(3)
  await f.advance(3000)
  expect(f.calls.length).toBe(4)
  f.mock.registration=0
  await f.advance(6000)
  expect(f.calls.length).toBe(4)
  await f.advance(3000)
  expect(f.calls.length).toBe(5)
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
})
it('re-registration retries within one hourly attempt without sending unregistered reports',async()=>{
  await using f=await fixture()
  await f.start()
  f.mock.failure='unknown_device'
  f.mock.registration=429
  await f.advance(5000)
  await f.until(()=>f.calls.length===4&&f.state.status!=='registering')
  expect(f.state.status).toBe('retrying')
  f.mock.registration=0
  await f.advance(8500)
  expect(f.calls).toHaveLength(4)
  await f.advance(500)
  expect(f.calls.at(-1)).toBe('POST /api/v1/devices')
  expect(f.calls).toHaveLength(5)
  await f.advance(5000)
  await f.until(()=>f.state.problem==='rejected')
  expect(f.calls).toHaveLength(6)
})
for(const [reason,error] of [['username_taken','taken'],['username_invalid','invalid'],['offline','offline']]){
  it('rename '+reason+' keeps reporting under the previous name',async()=>{
    await using f=await fixture()
    await f.start()
    await f.advance(500)
    f.mock.rename=reason
    const reply=await f.cmd({op:'rename',username:'racer-alt'})
    expect(reply).toMatchObject({status:'active',username:f.name,renameError:error})
    expect(await f.cmd({op:'read'})).not.toHaveProperty('renameError')
    await f.advance(4500)
    await f.until(()=>f.state.rank===18)
    expect(f.bodies[0].username).toBe(f.name)
  })
}
for(const action of ['pause','disable','suspend'] as const)it(action+' publishes immediately and bounds a hung departure',async()=>{
  await using f=await fixture()
  await f.start()
  await f.advance(500)
  f.mock.hold=true
  const at=performance.now()
  const done=action==='suspend'?f.service.suspend(true):f.cmd({op:action})
  try{
    await f.until(()=>f.bodies.length===1)
    if(action!=='suspend')expect(f.state.status).toBe(action==='pause'?'paused':'off')
    await done
    if(action!=='suspend')expect(performance.now()-at).toBeLessThan(500)
    await f.until(()=>f.mock.closed)
    expect(performance.now()-at).toBeLessThan(1250)
    expect(f.bodies[0].activity).toBe('leaving')
  }finally{f.mock.hold=false}
},10000)
it('incompatible discovery is distinct from an unreachable server',async()=>{
  await using f=await fixture()
  f.mock.incompatible=true
  expect((await f.cmd({op:'service',url:f.url})).problem).toBe('unsupported')
  f.mock.offline=true
  expect((await f.cmd({op:'check'})).problem).toBe('offline')
})
it('unchanged ticks do not broadcast; settings and delivery each publish once',async()=>{
  await using f=await fixture()
  await f.start()
  await f.advance(500)
  f.change.mockClear()
  await f.advance(3000)
  expect(f.change).not.toHaveBeenCalled()
  f.sample.network=true
  await f.advance(1000)
  expect(f.change).toHaveBeenCalledOnce()
  await f.advance(500)
  await f.until(()=>f.state.rank===18)
  expect(f.change).toHaveBeenCalledTimes(2)
})
it('local statistics switch reaches the report view independently of traffic',async()=>{
  await using f=await fixture()
  f.sample.network=true
  f.mock.all=false
  await f.start()
  expect(f.state).toMatchObject({all:false,network:true})
  f.mock.all=true
  await f.advance(500)
  expect(f.state).toMatchObject({all:true,network:true})
})

it('a late standby departure cannot overwrite a user pause',async()=>{
  await using f=await fixture()
  await f.start()
  await f.advance(500)
  f.busy(true)
  f.mock.hold=true
  f.elapse(14500)
  const pending=f.service.tick()
  await f.until(()=>f.bodies.length===1)
  await f.cmd({op:'pause'})
  await pending
  expect(f.state.status).toBe('paused')
})
it('initial registration recovers from a disconnected receiver',async()=>{
  await using f=await fixture()
  await f.cmd({op:'service',url:f.url})
  f.mock.offline=true
  expect((await f.cmd({op:'start',username:f.name,sections:defaults})).status).toBe('retrying')
  f.mock.offline=false
  await f.advance(2000)
  expect(f.calls.filter(c=>c.endsWith('/devices'))).toHaveLength(2)
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
})

for(const op of ['disable','pause'] as const){
  for(const stage of ['discovery','registration'] as const){
    it(op+' interrupts startup '+stage+' and persists before the server replies',async()=>{
      await using f=await fixture()
      // Save an enabled, unregistered profile so either stale continuation would register.
      f.busy(true)
      await f.start()
      f.busy(false)
      f.mock.block=stage==='discovery'?'GET':'POST'
      await f.restart(false)
      await f.until(()=>f.mock.waiting)
      expect(f.state.status).toBe(stage==='discovery'?'checking':'registering')
      const paused=op==='pause',status=paused?'paused':'off'
      const at=performance.now()
      expect(await f.cmd({op})).toMatchObject({status,enabled:paused})
      expect(performance.now()-at).toBeLessThan(500)
      expect(f.state.status).toBe(status)
      const saved=readFileSync(f.file,'utf8')
      expect(JSON.parse(saved)).toMatchObject({enabled:paused,paused,profiles:[{registered:false}]})
      f.change.mockClear()
      await f.until(()=>f.mock.closed)
      f.release()
      await f.advance(30000)
      expect(f.calls).toEqual(stage==='discovery'?['GET /.well-known/agent-speed-report']:
        ['GET /.well-known/agent-speed-report','POST /api/v1/devices'])
      expect(f.change).not.toHaveBeenCalled()
      expect(readFileSync(f.file,'utf8')).toBe(saved)
    })
  }
  it(op+' interrupts a pending rename without reviving the old operation',async()=>{
    await using f=await fixture()
    await f.start()
    f.mock.block='PATCH'
    const rename=f.cmd({op:'rename',username:'racer-alt'})
    await f.until(()=>f.mock.waiting)
    const status=op==='pause'?'paused':'off'
    expect((await f.cmd({op})).status).toBe(status)
    await f.until(()=>f.mock.closed)
    f.release()
    expect(await rename).toEqual(await f.cmd({op:'read'}))
    await f.advance(30000)
    expect(f.state).toMatchObject({status,username:f.name})
    expect(JSON.parse(readFileSync(f.file,'utf8')).profiles[0].username).toBe(f.name)
    expect(f.bodies).toEqual([])
  })
}
it('disable during a restart ignores a late key lookup failure',async()=>{
  await using f=await fixture()
  await f.start()
  const lookup=Promise.withResolvers<string>()
  f.keychain.get.mockReturnValueOnce(lookup.promise)
  await f.restart(false)
  await f.until(()=>f.keychain.get.mock.calls.length===1)
  expect((await f.cmd({op:'disable'})).status).toBe('off')
  lookup.reject(Error('interrupted'))
  await f.advance(30000)
  expect(f.state.status).toBe('off')
  expect(f.calls).toEqual(['GET /.well-known/agent-speed-report'])
})
it('incompatible startup discovery uses the saved service until a report is rejected',async()=>{
  await using f=await fixture()
  await f.start()
  const service=f.state.service
  f.mock.incompatible=true
  await f.restart()
  expect(f.state).toMatchObject({enabled:true,status:'idle',service,confirming:false})
  await f.advance(5000)
  await f.until(()=>f.state.rank===18)
  f.mock.failure='forbidden'
  await f.advance(5000)
  await f.until(()=>f.state.status==='attention')
  expect(f.state.problem).toBe('forbidden')
  expect(f.calls).toEqual(['GET /.well-known/agent-speed-report','POST /api/v1/reports','POST /api/v1/reports'])
})

it('keeps a paused profile offline across extension disable and re-enable',async()=>{
  await using f=await fixture()
  await f.start()
  await f.cmd({op:'pause'})
  await f.service.stop(false)
  await f.restart()
  expect(f.service.view()).toMatchObject({enabled:true,status:'paused',username:f.name})
  expect(f.calls).toEqual([])
})
