import { lines as rolloutLines } from '../src/codex.ts'
import { randomUUID } from 'node:crypto'
import { openSync, closeSync, appendFileSync, mkdirSync, mkdtempDisposableSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { codexOwner, nativeHistory, photoSource, subagentHistory, withContent } from '../src/index.ts'
import { missingHistory, missingStart, recordedTurns } from '../src/turns.ts'

const owner=()=>({writer:null})
const row=(type:string,payload:object)=>({type,payload})
const meta=(id:string,fields={})=>row('session_meta',{id,cwd:'/tmp',source:'cli',...fields})
const response=(payload:object)=>row('response_item',payload)
const user=(content:unknown)=>response({role:'user',content})
const answer=(content:string)=>response({role:'assistant',content})
const event=(type:string,fields={})=>row('event_msg',{type,...fields})
const lines=(...rows:object[])=>rows.map(r=>JSON.stringify(r)+'\n').join('')
const base=(thread_id:string,data:string,ordinal=0)=>({thread_id,end_byte_offset:Buffer.byteLength(data),
  end_ordinal_exclusive:ordinal+data.split('\n').length-1})

it('tracks Codex work even when the index lags and ignores later title, context and usage writes',async()=>{
  using a=archive()
  const id=randomUUID()
  a.index(id)
  const at=(row:object,n:number)=>({...row,timestamp:new Date(n).toISOString()})
  writeFileSync(a.file(id),lines(meta(id),at(user('hi'),2000),at(answer('ok'),3000),at(event('task_complete'),4000)))
  expect(await a.history.locate(id)).toBe(4000)
  a.db.exec("UPDATE threads SET title='renamed', updated_at=90")
  appendFileSync(a.file(id),lines(at(event('token_count'),5000),at(response({role:'developer',content:'context'}),6000),
    at(user('<environment_context>cwd</environment_context>'),6500)))
  expect((await a.history.list()).sessions[0]).toMatchObject({updatedAt:4000,title:'renamed'})
  expect((await a.history.detail(id,0,0)).session.updatedAt).toBe(4000)
  appendFileSync(a.file(id),lines(at(response({type:'function_call',name:'exec_command'}),7000)))
  expect(await a.history.recent(1)).toMatchObject([{updatedAt:7000}])
  appendFileSync(a.file(id),lines(at(event('item_completed',{item:{type:'CommandExecution'}}),8000)))
  expect(await a.history.locate(id)).toBe(8000)
})

function archive() {
  const dir=mkdtempDisposableSync(join(tmpdir(), 'clef-codex-'))
  const root=dir.path
  mkdirSync(join(root,'sessions'))
  const file=(id:string)=>join(root,'sessions','rollout-'+id+'.jsonl')
  const db=new DatabaseSync(join(root,'state_5.sqlite'))
  db.exec('CREATE TABLE threads(id,cwd,rollout_path,title,updated_at,source,archived)')
  function index(id:string,path=file(id)) {
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)').run(id,root,path,id,1,'cli',0)
  }
  return {root,db,file,index,history:nativeHistory(root,'codex',owner),
    [Symbol.dispose](){db.close();dir.remove()}}
}

it('opens an indexed compressed recording from an extra root, reads image bytes and omits cleaned entries',async()=>{
  using a=archive()
  const id=randomUUID()
  const image=Buffer.from('image bytes')
  a.index(id,join('/original/sessions','rollout-'+id+'.jsonl'))
  a.index('gone')
  const data=lines(meta(id),user([{text:'图片'},{type:'input_image',image_url:'data:image/png;base64,'+image.toString('base64')}]),answer('done'))
  writeFileSync(a.file(id)+'.zst',zstdCompressSync(data))
  const history=nativeHistory(join(a.root,'empty'),'codex',owner,[a.root])
  expect((await history.list()).sessions).toMatchObject([{nativeId:id,loadSession:false}])
  await expect(history.available(id)).rejects.toThrow('archive-read-only')
  const page=await history.detail(id,0,12,'content')
  const picture=photoSource.get(page.messages[0].meta!.images![0])!
  expect(await picture.read(1,5)).toEqual(image.subarray(1,6))
  expect(await picture.read(6,5)).toEqual(image.subarray(6))
  expect(page.messages[1].text).toBe('done')
})

