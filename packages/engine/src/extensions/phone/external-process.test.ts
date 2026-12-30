import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { initialState } from '@clef/orchestrator'
import { providerAdmin } from '../../provider-admin/index.ts'
import { PHONE_BRANCH_VERSION, PHONE_CHECKLIST_VERSION, PHONE_MIN_VERSION, PhoneFrame, type ExternalImage } from '@clef/contracts'
import { dialogueCache, photoSource, subagentHistory } from '@clef/provider-admin'
import { recordedProcess } from '@clef/product/process'
import { externalReader } from './external.ts'
import { turnPage } from './turns.ts'

const session={nativeId:'root',origin:'tui',cwd:'/project',title:'',updatedAt:1,writer:null} as const

it('sends terminal pane input as a command and output without a phone prompt',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'terminal-'))
  const file=join(dir.path,'sample.jsonl')
  const content='<bash-input>pwd</bash-input><bash-stdout>work\n[Captured when the output went quiet; It was typed into the terminal pane (tab 0).]</bash-stdout><bash-stderr></bash-stderr>'
  writeFileSync(file,JSON.stringify({type:'user',origin:{kind:'human'},message:{role:'user',content}})+'\n')
  const {detail}=await dialogueCache()(file,{...session,driver:'claude'})
  const {turns}=await turnPage(detail,0,undefined,undefined,()=>{},true,true)
  PhoneFrame.parse({type:'phone.external',request:'process/new',session:'root',messages:[],state:'readonly',next:null,turns})
  expect(turns[0].user).toBeUndefined()
  expect(recordedProcess(turns[0]).details(0)).toMatchObject([{command:'pwd',output:'work'}])
})

it('uses Claude text order and opaque image references only for opted-in history and agent pages',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'external-process-'))
  const folder=join(dir.path,'projects','test',session.nativeId,'subagents')
  mkdirSync(folder,{recursive:true})
  const file=join(folder,'agent-child.jsonl')
  const data=Buffer.from('isolated image').toString('base64')
  writeFileSync(file,[
    {type:'user',message:{role:'user',content:'check'}},
    {type:'assistant',message:{role:'assistant',content:[
      {type:'text',text:'review'},{type:'tool_use',id:'op',name:'Read',input:{file_path:'page.png'}}]}},
    {type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'op',
      content:[{type:'image',source:{type:'base64',media_type:'image/png',data}}]}]}},
    {type:'assistant',message:{role:'assistant',content:[{type:'text',text:'result'}],stop_reason:'end_turn'}},
  ].map(r=>JSON.stringify(r)).join('\n'))
  const {detail}=await dialogueCache()(file,{...session,driver:'claude'})
  const admin={
    request:async({command}:{command:{driver:string}})=>({result:command.driver==='claude'?detail:{kind:'error',code:'unknown-native-session'}}),
    turnHistory:async()=>detail,
  }
  const frames:PhoneFrame[]=[]
  const images:ExternalImage[]=[]
  const reader=externalReader({admin} as never,()=> 'Claude Code',()=>false,
    frame=>frames.push(PhoneFrame.parse(frame)),()=>true,(_session,_root,items)=>images.push(...items),()=>true)
  const request={type:'phone.history',request:'legacy',session:'root'} as const
  await reader(request)
  expect(frames).toMatchObject([{type:'phone.external',turns:[{process:[{kind:'tool'},{kind:'commentary'}]}]}])
  expect(images).toEqual([])
  frames.length=0
  await reader({...request,request:'process/new'})
  expect(frames).toMatchObject([{type:'phone.result',more:false},
    {type:'phone.external',turns:[{process:[{kind:'commentary',text:'review'},{kind:'tool'}],answer:'result'}]}])
  expect(JSON.stringify(frames)).not.toContain(file)
  expect(JSON.stringify(frames)).not.toContain(data)
  const [first,page]=frames
  if (first.type!=='phone.result' || page.type!=='phone.external') throw Error()
  const refs=JSON.parse(first.data).pictures[0]
  expect(refs[1]).toEqual([images[0].file])
  expect(await photoSource.get(images[0])!.read(0,14)).toEqual(Buffer.from('isolated image'))
  expect(recordedProcess(page.turns![0],refs).snapshot(true)).toMatchObject({
    finalStart:1,collapsible:true,segments:[{counts:[{category:'read',count:1}],images:refs[1]},{text:'result'}],
  })
  const child=await subagentHistory()('claude',[dir.path],session.nativeId,undefined,[{nativeId:'child',turns:true}])
  const agent=await turnPage(child.updates[0].detail!,0,undefined,undefined,items=>images.push(...items))
  expect(agent.extra?.pictures[0]).toEqual(refs)
  expect(await photoSource.get(images[1])!.read(2,5)).toEqual(Buffer.from('olate'))
})

