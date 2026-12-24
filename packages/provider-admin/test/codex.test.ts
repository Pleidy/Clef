import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempDisposableSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { nativeHistory, photoSource, subagentHistory, withContent } from '../src/index.ts'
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

function archive() {
  const dir=mkdtempDisposableSync('/tmp/clef-codex-')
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
  using dir=mkdtempDisposableSync('/tmp/clef-scan-')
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