it('joins three segments at decoded byte and ordinal cutoffs and keeps forks independent across a shared prefix',async()=>{
  using a=archive()
  const first=randomUUID(),middle=randomUUID(),fork=randomUUID(),second=randomUUID()
  const prefix=lines(meta('main'),user('首轮'),answer('答复'),user('edit'),
    response({type:'custom_tool_call',call_id:'p',name:'apply_patch',input:'*** Update File: a.ts\n-old\n+new\n*** End Patch'}),
    response({type:'function_call',call_id:'q',name:'request_user_input_async',arguments:{questions:[{title:'pick'}]}}),
    response({type:'function_call',call_id:'job',name:'exec_command',arguments:{cmd:'pwd'}}))
  writeFileSync(a.file(first)+'.zst',zstdCompressSync(prefix+lines(user('obsolete'))))
  const start=base(first,prefix)
  const next=lines(meta('main',{history_base:start}),response({type:'custom_tool_call_output',call_id:'p',output:'ok'}),
    user('<send_user_message_question_reply>[{"question":"pick","answer":"A"}]</send_user_message_question_reply>'),
    event('token_count',{info:{total_token_usage:{total_tokens:123}}}))
  writeFileSync(a.file(middle),next+lines(user('discarded')))
  const history_base=base(middle,next,start.end_ordinal_exclusive)
  for (const id of [fork,second]) {
    a.index(id)
    writeFileSync(a.file(id),lines(meta(id,{forked_from_id:'main',history_base}),
      user('<task-notification><tool-use-id>job</tool-use-id><summary>'+id+'</summary></task-notification>'),answer(id)))
  }
  const page=await a.history.detail(fork)
  expect(page.clearedAt).toBeUndefined()
  expect(page.tokens).toBe(123)
  expect(page.files).toMatchObject([{path:'a.ts',additions:1,deletions:1}])
  const turns=recordedTurns(page.messages.map(withContent))
  expect(turns).toMatchObject([{user:'首轮',answer:'答复',number:0},{user:'edit',answer:fork,number:2,operations:2,
    process:[{kind:'tool',tool:{status:'done'}},{kind:'question',question:{answer:'A'}},{kind:'tool',output:fork}]}])
  const other=await a.history.detail(second)
  expect(other.messages.at(-2)?.outputs?.[0]).toBe(second)
  expect(page.messages.at(-2)?.outputs?.[0]).toBe(fork)
  expect((await a.history.detail(fork,2,1)).messages[0].text).toBe('edit')
  expect((await a.history.available(fork)).loadSession).not.toBe(false)
  appendFileSync(a.file(fork),lines(user('continue')))
  const growth=await a.history.detail(fork,0,10,false,page.revision)
  expect(growth).toMatchObject({replaceFrom:page.messages.length,messages:[{text:'continue'}]})
  expect(growth.revision).not.toBe(page.revision)
})

it('rolls back into the previous segment and respects the indexed replacement with no base',async()=>{
  using a=archive()
  const first=randomUUID(),latest=randomUUID()
  const prefix=lines(meta('thread'),user('keep'),answer('ok'),user('undo'),answer('old'))
  writeFileSync(a.file(first),prefix)
  writeFileSync(a.file(latest),lines(meta('thread',{history_base:base(first,prefix)}),
    event('thread_rolled_back',{num_turns:1}),user('redo')))
  a.index('thread',a.file(latest))
  expect((await a.history.detail('thread')).messages.map(m=>m.text)).toEqual(['keep','ok','redo'])
  const reset=randomUUID()
  writeFileSync(a.file(reset),lines(meta('thread'),user('new first turn')))
  a.db.prepare('UPDATE threads SET rollout_path=?').run(a.file(reset))
  expect((await a.history.detail('thread')).messages.map(m=>m.text)).toEqual(['new first turn'])
})

