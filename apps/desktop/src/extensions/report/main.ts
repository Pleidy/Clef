import type { MainExtension } from '../../main/extensions'
import { manifest } from './manifest'
import { ReportLedger } from './report-ledger'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { parseBinary } from 'plist'
import { homedir } from 'node:os'
import { isDeepStrictEqual,promisify } from 'node:util'
import { join } from 'node:path'
import { readFileSync,renameSync,writeFileSync } from 'node:fs'
import { keychainServices, type macKeychain } from '@clef/keychain'
import { defaults,preset,randomName,validateName,type Problem,type ReportCommand,type ReportState,type Sections,type Service } from './types'
import { credentials,discover,generate,signed,UnsupportedService,type Credentials,type Reply } from './report-protocol'
import { ReportWindow,measure,type Metrics } from './report-body'
import { initial,schedule,type Ticket } from './report-schedule'

const exec=promisify(execFile)
export async function agentSpeed():Promise<boolean|undefined>{
  try{await exec('/usr/bin/pgrep',['-x','AgentSpeed'],{timeout:2000})}
  catch(e){return (e as {code?:number}).code===1?false:undefined}
  return reportEnabled(join(homedir(),'Library/Preferences/io.github.zoefix.agentspeed.plist'))
}
export async function reportEnabled(file:string):Promise<boolean|undefined>{
  const options={timeout:2000,maxBuffer:1024*1024}
  try{
    const result=await exec('/usr/bin/plutil',['-extract','report','raw','-expect','data',file],options).catch(()=>undefined)
    if(!result){
      // Missing keys, type mismatches and damaged files all give a nonzero exit.
      // Only a valid preference dictionary without the key means reporting is off.
      const {stdout}=await exec('/usr/bin/plutil',['-convert','binary1','-o','-',file],{...options,encoding:'buffer'})
      const prefs=parseBinary(stdout)
      if(prefs&&typeof prefs==='object'&&!Array.isArray(prefs)&&!(prefs instanceof Uint8Array)&&
          !(prefs instanceof Date)&&!Object.hasOwn(prefs,'report'))return false
      return
    }
    const data=Buffer.from(result.stdout,'base64')
    const enabled=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))?.enabled
    if(typeof enabled==='boolean')return enabled
  }catch{ /* Never log preferences or decoding errors. Unknown means standby. */ }
}
type Profile={service:Service;username:string;deviceId:string;registered:boolean}
type Saved={profiles:Profile[];enabled:boolean;paused:boolean;sections:Sections}
type Options={
  directory:string;keychain:ReturnType<typeof macKeychain>;metrics:Metrics&{network:()=>boolean;all:()=>boolean}
  change:(state:ReportState)=>void;probe?:typeof agentSpeed;wall?:()=>number;clock?:()=>number;manual?:boolean
}
const same=(a:Service,b:Service)=>a.api===b.api&&a.terms===b.terms&&a.privacy===b.privacy
const ref=(p:Profile)=>({service:keychainServices.report,account:p.service.origin})

