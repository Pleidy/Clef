import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, vi, afterEach } from 'vitest'
import { initialState } from '@clef/orchestrator'
import { PhoneFrame, ShellMessage, type PhoneExternal } from '@clef/contracts'
import { openLedger } from '../ledger.ts'
import { mobilePeer } from '../extensions/phone/peer.ts'
import type { Json } from '@clef/wire'
import { externalFeed } from './external-feed.ts'
import { providerAdmin } from './index.ts'
import { externalReader } from '../extensions/phone/external.ts'

afterEach(()=>vi.unstubAllEnvs())

it('discovers only by opt-in, observes native appends and reads long output in bounded pages',async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(), 'clef-feed-'))
  vi.stubEnv('HOME',home.path)
  vi.stubEnv('CODEX_HOME',undefined)
  vi.stubEnv('CLAUDE_CONFIG_DIR',undefined)
  const dir=join(home.path,'data'),root=join(home.path,'.claude/projects/test')
  mkdirSync(dir)
  mkdirSync(root,{recursive:true})
  const session=randomUUID(),file=join(root,session+'.jsonl')
  const line=(type:string,content:unknown)=>JSON.stringify({type,sessionId:session,cwd:home.path,entrypoint:'cli',
    message:{role:type,content,...(content==='done'?{stop_reason:'end_turn'}:{})}})+'\n'
  const output='original start '+'正文'.repeat(11500)+' original end'
  writeFileSync(file,line('user','first')+line('assistant',[{type:'tool_use',name:'Bash',id:'one',input:{command:'ls'}}])+
    line('user',[{type:'tool_result',tool_use_id:'one',content:output}])+line('assistant','done'))
  const state=initialState()
  const admin=providerAdmin(dir,()=>state,job=>job(),async()=>{throw Error('unexpected dispatch')})
  const frames:ShellMessage[]=[]
  const stop=admin.feed.subscribe(f=>frames.push(ShellMessage.parse(f)))
  try{
    expect(admin.feed.snapshot().rows).toEqual([])
    admin.saveSettings({externalDiscovery:true})
    admin.feed.refresh()
    await vi.waitFor(()=>expect(admin.feed.snapshot().rows).toContainEqual(expect.objectContaining({session,title:'first'})),{timeout:3000})
    const send=vi.fn()
    const reader=externalReader({admin} as never,()=> 'Claude Code',()=>true,send,()=>true,undefined,()=>true,()=>true,()=>false,()=>false)
    const request={type:'phone.history',request:'process/current',session,turnOffset:0,recent:true} as const
    const last=()=>PhoneFrame.parse(send.mock.lastCall![0]) as PhoneExternal
    await reader(request)
    const {revision}=last()
    expect(last()).toMatchObject({state:'readonly',turns:[{answer:'done'}]})
    expect(last().ticket).toBeUndefined()
    await reader({...request,revision,fullTurn:0})
    const first=last()
    expect(first.next).toBe(16000)
    await reader({...request,revision,fullTurn:0,before:first.next!})
    expect(first.messages[0].text+last().messages[0].text).toContain(output)
    appendFileSync(file,line('user','second')+line('assistant','done'))
    await vi.waitFor(()=>expect(frames.some(f=>f.type==='desktop.external' && f.changed.includes(session))).toBe(true),{timeout:3000})
    await reader({...request,revision})
    expect(last().turns).toHaveLength(2)
    expect(last().revision).not.toBe(revision)
    await reader({...request,revision,fullTurn:0})
    expect(last().state).toBe('error')
    appendFileSync(file,JSON.stringify({type:'custom-title',customTitle:'Claude 新标题'})+'\n')
    await vi.waitFor(()=>expect(admin.feed.snapshot().rows[0].title).toBe('Claude 新标题'))
    expect(admin.feed.isDiscovered(session)).toBe(true)
    admin.saveSettings({externalDiscovery:false})
    admin.feed.refresh()
    expect(admin.feed.isDiscovered(session)).toBe(false)
    await vi.waitFor(()=>expect(admin.feed.snapshot().rows).toEqual([]))
  }finally{stop();await admin.close()}
})