it.each(['missing','damaged'])('reports a %s base before the readable turns',async kind=>{
  using a=archive()
  const first=randomUUID(),id=randomUUID()
  if(kind==='damaged')writeFileSync(a.file(first)+'.zst','broken')
  writeFileSync(a.file(id),lines(meta(id,{history_base:base(first,lines(meta(id),user('old')))}),user('kept'),answer('yes')))
  a.index(id)
  const page=await a.history.detail(id)
  expect(page.messages[0].text).toBe(missingHistory)
  expect(page.session.loadSession).toBe(false)
  expect((await a.history.list()).sessions[0].loadSession).not.toBe(false)
  await expect(a.history.available(id)).rejects.toThrow('codex-history-missing')
  const turns=recordedTurns(page.messages)
  expect(turns).toMatchObject([{user:'kept',answer:'yes'}])
  expect(missingStart(turns[0])).toBe(true)
})

it('excludes inherited history from compressed subagents, respecting absolute start ordinals',async()=>{
  using a=archive()
  a.db.exec("CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id,status); INSERT INTO thread_spawn_edges VALUES ('root','child','completed'),('root','other','active')")
  const first=randomUUID(),id=randomUUID()
  const prefix=lines(meta('root'),user('parent'),answer('inherited'))
  writeFileSync(a.file(first),prefix)
  const history_base=base(first,prefix)
  writeFileSync(a.file(id)+'.zst',zstdCompressSync(lines(meta('child',{history_base,subagent_history_start_ordinal:5}),
    user('copied'),user('own'),answer('done'))))
  a.index('child',a.file(id))
  a.index('other')
  writeFileSync(a.file('other')+'.zst','unreadable')
  const query=subagentHistory()
  const result=await query('codex',[a.root],'root',undefined,[{nativeId:'child'}])
  expect(result.updates[0].detail.messages.map(m=>m.text)).toEqual(['own','done'])
  writeFileSync(a.file('other'),lines(meta('other',{history_base}),user('only')))
  const update=await query('codex',[a.root],'root',undefined,[{nativeId:'other'}])
  expect(update.updates[0].detail.messages.map(m=>m.text)).toEqual(['only'])
})

it('scans without SQLite and retains the same parsed messages across compression and resumption',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-scan-'))
  const id=randomUUID(),file=join(dir.path,'sessions','rollout-'+id+'.jsonl')
  mkdirSync(join(dir.path,'sessions'))
  const data=lines(meta(id),user('hello'),answer('one'))
  writeFileSync(file,data)
  const history=nativeHistory(dir.path,'codex',owner)
  const page=await history.detail(id)
  writeFileSync(file+'.zst',zstdCompressSync(data))
  unlinkSync(file)
  expect((await history.list()).sessions[0].loadSession).not.toBe(false)
  const resumed=await history.available(id)
  expect(resumed.loadSession).not.toBe(false)
  expect(resumed.cwd).toBe('/tmp')
  const packed=await history.detail(id)
  expect(packed.messages[0]).toBe(page.messages[0])
  expect(packed.revision).toBe(page.revision)
  writeFileSync(file,data+lines(user('next')))
  unlinkSync(file+'.zst')
  expect(await history.detail(id,0,10,false,page.revision)).toMatchObject({replaceFrom:2,messages:[{text:'next'}]})
  expect((await history.detail(id)).messages[0]).toBe(page.messages[0])
})

it('resumes a compressed chain through archived_sessions and checks its oldest file again before takeover',async()=>{
  using a=archive()
  const first=randomUUID(),second=randomUUID(),id=randomUUID()
  const data=lines(meta(first),user('original'))
  const middle=lines(meta(second,{history_base:base(first,data)}),answer('previous'))
  const last=lines(meta(id,{history_base:base(second,middle,2)}),user('continue'))
  const archiveDir=join(a.root,'archived_sessions')
  mkdirSync(archiveDir)
  const archived=join(archiveDir,first+'.jsonl.zst')
  writeFileSync(archived,zstdCompressSync(data))
  writeFileSync(a.file(second),middle)
  writeFileSync(a.file(id)+'.zst',zstdCompressSync(last))
  a.index(id)
  expect((await a.history.detail(id)).messages.map(m=>m.text)).toEqual(['original','previous','continue'])
  expect((await a.history.available(id)).loadSession).not.toBe(false)
  const extra=nativeHistory(join(a.root,'empty'),'codex',owner,[a.root])
  await expect(extra.available(id)).rejects.toThrow('archive-read-only')
  unlinkSync(a.file(id)+'.zst')
  writeFileSync(a.file(id),last)
  await expect(extra.available(id)).rejects.toThrow('archive-read-only')
  unlinkSync(archived)
  expect((await a.history.detail(id,0,0)).session.loadSession).toBe(false)
  await expect(a.history.available(id)).rejects.toThrow('codex-history-missing')
})