export function liveReport({directory,keychain,metrics,change,probe=agentSpeed,wall=Date.now,clock=()=>Math.floor(performance.now()),manual}:Options){
  const file=join(directory,'live-report.json')
  let saved:Saved={enabled:false,paused:false,profiles:[],sections:{...defaults}}
  try{
    const data=JSON.parse(readFileSync(file,'utf8'))
    if(Array.isArray(data.profiles)&&data.sections&&data.profiles.every((p:Profile)=>p.service?.origin&&p.deviceId))saved=data
  }catch{ /* first start */ }
  let profile:Profile|undefined=saved.profiles[0],key:Credentials|undefined
  const s:ReportState={enabled:saved.enabled,status:'off',service:profile?.service,sections:saved.sections,
    username:profile?.username??'',speed:0,network:metrics.network(),all:metrics.all()}
  function view(){
    const deviceId=s.enabled&&!s.confirming&&profile?.registered?profile.deviceId:undefined
    return {...s,deviceId,hasRun:!!run&&!!key,network:metrics.network(),all:metrics.all()}
  }
  let published:ReportState|undefined
  function publish(){
    const next=view()
    if(isDeepStrictEqual(published,next))return
    published=next
    change(next)
  }
  function save(){
    writeFileSync(file+'.tmp',JSON.stringify(saved),{mode:0o600})
    renameSync(file+'.tmp',file)
  }
  let timer:NodeJS.Timeout|undefined,stopped=false,sleep=false,checking=false,editing=false
  let run='',scheduler=initial(),window=new ReportWindow(),correction=0,strikes=0,nextProbe=0
  let lastRegistration=-Infinity,blockedUntil=0,controller=new AbortController()
  let registrationAt=0,registrationFailures=0
  let flight:Promise<void>|undefined
  const bodies=new Map<number,string>()
  let mustConfirm=false,operation=0,checkOnResume=saved.enabled&&saved.paused
  let selection=profile?.service.origin??preset
  function stopTimer(){clearInterval(timer);timer=undefined}
  function clear(){
    controller.abort()
    controller=new AbortController()
    bodies.clear()
    flight=undefined
  }
  function fail(problem:Problem){
    stopTimer()
    clear()
    metrics.reporting()
    s.status='attention'
    s.problem=problem
    publish()
  }
  function resetRun(resume=false){
    clear()
    const seq=resume&&run?scheduler.seq:0
    if(!resume||!run)run=randomUUID()
    scheduler={...initial(profile!.service.limits),seq,until:blockedUntil,start:clock(),
      interval:resume?scheduler.interval:profile!.service.limits.intervalSeconds*1000}
    const since=wall()
    window=new ReportWindow(since)
    metrics.reporting(since)
    s.status='idle'
    s.problem=undefined
    s.speed=0
    strikes=0
  }
  function enableTimer(){
    if(!manual&&!timer&&!sleep&&!stopped)timer=setInterval(()=>void tick().catch(()=>fail('storage')),500)
  }
  async function loadKey(p:Profile,signal:AbortSignal){
    if(!key||key.deviceId!==p.deviceId){
      const pem=await keychain.get(ref(p))
      if(signal.aborted)return
      key=credentials(p.deviceId,pem)
    }
    s.fingerprint=key.fingerprint
    return key
  }
  function react(r:Reply){
    if(r.outcome.kind==='limit')blockedUntil=clock()+r.outcome.seconds*1000
    if(r.action==='clock'){
      const offset=(r.serverTime??Infinity)-Math.floor(wall()/1000)
      if(Math.abs(offset)>86400)return 'clock'
      correction=offset*1000
    }
    return r.problem
  }
  async function manage(op:'register'|'rename'|'delete',value:string):Promise<Reply|undefined>{
    const p=profile!,signal=controller.signal
    if(clock()<blockedUntil)return {outcome:{kind:'limit',seconds:(blockedUntil-clock())/1000}}
    const c=await loadKey(p,signal)
    if(!c||signal.aborted||sleep||stopped)return
    let reply=await signed(p.service,c,op,value,wall()+correction,signal)
    if(signal.aborted)return
    if(reply.outcome.kind==='again'||reply.action==='clock'&&!react(reply)){
      reply=await signed(p.service,c,op,value,wall()+correction,signal)
      if(signal.aborted)return
    }
    if(op==='delete')react(reply)
    return reply
  }
  async function register(){
    if(clock()<Math.max(registrationAt,blockedUntil)){
      s.status='retrying'
      publish()
      return false
    }
    const signal=controller.signal
    s.status='registering'
    publish()
    const reply=await manage('register',profile!.username)
    if(!reply||signal.aborted)return false
    const {outcome}=reply,problem=react(reply)
    if(outcome.kind!=='ok'){
      if(problem){fail(problem);return false}
      strikes=outcome.kind==='lost'?strikes+1:0
      if(strikes>=3){fail('rejected');return false}
      if(outcome.kind==='limit')registrationAt=blockedUntil
      else{
        registrationFailures++
        registrationAt=clock()+(registrationFailures===1?2000:Math.min(300000,5000*2**(registrationFailures-2)))
      }
      s.status='retrying'
      publish()
      return false
    }
    registrationAt=registrationFailures=0
    profile!.registered=true
    save()
    return true
  }
  async function rename(username:string):Promise<ReportState['renameError']>{
    if(validateName(username,profile!.service.username))return 'invalid'
    if(!profile!.registered)return
    const reply=await manage('rename',username)
    if(reply?.outcome.kind==='ok')return
    return reply?.problem==='taken'||reply?.problem==='invalid'?reply.problem:'offline'
  }
  async function inspect(resume=false){
    const signal=controller.signal
    const busy=await probe()
    if(signal.aborted||!s.enabled||sleep||stopped||s.confirming||saved.paused)return
    nextProbe=clock()+15000
    if(busy!==false){
      if(s.status!=='standby'){
        const pending=leave(),departure=controller
        await pending
        if(controller!==departure)return
        metrics.reporting()
      }
      s.status='standby'
      s.unknown=busy===undefined
    }else if(s.status==='standby'||s.status==='checking'||s.status==='registering'){
      if(!profile!.registered&&!await register())return
      if(signal.aborted)return
      resetRun(resume)
    }
    publish()
  }
  async function begin(resume=false){
    const signal=controller.signal,token=operation
    s.status='checking'
    s.problem=undefined
    publish()
    try{await loadKey(profile!,signal)}catch{if(!signal.aborted)fail('key');return}
    if(signal.aborted)return
    if(saved.paused){s.status='paused';publish();return}
    if(sleep||stopped)return
    await inspect(resume)
    if(token===operation&&!s.problem&&s.enabled&&!saved.paused)enableTimer()
  }
  function advance(result:ReturnType<typeof schedule>){
    scheduler=result.state
    for(const seq of result.lost)bodies.delete(seq)
    if(result.send)flight=send(result.send).catch(()=>fail('storage'))
  }
  async function send(ticket:Ticket){
    const signal=controller.signal
    const deadline=ticket.single?AbortSignal.any([signal,AbortSignal.timeout(1000)]):signal
    const r=await signed(profile!.service,key!,'report',bodies.get(ticket.seq)!,wall()+correction,deadline)
    if(signal.aborted)return
    flight=undefined
    const at=clock()
    // A voluntary departure is a single attempt, never a trigger for new work.
    if(ticket.single){
      bodies.delete(ticket.seq)
      scheduler=schedule(scheduler,{at,seq:ticket.seq,outcome:r.outcome.kind==='ok'?r.outcome:{kind:'lost'}}).state
      return
    }
    const problem=react(r)
    if(problem)return fail(problem)
    strikes=r.action==='strike'?strikes+1:0
    if(strikes>=3)return fail('rejected')
    if(r.action==='run'){resetRun();publish();return}
    if(r.action==='register'){
      if(at-lastRegistration<3600000)return fail('rejected')
      lastRegistration=at
      run=''
      metrics.reporting()
      profile!.registered=false
      save()
      clear()
      const attempt=controller.signal
      if(await register()&&!attempt.aborted&&!sleep&&!stopped){resetRun();publish()}
      return
    }
    if(r.outcome.kind==='ok'){
      s.delivered=wall()
      s.rank=r.rank??s.rank
      bodies.delete(ticket.seq)
      s.status=scheduler.mode==='active'?'active':'idle'
    }else s.status='retrying'
    advance(schedule(scheduler,{at,seq:ticket.seq,outcome:r.outcome},.8+Math.random()*.4))
    publish()
  }
  function step(pausing=false){
    const t=clock(),now=wall(),sample=metrics.sample()
    if(s.sections.traffic&&!sample.network){
      saved.sections=s.sections={...s.sections,traffic:false}
      save()
      clear()
      scheduler.slot=scheduler.waiting=undefined
    }
    if(scheduler.previous!=null&&t-scheduler.previous>15000)window.gap()
    const {active,speed}=window.tick(sample,now,t,s.sections.traffic)
    const result=schedule(scheduler,{at:t,active,event:pausing?'pause':scheduler.paused?'resume':undefined},.8+Math.random()*.4)
    const ticket=result.build
    if(ticket)bodies.set(ticket.seq,window.build(sample,now,correction,ticket,profile!.service,s.sections,s.username,key!.deviceId,run))
    if(ticket||result.discard)window.discard(sample)
    s.speed=speed
    if(s.status!=='retrying')s.status=result.state.mode==='active'?'active':'idle'
    advance(result)
  }
  async function tick(){
    if(!s.enabled||s.confirming||sleep||stopped||editing||checking||saved.paused||s.status==='attention'||s.status==='registering')return
    checking=true
    try{
      if(clock()>=nextProbe)await inspect()
      if(!sleep&&!stopped&&!editing&&['active','idle','retrying'].includes(s.status)){
        if(!profile!.registered){
          const signal=controller.signal
          if(!await register()||signal.aborted)return
          resetRun()
        }
        step()
        publish()
      }
    }finally{checking=false}
  }
  function leave(){
    clear()
    if(!run||!key||!profile?.registered||!['active','idle','retrying'].includes(s.status))return
    scheduler.slot=scheduler.waiting=undefined
    step(true)
    return flight
  }
  function effective(sections:Sections,service:Service):Sections{
    return {models:sections.models&&service.sections.models,sources:sections.sources&&service.sections.sources,
      traffic:sections.traffic&&service.sections.traffic&&metrics.network()}
  }
  async function choose(url:string,resume=false){
    selection=url
    s.status='checking'
    s.problem=undefined
    s.confirming=!resume
    if(!resume)s.service=undefined
    publish()
    const signal=controller.signal
    let service:Service
    try{service=await discover(url,signal)}catch(error){
      if(signal.aborted)return
      if(resume&&profile)return begin()
      return fail(error instanceof UnsupportedService?'unsupported':'offline')
    }
    if(signal.aborted)return
    const p=saved.profiles.find(p=>p.service.origin===service.origin)
    s.service=service
    s.username=p?.username??randomName()
    s.sections=effective(p?saved.sections:defaults,service)
    s.status='off'
    if(p===profile&&p&&!same(p.service,service))mustConfirm=true
    if(resume&&p===profile&&p&&same(p.service,service)){
      mustConfirm=false
      p.service=service
      s.confirming=false
      save()
      await begin()
    }else{
      s.confirming=true
      if(p&&!same(p.service,service))s.problem='changed'
    }
  }
  async function activate(username:string,sections:Sections){
    const service=s.service,signal=controller.signal
    if(!service||!s.confirming)return
    if(validateName(username,service.username))return fail('invalid')
    let p=saved.profiles.find(v=>v.service.origin===service.origin)
    if(!p){
      const pem=generate()
      p={service,deviceId:randomUUID(),username,registered:false}
      await keychain.set(ref(p),pem)
      if(signal.aborted)return
      key=credentials(p.deviceId,pem)
    }
    if(p.service.api!==service.api)p.registered=false
    p.service=service
    if(profile?.service.origin!==service.origin){registrationAt=registrationFailures=blockedUntil=0;lastRegistration=-Infinity;correction=0}
    profile=p
    selection=service.origin
    mustConfirm=false
    saved.profiles=[p,...saved.profiles.filter(v=>v!==p)]
    saved.sections=s.sections=effective(sections,service)
    s.confirming=false
    s.enabled=saved.enabled=true
    checkOnResume=saved.paused=false
    s.problem=undefined
    s.rank=s.delivered=undefined
    run=''
    if(!p.registered)p.username=username
    s.username=p.username
    save()
    if(username!==p.username){
      const error=await rename(username)
      if(signal.aborted)return
      if(error){
        await begin()
        return error
      }
      p.username=s.username=username
      save()
    }
    await begin()
  }
  async function edit(cmd:ReportCommand,token:number):Promise<ReportState['renameError']|void>{
    switch(cmd.op){
      case 'open':case 'service':
        if(s.enabled&&!s.confirming){
          mustConfirm=false
          await leave()
          if(token!==operation)return
          metrics.reporting()
          stopTimer()
        }
        return choose(cmd.op==='service'?cmd.url:profile?.service.origin??preset)
      case 'cancel':
        clear()
        selection=profile?.service.origin??preset
        if(mustConfirm&&s.enabled){
          saved.enabled=s.enabled=false
          saved.paused=false
          key=undefined
          stopTimer()
          metrics.reporting()
          save()
        }
        mustConfirm=false
        s.confirming=false
        s.service=profile?.service
        s.problem=undefined
        s.sections=saved.sections
        s.username=profile?.username??''
        if(s.enabled)return begin()
        s.status='off'
        return
      case 'check':
        if(s.enabled&&!s.confirming&&s.status!=='attention'&&s.status!=='off')return
        return choose(selection,s.enabled&&!s.confirming)
      case 'start':return activate(cmd.username,cmd.sections)
      case 'pause':case 'disable':
        if(!s.enabled&&!s.confirming)return
        stopTimer()
        void leave()
        metrics.reporting()
        saved.paused=cmd.op==='pause'&&s.enabled
        checkOnResume=saved.paused&&(checkOnResume||s.status==='checking'||mustConfirm)
        if(s.confirming){
          s.confirming=mustConfirm=false
          s.service=profile?.service
          s.username=profile?.username??''
          s.sections=saved.sections
          selection=profile?.service.origin??preset
        }
        s.enabled=saved.enabled=saved.paused
        s.status=s.enabled?'paused':'off'
        s.problem=undefined
        if(!s.enabled)key=undefined
        save()
        return
    }
    if(!profile||!s.enabled||s.confirming)return
    switch(cmd.op){
      case 'sections':
        saved.sections=s.sections=effective(cmd.sections,profile.service)
        save()
        if(run){
          clear()
          scheduler.slot=scheduler.waiting=undefined
          window.discard(metrics.sample())
          scheduler.start=clock()
        }
        return
      case 'resume':
        if(!saved.paused)return
        saved.paused=false
        save()
        if(checkOnResume){checkOnResume=false;return choose(selection,true)}
        return begin(!!run)
      case 'rename':{
        while(flight){
          await flight
          if(token!==operation)return
        }
        if(scheduler.slot||scheduler.waiting){
          clear()
          scheduler.slot=scheduler.waiting=undefined
        }
        const error=await rename(cmd.username)
        if(token!==operation)return
        if(error)return error
        profile.username=s.username=cmd.username
        save()
        if(s.status==='attention')await begin()
        return
      }
      case 'forget':case 'remove':
        if(cmd.op==='remove'&&s.problem!=='delete')return
        stopTimer()
        clear()
        metrics.reporting()
        if(cmd.op==='forget'){
          try{
            const reply=await manage('delete','')
            if(token!==operation)return
            if(reply?.outcome.kind!=='ok')return fail('delete')
          }catch{if(token===operation)fail('delete');return}
        }
        if(!keychain.delete)return fail('key')
        await keychain.delete(ref(profile))
        if(token!==operation)return
        saved.profiles=saved.profiles.filter(p=>p!==profile)
        saved.enabled=saved.paused=s.enabled=false
        profile=key=undefined
        run=''
        Object.assign(s,{status:'off',username:'',fingerprint:undefined,service:undefined,problem:undefined,rank:undefined,delivered:undefined})
        selection=preset
        save()
    }
  }
  async function command(cmd:ReportCommand):Promise<ReportState>{
    if(cmd.op==='read'||stopped)return view()
    if(cmd.op==='preview'&&s.service&&(s.enabled||s.confirming)){
      const example=!!s.confirming||!run||!key,placeholder=cmd.english?'Generated on start':'开启后生成'
      const sample=metrics.sample(),now=wall(),w=example?new ReportWindow():window
      const ticket:Ticket={at:clock(),seq:example?1:scheduler.seq+1,windowMs:example?0:clock()-(scheduler.start??clock()),
        activity:measure(sample,now).active||!example&&scheduler.mode==='active'?'active':'idle',single:false}
      const data=JSON.parse(w.build(sample,now,correction,ticket,s.service,effective(cmd.sections??s.sections,s.service),
        cmd.username??s.username,example?placeholder:key!.deviceId,example?placeholder:run))
      if(example)data.run=placeholder
      return {...view(),preview:JSON.stringify(data,null,2)}
    }
    // Pause and disable supersede pending work. leave() aborts I/O, and the
    // operation token also fences continuations that were already queued.
    const interrupt=cmd.op==='pause'||cmd.op==='disable'
    if(editing&&!interrupt&&!(cmd.op==='cancel'&&s.confirming&&s.status==='checking'))return view()
    const token=++operation
    editing=true
    let renameError:ReportState['renameError']|void
    try{renameError=await edit(cmd,token)}catch{if(operation===token)fail('storage');return view()}
    finally{if(operation===token)editing=false}
    if(operation!==token)return view()
    publish()
    return renameError?{...view(),renameError}:view()
  }
  async function suspend(value:boolean){
    if(value===sleep||stopped)return
    sleep=value
    if(!s.enabled||saved.paused)return
    if(value){
      stopTimer()
      await leave()
      if(sleep){clear();metrics.reporting()}
    }else if(!s.confirming&&s.status!=='attention'){
      clear()
      await begin(!!run)
    }else if(s.confirming&&s.status==='checking')fail('offline')
  }
  async function stop(quitting=true){
    if(stopped)return
    operation++
    if(!quitting&&saved.enabled){saved.enabled=false;saved.paused=false;save()}
    stopped=true
    stopTimer()
    if(!s.enabled||sleep){clear();return}
    try{await leave()}finally{clear();metrics.reporting()}
  }
  if(profile&&saved.enabled){
    if(saved.paused){s.status='paused';publish()}
    else void command({op:'check'})
  }
  return {command,tick,suspend,stop,view}
}