it('delivers external updates only to v35 phones with access, and revokes access immediately',async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(), 'clef-feed-peer-'))
  vi.stubEnv('HOME',home.path)
  vi.stubEnv('CLAUDE_CONFIG_DIR',undefined)
  vi.stubEnv('CODEX_HOME',undefined)
  const root=join(home.path,'.claude/projects/test')
  mkdirSync(root,{recursive:true})
  const session=randomUUID(),file=join(root,session+'.jsonl')
  const old=Date.now()-86400000, current=Date.now()
  const line=(text:string,at:number)=>JSON.stringify({type:'user',sessionId:session,cwd:home.path,entrypoint:'cli',
    timestamp:new Date(at).toISOString(),message:{role:'user',content:text}})+'\n'
  writeFileSync(file,line('original',old))
  const ledger=await openLedger(home.path)
  const desktopTimes:number[]=[]
  const stop=ledger.admin.feed.subscribe(frame=>{
    const row=frame.rows.find(r=>r.session===session)
    if(row)desktopTimes.push(row.updatedAt)
  })
  const closed=Promise.withResolvers<void>()
  async function connect(max:number){
    const sent:Json[]=[]
    const device={deviceId:'phone-'+max,generation:1,host:'host',status:'active',name:'Phone',access:'control'} as const
    const peer=mobilePeer(home.path,ledger,{closed:closed.promise,close:closed.resolve,send:value=>sent.push(value)},device,
      ()=>({...device,role:'phone',deploymentId:'host',roomId:'host',ticket:'t',deviceKey:'k',expiresAt:1}),closed.resolve)
    await peer({type:'hello',client:'mobile',versions:{min:21,max}})
    return {sent,peer}
  }
  try{
    const legacy=await connect(34)
    const {sent,peer}=await connect(35)
    const summary=(updatedAt:number)=>expect.objectContaining({type:'phone.summary',
      sessions:expect.arrayContaining([expect.objectContaining({session,discovered:true,updatedAt})])})
    const visible=summary(old)
    expect(sent).not.toContainEqual(visible)
    ledger.admin.saveSettings({externalDiscovery:true})
    ledger.admin.feed.refresh()
    await vi.waitFor(()=>expect(sent).toContainEqual(visible),{timeout:3000})
    const read={type:'phone.history',session,request:'process/allowed',turnOffset:0,recent:true}
    await peer(read)
    await vi.waitFor(()=>expect(sent).toContainEqual(expect.objectContaining({type:'phone.external',state:'readonly',session})))
    const changed={type:'phone.externalChanged',session}
    appendFileSync(file,JSON.stringify({type:'cost-state',timestamp:new Date().toISOString()})+'\n')
    await vi.waitFor(()=>expect(sent).toContainEqual(changed),{timeout:3000})
    expect(ledger.admin.feed.snapshot().rows.find(r=>r.session===session)?.updatedAt).toBe(old)
    appendFileSync(file,line('second',current))
    await vi.waitFor(()=>expect(sent).toContainEqual(summary(current)),{timeout:3000})
    expect(new Set(desktopTimes)).toEqual(new Set([old,current]))
    expect(legacy.sent).not.toContainEqual(visible)
    expect(legacy.sent).not.toContainEqual(changed)
    ledger.admin.saveSettings({externalDiscovery:false})
    ledger.admin.feed.refresh()
    await peer({...read,request:'process/revoked'})
    await vi.waitFor(()=>expect(sent).toContainEqual(expect.objectContaining({type:'phone.external',request:'process/revoked',state:'error'})))
  }finally{stop();closed.resolve();await ledger.close()}
})

it('discovers the stable Antigravity entry only on opt-in and reads both sides of its fork on a phone',{timeout:9000},async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),'clef-agy-feed-'))
  vi.stubEnv('HOME',home.path)
  vi.stubEnv('CODEX_HOME',undefined)
  vi.stubEnv('CLAUDE_CONFIG_DIR',undefined)
  const data=join(home.path,'data')
  mkdirSync(data)
  const root=join(home.path,'.gemini','antigravity-cli')
  const old=randomUUID(),fork=randomUUID()
  for (const id of [old,fork]) {
    const dir=join(root,'brain',id,'.system_generated','logs')
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'transcript.jsonl'),[
      JSON.stringify({type:'PLANNER_RESPONSE',source:'MODEL',model:id===fork?'gemini-4-neon-high':undefined}),
      JSON.stringify({type:'USER_INPUT',source:'USER_EXPLICIT',content:id===old?'原问题':'新问题'}),
    ].join('\n')+'\n')
  }
  const {DatabaseSync}=await import('node:sqlite')
  using db=new DatabaseSync(join(root,'conversation_summaries.db'))
  db.exec('PRAGMA journal_mode=WAL;CREATE TABLE conversation_summaries(conversation_id,title,preview,workspace_uris,parent_conversation_id,raw_summary)')
  db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)').run(fork,'','更新后的标题','["file:///work"]','',
    Buffer.concat([Buffer.from([194,1,36]),Buffer.from(old)]))
  const state=initialState()
  const admin=providerAdmin(data,()=>state,job=>job(),async()=>{throw Error('unexpected dispatch')})
  const stop=admin.feed.subscribe(()=>{})
  try {
    expect(admin.feed.isDiscovered(old)).toBe(false)
    admin.saveSettings({externalDiscovery:true})
    admin.feed.refresh()
    await vi.waitFor(()=>expect(admin.feed.snapshot().rows).toMatchObject([
      {session:old,driver:'agy',title:'更新后的标题',running:true}
    ]),{timeout:3000})
    const send=vi.fn()
    expect(admin.feed.model(old)).toBe('gemini-4-neon-high')
    const reader=externalReader({admin} as never,id=>admin.feed.isDiscovered(id)?'Antigravity':undefined,()=>false,
      send,()=>true,()=>{},()=>true)
    const request={type:'phone.history',session:old,turnOffset:0,request:'process/text/test'} as const
    await reader(request)
    expect(JSON.parse(send.mock.calls[0][0].data)).toMatchObject({fork:true})
    expect(PhoneFrame.parse(send.mock.lastCall![0])).toMatchObject({session:old,state:'readonly',turns:[{user:'新问题'}]})
    await reader({...request,request:'process/text/original/test'})
    expect(PhoneFrame.parse(send.mock.lastCall![0])).toMatchObject({session:old,state:'readonly',turns:[{user:'原问题'}]})
    db.exec("UPDATE conversation_summaries SET title='Antigravity 新标题'")
    await vi.waitFor(()=>expect(admin.feed.snapshot().rows[0].title).toBe('Antigravity 新标题'),{timeout:6500})
    admin.saveSettings({externalDiscovery:false})
    admin.feed.refresh()
    expect(admin.feed.snapshot().rows.some(r=>r.title)).toBe(false)
  } finally { stop();await admin.close() }
})