it('uses the compressed agent recording instead of an open spawn edge and refreshes cached totals',async()=>{
  using a=archive()
  a.db.exec("CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id,status); INSERT INTO thread_spawn_edges VALUES ('root','child','open')")
  a.index('child')
  const file=a.file('child')+'.zst'
  const data=lines(meta('child',{subagent_history_start_ordinal:2}),row('compacted',{data:'x'.repeat(300000)}),user('work'),
    response({type:'function_call',call_id:'c',name:'exec_command',arguments:{cmd:'pwd'}}),
    response({type:'function_call_output',call_id:'c',output:'ok'}),
    event('token_count',{info:{total_token_usage:{total_tokens:42}}}),answer('done'),event('task_complete'))
  writeFileSync(file,zstdCompressSync(data))
  const query=subagentHistory()
  const list=()=>query('codex',[a.root],'root')
  const result=await list()
  expect(result.agents).toMatchObject([{status:'completed',tokens:42,operations:1}])
  expect(result.agents.filter(a=>a.status==='running')).toHaveLength(0)
  expect((await list()).agents).toEqual(result.agents)
  writeFileSync(file,zstdCompressSync(data+lines(user('again'),event('task_failed'))))
  expect((await list()).agents[0].status).toBe('failed')
})

it('keeps compressed tail messages for ten idle minutes and reads each image in a large mixed prompt',async()=>{
  using a=archive()
  const id=randomUUID()
  const pics=[Buffer.alloc(600001,1),Buffer.alloc(400002,2)]
  const data=lines(meta(id),user([{text:'照片'},...pics.map(bytes=>({type:'input_image',image_url:'data:image/jpeg;base64,'+bytes.toString('base64')}))]),answer('yes'))
  a.index(id)
  writeFileSync(a.file(id)+'.zst',zstdCompressSync(data))
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  try {
    const page=await a.history.detail(id)
    const message=page.messages[0]
    const images=withContent(message).meta!.images!
    expect(message.text).toBe('照片')
    expect(images).toHaveLength(2)
    for(const [i,image] of images.entries()){
      const source=photoSource.get(image)!
      expect(source.size).toBe(pics[i].length)
      expect(await source.read(source.size-8,8)).toEqual(pics[i].subarray(-8))
    }
    vi.advanceTimersByTime(599000)
    expect((await a.history.detail(id)).messages[0]).toBe(message)
    vi.advanceTimersByTime(600001)
    expect((await a.history.detail(id)).messages[0]).not.toBe(message)
  } finally {vi.useRealTimers()}
})

it('stops inherited-only Codex children unless their own log records an ending',async()=>{
  using a=archive()
  a.db.exec('CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id,status)')
  for(const [id,end] of [['plain',''],['packed',''],['done','task_complete'],['failed','task_failed']]){
    a.db.prepare("INSERT INTO thread_spawn_edges VALUES ('root',?,'open')").run(id)
    a.index(id)
    const data=lines(meta(id,{subagent_history_start_ordinal:4}),user('parent'),answer('inherited'),event('task_complete'))
      +(end?lines(event(end)):'')
    if(id==='plain')writeFileSync(a.file(id),data)
    else writeFileSync(a.file(id)+'.zst',zstdCompressSync(data))
  }
  const tree=await subagentHistory()('codex',[a.root],'root')
  expect(Object.fromEntries(tree.agents.map(agent=>[agent.nativeId,agent.status]))).toEqual({
    plain:'stopped',packed:'stopped',done:'completed',failed:'failed'})
})