const sections=z.strictObject({sources:z.boolean(),models:z.boolean(),traffic:z.boolean()})
const username=z.string().max(128)
const reportRequest=z.discriminatedUnion('op',[
  z.strictObject({op:z.enum(['read','open','check','pause','resume','forget','remove','cancel'])}),
  z.strictObject({op:z.literal('preview'),username:username.optional(),sections:sections.optional(),english:z.boolean().optional()}),
  z.strictObject({op:z.literal('service'),url:z.string().max(2048)}),
  z.strictObject({op:z.literal('start'),username,sections}),
  z.strictObject({op:z.literal('rename'),username}),
  z.strictObject({op:z.literal('sections'),sections}),
])

function savedReport(directory:string):Saved | undefined {
  try { return JSON.parse(readFileSync(join(directory,'live-report.json'),'utf8')) }
  catch { return undefined }
}

export default {
  manifest,
  initial:(_,directory)=>savedReport(directory)?.enabled===true,
  canResume:directory=>savedReport(directory)?.enabled===true,
  accounts:directory=>savedReport(directory)?.profiles.map(p=>p.service.origin) ?? [],
  ledger:ReportLedger,
  start({directory,keychain,dependencies,publish}) {
    const report=liveReport({directory,keychain,metrics:dependencies.usage as import('../main').usage.UsageSource,change:publish})
    if (!report.view().enabled) void report.command({op:'open'})
    return {
      command:value=>report.command(reportRequest.parse(value)),
      suspend:report.suspend,
      stop:report.stop,
    }
  },
} satisfies MainExtension & {ledger:typeof ReportLedger}