it('keeps Codex commandActions totals and imageView paths across v31 external process pages',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'external-process-'))
  const file=join(dir.path,'turn.jsonl')
  writeFileSync(join(dir.path,'screen.png'),'fixture')
  writeFileSync(join(dir.path,'other.txt'),'fixture')
  const actions=Array.from({length:81},(_,i)=>({type:'CommandExecution',id:String(i),command:'open',
    command_actions:[{type:'read',path:'a'+i}]}))
  writeFileSync(file,[
    {type:'response_item',payload:{type:'message',role:'user',content:'scan'}},
    ...[...actions,{type:'ImageView',id:'outside',path:'../../missing.png'},{type:'ImageView',id:'invalid',path:'other.txt'},
      {type:'ImageView',id:'picture',path:'screen.png'}].map(item=>({type:'event_msg',payload:{type:'item_completed',item}})),
    {type:'response_item',payload:{type:'message',role:'assistant',content:'answer'}},
  ].map(r=>JSON.stringify(r)).join('\n'))
  const {detail}=await dialogueCache()(file,{...session,cwd:dir.path,driver:'codex'})
  const legacy=await turnPage(detail)
  expect(legacy.turns[0].process[0]).toMatchObject({tool:{name:'exec_command',summary:'open'}})
  expect(legacy.extra).toBeUndefined()
  const page=await turnPage(detail,0,undefined,undefined,()=>{})
  expect(page.turns[0].process).toHaveLength(80)
  expect(page.extra?.pictures[0][79]).toEqual(['screen.png'])
  expect(page.extra?.processes[0]).toMatchObject({finalStart:1,
    segments:[{counts:[{category:'read',count:84}],imageCount:1,images:['screen.png']},{text:'answer'}]})
  const older=await turnPage(detail,0,0,2,()=>{})
  expect(older.turns[0].process.map(p=>p.kind==='tool' && p.tool.summary)).toEqual(['a0','a1'])
})

it('keeps checklist-only messages and sends one strict phone checklist per turn',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'external-branch-'))
  mkdirSync(join(dir.path,'.git'))
  writeFileSync(join(dir.path,'.git','HEAD'),'ref: refs/heads/fix/external\n')
  const steps=[{title:'scan',status:'in_progress'},{title:'review',status:'in_progress'}]
  const detail={kind:'detail',session:{...session,cwd:dir.path,driver:'claude'},next:null,
    messages:[{role:'user',text:'begin'},...[1,2].map(()=>({role:'assistant',text:'',plan:{intro:'local only',current:0},meta:{steps}}))]}
  const admin={request:async({command}:{command:{driver:string}})=>({result:command.driver==='claude'?detail:{kind:'error',code:'unknown-native-session'}}),
    turnHistory:async()=>detail}
  for(const protocol of [PHONE_MIN_VERSION,31,32,33]){
    const byTurn=protocol>=30
    const frames:PhoneFrame[]=[]
    await externalReader({admin} as never,()=> 'Claude Code',()=>false,f=>frames.push(PhoneFrame.parse(f)),()=>protocol>=28,undefined,()=>byTurn,
      ()=>protocol>=PHONE_CHECKLIST_VERSION,()=>protocol>=PHONE_BRANCH_VERSION)(
      {type:'phone.history',session:'root',request:'process/check'})
    if (protocol>=33) expect(frames.at(-1)).toMatchObject({branch:'fix/external'})
    else expect(frames.at(-1)).not.toHaveProperty('branch')
    if (protocol>=32) expect(frames.at(-1)).toMatchObject({turns:[{process:[{intro:'local only',current:0}]}]})
    else expect(JSON.stringify(frames)).not.toMatch(/"intro"|"current"/)
    expect(frames.at(-1)).toMatchObject(byTurn ? {turns:[{operations:0,process:[{kind:'steps',steps}]}]} :
      {messages:[{text:'begin'},{text:'',meta:{steps}}]})
  }
})