it('notices appended messages before the Codex SQLite timestamp advances',async()=>{
  using a=archive()
  const id=randomUUID()
  a.index(id)
  writeFileSync(a.file(id),lines(meta(id),user('first'),answer('one')))
  const first=await a.history.detail(id,0,0)
  appendFileSync(a.file(id),lines(user('second'),answer('two')))
  const second=await a.history.detail(id,0,0)
  expect(second.revision).toBeTruthy()
  expect(second.revision).not.toBe(first.revision)
  expect((await a.history.available(id)).revision).toBe(second.revision)
  expect((await a.history.detail(id)).messages.at(-1)?.text).toBe('two')
})

const start=(n:number)=>event('task_started',{turn_id:String(n)})
const turn=(n:number)=>lines(start(n),user(String(n)),answer(String(n)),event('task_complete'))

it('pages intact Codex turns through history_base, then invalidates the suffix on a cross-file rollback and replacement',async()=>{
  using a=archive()
  const id=randomUUID(),first=randomUUID()
  a.index(id)
  const prefix=lines(meta(first))+Array.from({length:20},(_,i)=>turn(i)).join('')
  writeFileSync(a.file(first),prefix)
  const file=a.file(id)
  writeFileSync(file,lines(meta(id,{history_base:base(first,prefix)}))+turn(20)+turn(21)+turn(22)+turn(23)+turn(24))
  const latest=await a.history.detail(id,0,4,'tail')
  expect(latest.messages.map(m=>m.text)).toEqual(['21','21','22','22','23','23','24','24'])
  const previous=await a.history.detail(id,latest.next!,12,'tail',latest.revision)
  expect(previous.revision).toBe(latest.revision)
  const earlier=await a.history.detail(id,previous.next!,12,'tail',latest.revision)
  expect(earlier.messages).toHaveLength(24)
  const oldest=await a.history.detail(id,earlier.next!,12,'tail',latest.revision)
  expect(oldest.next).toBeNull()
  expect([...oldest.messages,...earlier.messages,...previous.messages,...latest.messages]).toEqual((await a.history.detail(id,0,Infinity)).messages)
  appendFileSync(file,lines(event('thread_rolled_back',{num_turns:8}))+turn(25))
  const rolled=await a.history.detail(id,0,4,'tail',latest.revision)
  expect(rolled.replaceFrom).toBeUndefined()
  expect(rolled.revision).not.toBe(latest.revision)
  const rows=rolled.messages.slice()
  let page=rolled
  while(page.next){
    page=await a.history.detail(id,page.next,12,'tail',rolled.revision)
    rows.unshift(...page.messages)
  }
  expect(rows).toEqual((await a.history.detail(id,0,Infinity)).messages)
  expect(rows.filter(m=>m.role==='user').map(m=>Number(m.text))).toEqual([...Array.from({length:17},(_,i)=>i),25])
  writeFileSync(file,lines(meta(id))+turn(31))
  const reset=await a.history.detail(id,0,4,'tail',rolled.revision)
  expect(reset).toMatchObject({next:null,messages:[{text:'31'},{text:'31'}]})
  expect(reset.replaceFrom).toBeUndefined()
  unlinkSync(file)
  writeFileSync(file,lines(meta(id))+turn(40)+turn(41))
  expect((await a.history.detail(id,0,4,'tail',reset.revision)).messages[0].text).toBe('40')
})