it('updates a discovered Codex name from the index and excludes pure wait calls',async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),'clef-codex-feed-'))
  vi.stubEnv('HOME',home.path)
  vi.stubEnv('CODEX_HOME',undefined)
  vi.stubEnv('CLAUDE_CONFIG_DIR',undefined)
  const root=join(home.path,'.codex'),dir=join(home.path,'data')
  mkdirSync(dir)
  mkdirSync(join(root,'sessions'),{recursive:true})
  const session=randomUUID(),file=join(root,'sessions',session+'.jsonl'),index=join(root,'session_index.jsonl')
  const name=(thread_name:string)=>JSON.stringify({id:session,thread_name})+'\n'
  const line=(type:string,payload:object)=>JSON.stringify({type,timestamp:new Date().toISOString(),payload})+'\n'
  writeFileSync(index,name('初始名称'))
  writeFileSync(file,line('session_meta',{id:session,cwd:home.path,source:'cli',title:'old'})+
    line('event_msg',{type:'task_started'})+line('response_item',{type:'function_call',call_id:'a',name:'clef__agent_wait',arguments:'{}'}))
  const state=initialState()
  const admin=providerAdmin(dir,()=>state,job=>job(),async()=>{throw Error('unexpected dispatch')})
  admin.saveSettings({externalDiscovery:true})
  const stop=admin.feed.subscribe(()=>{})
  const row=()=>admin.feed.snapshot().rows[0]
  try{
    await vi.waitFor(()=>expect(row()).toMatchObject({session,title:'初始名称',running:false}),{timeout:3000})
    appendFileSync(index,name('旧标题')+name('新标题'))
    await vi.waitFor(()=>expect(row().title).toBe('新标题'))
    appendFileSync(file,line('response_item',{type:'function_call_output',call_id:'a',output:'ok'})+
      line('response_item',{type:'function_call',call_id:'b',name:'exec_command',arguments:'{"cmd":"pwd"}'}))
    await vi.waitFor(()=>expect(row().running).toBe(true))
    appendFileSync(file,line('response_item',{type:'function_call_output',call_id:'b',output:'ok'})+
      line('response_item',{type:'function_call',call_id:'c',name:'exec_command',arguments:'{"cmd":"clef wait"}'}))
    await vi.waitFor(()=>expect(row().running).toBe(false))
  }finally{stop();await admin.close()}
})

it('polls every 10s idle, wakes for refresh, scans at 15s during discovery and stops on unsubscribe',async()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),'clef-poll-'))
  const state=initialState()
  const read=vi.fn(()=>state)
  const recent=vi.fn(async()=>[])
  const feed=externalFeed(read,()=>({recent}) as never,()=>true,root.path,root.path)
  vi.useFakeTimers()
  const stop=feed.subscribe(()=>{})
  try{
    await vi.advanceTimersByTimeAsync(500)
    expect(recent).toHaveBeenCalledTimes(3)
    read.mockClear()
    await vi.advanceTimersByTimeAsync(59999)
    expect(read).toHaveBeenCalledTimes(5)
    expect(recent).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(recent).toHaveBeenCalledTimes(6)
    feed.refresh()
    await vi.advanceTimersByTimeAsync(500)
    read.mockClear()
    await vi.advanceTimersByTimeAsync(2499)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(11999)
    expect(recent).toHaveBeenCalledTimes(9)
    await vi.advanceTimersByTimeAsync(1)
    expect(recent).toHaveBeenCalledTimes(12)
    await vi.advanceTimersByTimeAsync(105000)
    read.mockClear()
    await vi.advanceTimersByTimeAsync(9999)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledOnce()
  }finally{
    stop()
    const timers=vi.getTimerCount()
    vi.useRealTimers()
    expect(timers).toBe(0)
  }
})