it('targets the current Claude record when a phone continues an old ID', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-continue-'))
  const directory = join(home.path, 'data')
  mkdirSync(directory)
  vi.stubEnv('HOME', home.path)
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const old = randomUUID(), current = randomUUID()
  const project = join(home.path,'.claude/projects/p')
  const desktop = join(home.path,'Library/Application Support/Claude/claude-code-sessions')
  mkdirSync(project,{recursive:true})
  mkdirSync(desktop,{recursive:true})
  writeFileSync(join(desktop,'local_test.json'),JSON.stringify({sessionId:'local_test',cliSessionId:current,priorCliSessionIds:[old]}))
  for (const id of [old,current]) writeFileSync(join(project,id+'.jsonl'),JSON.stringify({
    type:'user',cwd:join(home.path,id),message:{role:'user',content:id}
  }))
  const sent = vi.fn(), send = vi.fn()
  const admin = providerAdmin(directory,initialState,work=>work(),async (command,target)=>{
    sent(command.body,target)
    return {type:'receipt',operationId:command.operationId,recordedAt:1,digest:'test',result:{status:'accepted'}}
  })
  const phone = externalReader({admin} as Parameters<typeof externalReader>[0],()=> 'Claude Code',()=>true,send)
  const request = {type:'phone.history',session:old,request:'r'} as const
  await phone(request)
  const {ticket} = send.mock.lastCall![0]
  await phone({...request,submit:{ticket,prompt:'continue'}})
  expect(sent).toHaveBeenCalledWith(expect.objectContaining({projectId:join(home.path,current)}),expect.objectContaining({nativeId:current}))
  mkdirSync(join(home.path,'.claude/sessions'))
  writeFileSync(join(home.path,'.claude/sessions',process.pid+'.json'),JSON.stringify({sessionId:current}))
  await phone(request)
  expect(send.mock.lastCall![0].state).toBe('busy')
  await admin.close()
})

it('delivers the file list and closing question only to supported phones, outside the bounded process page',async()=>{
  const detail:Parameters<typeof turnPage>[0]={kind:'detail',next:null,session:{...session,driver:'claude'},
    messages:[{role:'user',text:'go'},
      {role:'assistant',text:'',deliveries:[{slot:0,caption:'总览',files:['design/图.png']}],
        meta:{tools:[{name:'SendUserFile',summary:'file',status:'done'}]}},
      ...Array.from({length:81},()=>({role:'assistant' as const,text:'progress',commentary:true})),
      {role:'assistant',text:'',followUp:{title:'确认吗？',options:['是','否'],blocked:true}},
      {role:'assistant',text:'final'}]}
  const legacy=await turnPage(detail)
  expect(legacy.turns[0]).not.toHaveProperty('deliveries')
  expect(legacy.turns[0]).not.toHaveProperty('followUp')
  const {turns}=await turnPage(detail,0,undefined,undefined,()=>{},true,true)
  expect(turns[0].omittedProcess).toBeGreaterThan(0)
  PhoneFrame.parse({type:'phone.external',request:'process/new',session:'root',messages:[],state:'readonly',next:null,turns})
  expect(turns[0]).toMatchObject({answer:'final',deliveries:[{caption:'总览',files:['design/图.png']}],
    followUp:{title:'确认吗？',options:['是','否'],blocked:true}})
  const paths=Array.from({length:200},(_,i)=>i+'-'+'x'.repeat(1000)+'.png')
  const first={...detail.messages[1],deliveries:[{slot:0,files:paths}]}
  const page=await turnPage({...detail,messages:[detail.messages[0],first]},0,undefined,undefined,()=>{},true,true)
  const sent=page.turns[0].deliveries![0].files
  expect(sent.length).toBeGreaterThan(0)
  expect(sent.length).toBeLessThan(paths.length)
  expect(sent).toEqual(paths.slice(0,sent.length))
})

it('sends complete external prose and omitted exchanges via the process chunks without expanding tool output',async()=>{
  const text='段落'.repeat(140000)
  const detail:Parameters<typeof turnPage>[0]={kind:'detail',session:{...session,driver:'codex'},next:null,messages:[
    {role:'user',text},{role:'assistant',text:'',questions:[{title:'选择',options:['第一项'],answer:'第一项'}]},
    {role:'user',text:'补充',steer:true},{role:'assistant',text:'说明'.repeat(5000),commentary:true},
    {role:'assistant',text:'',meta:{tools:Array.from({length:84},()=>({name:'Read',status:'done',summary:'a'}))},outputs:{83:text}},
    {role:'assistant',text}]}
  const {turns,extra}=await turnPage(detail,0,undefined,undefined,()=>{},true,true,true)
  expect(extra?.bodies?.[0]).toMatchObject({user:text,answer:text,exchanges:{0:{kind:'question'},1:{kind:'steer',text:'补充'}}})
  expect(extra?.processes[0].segments.some(s=>s.text==='说明'.repeat(5000))).toBe(true)
  expect(turns[0].process.some(i=>i.kind==='tool' && i.outputLength && i.output!==text)).toBe(true)
  expect((await turnPage(detail)).extra).toBeUndefined()
})
