import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { extensionHost, type MainExtension } from '../src/main/extensions'
import * as registry from '../src/extensions/main'
import { fileSettings } from '../src/main/settings'

const temp=()=>mkdtempDisposableSync(join(tmpdir(),'clef-ext-'))
function entry(id:string,log:string[],requires:string[]=[],enabled=false):MainExtension {
  return {
    manifest:{id,name:[id,id],summary:['',''],keywords:'',requires,
      data:{files:[],settings:[],storage:[],services:[],description:['','']}},
    initial:()=>enabled,
    start(){
      log.push('+'+id)
      return {async stop(){log.push('-'+id)}}
    },
  }
}
function context(directory:string) {
  return {
    directory,store:fileSettings(directory),keychain:{get:vi.fn(),set:vi.fn(),delete:vi.fn()},
    publish:vi.fn(),notify:vi.fn(),open:vi.fn(),t:(zh:string)=>zh,
    desktop:undefined!,
  }
}
it('starts requirements first, stops dependents first and waits for asynchronous shutdown',async()=>{
  using dir=temp()
  const log:string[]=[]
  const base=entry('base',log)
  const child=entry('child',log,['base'],true)
  const source={sample:vi.fn()}
  base.start=({dependencies})=>{
    expect(dependencies).toEqual({})
    log.push('+base')
    return {provide:source,async stop(){log.push('-base')}}
  }
  child.start=({dependencies})=>{
    expect(dependencies).toEqual({base:source})
    log.push('+child')
    return {async stop(){log.push('-child')}}
  }
  const host=extensionHost([child,base],context(dir.path))
  await host.initialize()
  expect(log).toEqual(['+base','+child'])
  await host.manage('base','disable')
  expect(log.slice(-2)).toEqual(['-child','-base'])
  const gate=Promise.withResolvers<void>()
  child.start=()=>{log.push('+child');return {stop:()=>gate.promise}}
  await host.manage('child','enable')
  expect(log.slice(-2)).toEqual(['+base','+child'])
  const stopping=host.manage('base','disable')
  await Promise.resolve()
  expect(JSON.parse(readFileSync(join(dir.path,'extensions.json'),'utf8')).enabled).toEqual({base:false,child:false})
  expect(host.states()).toMatchObject({base:{phase:'stopping'},child:{phase:'stopping'}})
  gate.resolve()
  await stopping
  expect(log.at(-1)).toBe('-base')
  expect(JSON.parse(readFileSync(join(dir.path,'extensions.json'),'utf8'))).toEqual({version:4,enabled:{child:false,base:false}})
})
it('isolates start and stop failures and permits retry',async()=>{
  using dir=temp()
  const log:string[]=[]
  const failing=entry('broken',log,[],true)
  let reject=true
  failing.start=()=>{throw Error()}
  const host=extensionHost([failing,entry('ok',log,[],true)],context(dir.path))
  await host.initialize()
  expect(host.states()).toMatchObject({broken:{phase:'failed'},ok:{phase:'running'}})
  failing.start=()=>({async stop(){if(reject)throw Error()}})
  await host.manage('broken','enable')
  expect(host.states().broken.phase).toBe('running')
  await host.manage('broken','disable')
  expect(host.states()).toMatchObject({broken:{phase:'stopFailed'},ok:{phase:'running'}})
  reject=false
  await host.manage('broken','disable')
  expect(host.states().broken.phase).toBe('disabled')
})
it('imports legacy flags only on first launch',async()=>{
  using dir=temp()
  const ctx=context(dir.path)
  const entries=Object.values<MainExtension>(registry).map(entry=>({...entry,start:undefined}))
  const write=(name:string,value:object)=>writeFileSync(join(dir.path,name+'.json'),JSON.stringify(value))
  write('modeldial',{data:{enabled:true}})
  write('live-report',{enabled:true})
  write('settings',{remoteControl:{enabled:true}})
  await extensionHost(entries,ctx).initialize()
  write('modeldial',{data:{enabled:false}})
  write('settings',{})
  await extensionHost(entries,ctx).initialize()
  expect(JSON.parse(readFileSync(join(dir.path,'extensions.json'),'utf8')).enabled)
    .toEqual({modeldial:true,report:true,phone:true,remote:true,usage:true,connector:false})
})
it('clears only declared data after disabling',async()=>{
  using dir=temp()
  const ctx=context(dir.path)
  const ext=entry('example',[],[],true)
  ext.manifest.data={files:['owned.json'],settings:['shortcut'],services:['report'],storage:[],description:['','']}
  ext.accounts=()=>['example']
  for(const name of ['owned.json','keep.json'])writeFileSync(join(dir.path,name),'{}')
  await ctx.store.write({...await ctx.store.read(),shortcut:'A',project:'keep'})
  const host=extensionHost([ext],ctx)
  await host.initialize()
  await host.manage('example','clear')
  expect(existsSync(join(dir.path,'owned.json'))).toBe(true)
  await host.manage('example','disable')
  await host.manage('example','clear')
  expect(existsSync(join(dir.path,'owned.json'))).toBe(false)
  expect(existsSync(join(dir.path,'keep.json'))).toBe(true)
  expect(await ctx.store.read()).toMatchObject({project:'keep'})
  expect(await ctx.store.read()).not.toHaveProperty('shortcut')
  expect(ctx.keychain.delete).toHaveBeenCalledExactlyOnceWith({service:expect.stringMatching(/\.report$/),account:'example'})
})