it('retains a nonempty turn, stable positions, tokens and exact image ranges around an oversized row',async()=>{
  using a=archive()
  const id=randomUUID(),file=a.file(id)
  a.index(id)
  const bytes=Buffer.alloc(7*1024*1024,11)
  const picture={type:'input_image',image_url:'data:image/png;base64,'+bytes.toString('base64')}
  const large=lines(meta(id),start(1),user([{text:'1'},picture]),event('token_count',{info:{total_token_usage:{total_tokens:73}}}),answer('1'))
  writeFileSync(file,large+turn(2)+lines(start(3)))
  const first=await a.history.detail(id,0,4,'tail')
  expect(first).toMatchObject({tokens:73,next:Buffer.byteLength(large),messages:[{text:'2'},{text:'2'}],live:{active:true}})
  const earlier=await a.history.detail(id,first.next!,12,'tail',first.revision)
  const source=photoSource.get(withContent(earlier.messages[0]).meta!.images![0])!
  expect((await source.read(0,source.size)).equals(bytes)).toBe(true)
  appendFileSync(file,lines(user('3'),response({type:'function_call',call_id:'c',name:'exec_command',arguments:{cmd:'pwd'}})))
  const running=await a.history.detail(id,0,4,'tail',first.revision)
  expect(running.messages[0]).toBe(first.messages[0])
  expect(running.positions![0]).toBe(first.positions![0])
  expect(running.live?.tools?.[0].status).toBe('running')
  appendFileSync(file,lines(response({type:'function_call_output',call_id:'c',output:'ok'}),answer('3')))
  const done=await a.history.detail(id,0,4,'tail',running.revision)
  expect(done.replaceFrom).toBe(first.positions![0])
  expect(done.messages[3].meta?.tools?.[0].status).toBe('done')
  expect(done.live?.active).toBe(false)
  expect([...earlier.messages,...done.messages]).toEqual((await a.history.detail(id,0,Infinity)).messages)
})

it('reconciles calls and answered questions across pages without losing steers or deliveries',async()=>{
  using a=archive()
  const id=randomUUID()
  a.index(id)
  const human=(text:string)=>event('item_completed',{item:{type:'UserMessage',content:[{text}]}})
  const reply='<send_user_message_question_reply>[{"question":"q","answer":"b"}]</send_user_message_question_reply>'
  writeFileSync(a.file(id),lines(meta(id),start(1),human('a'),human('s'),
    response({type:'function_call',name:'request_user_input_async',call_id:'q',arguments:{questions:[{title:'q',options:['b']}]}}),
    response({type:'function_call',name:'SendUserFile',call_id:'f',arguments:{files:['a.ts']}}),
    start(2),user(reply),human('b'),response({type:'function_call_output',call_id:'f',output:'ok'}),answer('2')))
  const last=await a.history.detail(id,0,1,'tail')
  const first=await a.history.detail(id,last.next!,12,'tail')
  expect([...first.messages,...last.messages]).toEqual((await a.history.detail(id,0,Infinity)).messages)
  expect(recordedTurns(first.messages)).toMatchObject([{deliveries:[{files:['a.ts']}],
    process:[{kind:'steer'},{question:{answer:'b'}},{tool:{status:'done'}}]}])
})

it('shows the missing prefix notice on the earliest page and preserves indexed list ordering, overrides and exclusions',async()=>{
  using a=archive()
  const id=randomUUID()
  a.index(id)
  writeFileSync(a.file(id),lines(meta(id,{history_base:base(randomUUID(),turn(0))}))+turn(1))
  writeFileSync(join(a.root,'session_index.jsonl'),JSON.stringify({id,thread_name:'override'}))
  a.index('missing')
  for(const n of [2,3,4]){
    a.index(String(n))
    writeFileSync(a.file(String(n)),lines(meta(String(n)),{...user('x'),timestamp:new Date(1000*n).toISOString()}))
  }
  a.db.exec("UPDATE threads SET archived=1 WHERE id='4'")
  const page=await a.history.detail(id,0,4,'tail')
  expect(page.messages[0].text).toBe(missingHistory)
  expect(page.session.loadSession).toBe(false)
  expect(await a.history.list(0,2)).toMatchObject({next:2,sessions:[{nativeId:'3'},{nativeId:'2'}]})
  expect(await a.history.list(2,2)).toMatchObject({next:null,sessions:[{nativeId:id,title:'override'}]})
})

it('skips unused rows with and without ordinal before JSON decoding',async()=>{
  using a=archive()
  const file=a.file('discard')
  writeFileSync(file,lines(...['compacted','token_usage_record','world_state'].flatMap(type=>[row(type,{}),
    {timestamp:new Date().toISOString(),ordinal:2,type,payload:{}}]),start(1)))
  const kept=[]
  for await(const {line} of rolloutLines(file,0,Infinity,false,true))kept.push(!!line)
  expect(kept).toEqual([false,false,false,false,false,false,true])
})