it('serves installed Codex phones by byte position, including process, full text, trimmed cache and the desktop change list',async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),'clef-pages-'))
  vi.stubEnv('HOME',home.path)
  vi.stubEnv('CODEX_HOME',undefined)
  vi.stubEnv('CLAUDE_CONFIG_DIR',undefined)
  const dir=join(home.path,'data'),root=join(home.path,'.codex/sessions')
  mkdirSync(dir)
  mkdirSync(root,{recursive:true})
  const session=randomUUID(),file=join(root,session+'.jsonl')
  const line=(type:string,payload:object)=>JSON.stringify({timestamp:new Date().toISOString(),ordinal:ordinal++,type,payload})+'\n'
  let ordinal=0
  const response=(p:object)=>line('response_item',p)
  const output='begin'+'x'.repeat(5000)
  const patch='-a\n+'+'y'.repeat(10000)+'\n'
  const turn=(i:number)=>line('event_msg',{type:'task_started',turn_id:String(i)})+response({role:'user',content:String(i)})+
    (i===10 ? response({type:'function_call',name:'exec_command',arguments:{cmd:'pwd'},call_id:'t'})+
      response({type:'function_call_output',call_id:'t',output}) : '')+
    (i===14 ? response({type:'custom_tool_call',name:'apply_patch',call_id:'f',input:'*** Update File: a.ts\n'+patch+'*** End Patch'})+
      response({type:'custom_tool_call_output',call_id:'f',output:'ok'}) : '')+
    response({role:'assistant',content:String(i)})+line('event_msg',{type:'task_complete'})
  writeFileSync(file,line('session_meta',{id:session,cwd:home.path,source:'cli'})+Array.from({length:15},(_,i)=>turn(i)).join(''))
  const state=initialState()
  const admin=providerAdmin(dir,()=>state,job=>job(),async()=>{throw Error('unexpected dispatch')})
  try{
    const send=vi.fn()
    const reader=externalReader({admin} as never,()=> 'Codex',()=>true,send,()=>true,undefined,()=>true,()=>true,()=>false,()=>true,()=>true)
    const request={type:'phone.history',request:'process/text/page',session,recent:true} as const
    const last=()=>PhoneFrame.parse(send.mock.lastCall![0]) as PhoneExternal
    await reader({...request,turnOffset:0})
    const first=last()
    expect(first.turns).toHaveLength(10)
    expect(first.turns!.at(-1)!.files[0].patch).toBeUndefined()
    expect((await admin.codexChanges(session,first.turns!.at(-1)!.number)).files?.[0].patch).toBe(patch)
    const number=first.turns![5].number
    expect(number).toBeGreaterThan(10)
    await reader({...request,turnOffset:first.next!})
    expect(last().revision).toBe(first.revision)
    expect(last().next).toBeNull()
    expect(last().turns?.map(t=>t.user)).toEqual(['0','1','2','3','4'])
    await reader({...request,turnOffset:first.next!+2})
    expect(last().turns?.at(-1)?.user).toBe('6')
    await reader({...request,processTurn:number,before:1,revision:first.revision})
    expect(last().turns).toMatchObject([{number,process:[{kind:'tool'}]}])
    await reader({...request,fullTurn:number,revision:first.revision})
    expect(last().messages[0].text).toContain(output)
    const detail=async(tail:boolean)=>(await admin.request({type:'provider.admin',requestId:randomUUID(),command:{
      kind:'detail',driver:'codex',nativeId:session,...(tail ? {fromEnd:true,dialogue:true,limit:4} : {fromEnd:true,limit:0})}})).result
    const page=await detail(true)
    expect(page).toMatchObject({files:[{path:'a.ts',additions:1,deletions:1}]})
    expect(JSON.stringify(page)).not.toContain('yyyyyyyy')
    expect(await detail(false)).toMatchObject({files:[{patch}]})
    appendFileSync(file,turn(15))
    await reader({...request,turnOffset:0,revision:first.revision})
    expect(last().turns?.find(t=>t.user==='10')?.number).toBe(number)
    expect(last().revision).not.toBe(first.revision)
  }finally{await admin.close()}
})