it('exposes starting synchronously, publishes each result and queues changes behind startup',async()=>{
  using dir=temp()
  const ctx=context(dir.path),log:string[]=[]
  const slow=entry('slow',log,[],true)
  const gate=Promise.withResolvers<void>()
  slow.start=async()=>{await gate.promise;return {async stop(){log.push('-slow')}}}
  const host=extensionHost([entry('first',log,[],true),slow],ctx)
  const init=host.initialize()
  expect(host.states().slow.phase).toBe('starting')
  const queued=host.manage('slow','disable')
  await vi.waitFor(()=>expect(ctx.publish).toHaveBeenCalledOnce())
  expect(host.states()).toMatchObject({first:{phase:'running'},slow:{phase:'starting'}})
  gate.resolve()
  await Promise.all([init,queued])
  expect(log).toEqual(['+first','-slow'])
  expect(ctx.publish).toHaveBeenCalledTimes(4)
})
it('quits without waiting for an unresolved start',async()=>{
  using dir=temp()
  const log:string[]=[]
  const slow=entry('slow',log,[],true)
  const entered=Promise.withResolvers<void>()
  slow.start=()=>{entered.resolve();return new Promise(()=>{})}
  const host=extensionHost([entry('ok',log,[],true),slow],context(dir.path))
  void host.initialize()
  await entered.promise
  await host.stop()
  expect(log).toEqual(['+ok','-ok'])
})
it('rebuilds unreadable extension state from initial settings',async()=>{
  using dir=temp()
  const path=join(dir.path,'extensions.json')
  writeFileSync(path,'{')
  await extensionHost([entry('active',[],[],true)],context(dir.path)).initialize()
  expect(JSON.parse(readFileSync(path,'utf8')).enabled).toEqual({active:true})
})
it('uses initial only for ids missing from existing state',async()=>{
  using dir=temp()
  const path=join(dir.path,'extensions.json')
  writeFileSync(path,JSON.stringify({version:4,enabled:{existing:false}}))
  await extensionHost([entry('existing',[],[],true),entry('new',[],[],true)],context(dir.path)).initialize()
  expect(JSON.parse(readFileSync(path,'utf8'))).toEqual({version:5,enabled:{existing:false,new:true}})
})
it('does not connect on restart when reporting setup was unfinished',async()=>{
  using dir=temp()
  writeFileSync(join(dir.path,'extensions.json'),JSON.stringify({version:2,enabled:{report:true,usage:true}}))
  const report=Object.values<MainExtension>(registry).find(e=>e.manifest.id==='report')!
  const start=vi.fn(()=>({async stop(){}}))
  const host=extensionHost([{...report,start},entry('usage',[])],context(dir.path))
  await host.initialize()
  expect(start).not.toHaveBeenCalled()
  expect(host.states().report.phase).toBe('disabled')
})

it('initializes despite unreadable desktop settings',async()=>{
  using dir=temp()
  writeFileSync(join(dir.path,'settings.json'),'{')
  const host=extensionHost([entry('first',[],[],true)],context(dir.path))
  await host.initialize()
  expect(host.states().first.phase).toBe('running')
})
it('bounds shutdown during an unfinished disable',async()=>{
  using dir=temp()
  const stuck=entry('stuck',[],[],true)
  stuck.start=()=>({stop:()=>new Promise(()=>{})})
  const host=extensionHost([stuck],context(dir.path))
  await host.initialize()
  void host.manage('stuck','disable')
  await Promise.resolve()
  vi.useFakeTimers()
  try{
    const quit=host.stop()
    await vi.advanceTimersByTimeAsync(2000)
    await quit
  }finally{vi.useRealTimers()}
})

it('records offline intent, allows independent changes, times out and reconciles when the engine returns',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'sh-offline-'))
  const base=entry('base',[])
  base.engine=true
  base.manifest.data.files=['devices.json']
  base.count=directory=>existsSync(join(directory,'devices.json'))?2:0
  const host=extensionHost([base,entry('other',[])],context(dir.path))
  await host.initialize()
  const enabling=host.manage('base','enable')
  await vi.waitFor(()=>expect(host.states().base.phase).toBe('starting'))
  const stopping=host.manage('base','disable')
  await enabling
  await host.manage('other','enable')
  expect(host.states().other.phase).toBe('running')
  expect(JSON.parse(readFileSync(join(dir.path,'extensions.json'),'utf8')).enabled.base).toBe(false)
  await stopping
  expect(host.states().base.phase).toBe('stopFailed')
  const {listenUnix}=await import('@clef/wire')
  const socket=await listenUnix(join(dir.path,'com.clef.extensions.v1.sock'),{
    onSession(){},onMessage(data,link){link.send({...data as {version:number},ok:true,enabled:false})},
  })
  try{
    writeFileSync(join(dir.path,'devices.json'),'[]')
    host.connected()
    await vi.waitFor(()=>expect(host.states().base).toMatchObject({phase:'disabled',hasData:true,count:2}))
  }finally{await host.stop();await socket.close()}
},15000)

it('uses the last intent when re-enabled during engine shutdown',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'sh-version-'))
  const base=entry('base',[],[],true)
  base.engine=true
  const host=extensionHost([base],context(dir.path))
  const received=Promise.withResolvers<void>()
  const {listenUnix}=await import('@clef/wire')
  const socket=await listenUnix(join(dir.path,'com.clef.extensions.v1.sock'),{
    onSession(){},onMessage(data,link){
      const {version}=data as {version:number}
      if(version===2)return received.resolve()
      link.send({version,ok:true,enabled:true})
    },
  })
  try{
    await host.initialize()
    const stopping=host.manage('base','disable')
    await received.promise
    await host.manage('base','enable')
    await stopping
    expect(host.states().base.phase).toBe('running')
    expect(JSON.parse(readFileSync(join(dir.path,'extensions.json'),'utf8'))).toEqual({version:3,enabled:{base:true}})
  }finally{await host.stop();await socket.close()}
})