it('refreshes expired Codex locks without flashing or publishing unchanged results',async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),'clef-locks-'))
  using clock=vi.spyOn(Date,'now').mockReturnValue(Date.now())
  const dir=join(home.path,'thread-writer-locks')
  mkdirSync(dir)
  const roots=[home.path],managed=new Set<number>()
  const file=join(dir,'a.lock')
  writeFileSync(file,'')
  writeFileSync(join(dir,'b.lock'),'')
  const initial=Promise.withResolvers<void>()
  expect(await Promise.all(['a','b'].map(id=>codexOwner(roots,id,managed,initial.resolve)))).toEqual(['checking','checking'])
  await initial.promise

  const unchanged=vi.fn()
  const writer=openSync(file,'r+')
  try{
    clock.mockReturnValue(Date.now()+6001)
    const occupied=Promise.withResolvers<void>()
    expect(await codexOwner(roots,'b',managed,unchanged)).toBeUndefined()
    expect(await codexOwner(roots,'a',managed,occupied.resolve)).toBeUndefined()
    expect(await codexOwner(roots,'a',managed,unchanged)).toBeUndefined()
    await occupied.promise
    expect(await codexOwner(roots,'a',managed,unchanged)).toMatchObject({pid:process.pid})

    writeFileSync(join(dir,'c.lock'),'')
    clock.mockReturnValue(Date.now()+6001)
    const added=Promise.withResolvers<void>()
    expect(await codexOwner(roots,'a',managed,unchanged)).toMatchObject({pid:process.pid})
    expect(await codexOwner(roots,'c',managed,added.resolve)).toBe('checking')
    await added.promise
  }finally{closeSync(writer)}

  clock.mockReturnValue(Date.now()+6001)
  const released=Promise.withResolvers<void>()
  expect(await codexOwner(roots,'b',managed,unchanged)).toBeUndefined()
  expect(await codexOwner(roots,'a',managed,released.resolve)).toMatchObject({pid:process.pid})
  await released.promise
  expect(await codexOwner(roots,'a',managed,unchanged)).toBeUndefined()
  expect(unchanged).not.toHaveBeenCalled()
})

it('invalidates only the changed Codex lock and checks live handles before writes',async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),'clef-locks-'))
  const dir=join(home.path,'thread-writer-locks')
  mkdirSync(dir)
  const roots=[home.path],managed=new Set<number>()
  const file=join(dir,'a.lock')
  const read=(ready:()=>void)=>codexOwner(roots,'a',managed,ready)
  const unchanged=vi.fn()
  expect(await read(unchanged)).toBeUndefined()
  const writer=openSync(file,'w')
  try{
    const first=Promise.withResolvers<void>()
    expect(await read(first.resolve)).toBe('checking')
    await first.promise
    writeFileSync(join(dir,'b.lock'),'')
    expect(await read(unchanged)).toMatchObject({pid:process.pid})
    unlinkSync(join(dir,'b.lock'))
    expect(await read(unchanged)).toMatchObject({pid:process.pid})

    unlinkSync(file)
    writeFileSync(file,'')
    const replaced=Promise.withResolvers<void>()
    expect(await read(replaced.resolve)).toBe('checking')
    await replaced.promise
    expect(await read(unchanged)).toBeUndefined()
  }finally{closeSync(writer)}

  const next=openSync(file,'r+')
  try{
    expect(await read(unchanged)).toBeUndefined()
    expect(await codexOwner(roots,'a',managed)).toMatchObject({pid:process.pid})
  }finally{closeSync(next)}
  expect(await read(unchanged)).toMatchObject({pid:process.pid})
  expect(await codexOwner(roots,'a',managed)).toBeUndefined()
  unlinkSync(file)
  expect(await read(unchanged)).toBeUndefined()
  expect(unchanged).not.toHaveBeenCalled()
})
