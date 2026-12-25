import { expect,it } from 'vitest'
import type { AdminResult } from '@clef/contracts'
import { appendDialogue } from '../src/dialogue.ts'
import { recordedTurns } from '../src/turns.ts'
import { summary,userText } from '../src/content.ts'
import { desktopContent, withContent } from '../src/history.ts'

function record(driver:'codex'|'claude') {
  const detail:Extract<AdminResult,{kind:'detail'}>={kind:'detail',next:null,messages:[],
    session:{driver,nativeId:'record',title:'',cwd:'/tmp',writer:null,origin:'tui',updatedAt:1}}
  const append=appendDialogue(detail)
  return (...rows:object[])=>{
    append(rows)
    return recordedTurns(detail.messages.map(withContent),[],detail.live?.active)
  }
}
const claude=(role:string,content:unknown,fields={})=>({type:role,message:{role,content},...fields})
const call=(id:string,name:string,input={})=>({type:'tool_use',id,name,input})
const response=(payload:object)=>({type:'response_item',payload:{turn_id:'t',...payload}})
const completed=(item:object)=>({type:'event_msg',payload:{turn_id:'t',type:'item_completed',item}})
const prompt=(text:string)=>response({role:'user',content:[{text}]})
const output=(call_id:string,text='ok')=>response({type:'function_call_output',call_id,output:[{text}]})

it('uses native user markers before text and cleans mixed, pasted and answer content',()=>{
  const human={origin:{kind:'human'}}
  expect(record('claude')(claude('user','a',{isMeta:true}),claude('user','b',{isCompactSummary:true}),
    claude('user','c',{isVisibleInTranscriptOnly:true}),claude('user','# AGENTS.md',human),
    claude('user','job',{origin:{kind:'coordinator'}}))).toMatchObject([{user:'# AGENTS.md',process:[{kind:'notification'}]}])
  expect(record('codex')(prompt('injected'),prompt('context original'),completed({type:'UserMessage',content:[{text:'original'}]}),
    prompt('more injection'))).toMatchObject([{user:'original'}])
  expect(userText('<in-app-browser-context>page</in-app-browser-context>hello<pasted_content> world</pasted_content>')).toBe('hello world')
  expect(userText('<send_user_message_question_reply>[{"answer":"yes"}]</send_user_message_question_reply>')).toBe('yes')
  for (const tag of ['skill','external_codex_apps_context','environment_context']) expect(userText('<'+tag+'>hidden</'+tag+'>')).toBe('')
})

it('stops the original Claude turn without creating an interrupt prompt',()=>{
  const read=record('claude')
  const first=read(claude('user','go'),claude('assistant',[call('x','Bash',{command:'pwd'})]))
  expect(read(claude('user','[Request interrupted by user for tool use]'))).toMatchObject([
    {number:first[0].number,status:'stopped',process:[{tool:{status:'stopped'}}]}])
})

it('joins background output and keeps unpaired child notices in order',()=>{
  const turns=record('claude')(claude('user','go'),claude('assistant',[call('x','Task')]),
    claude('user','<task-notification><tool-use-id>x</tool-use-id><result>result</result></task-notification>'),
    claude('user','<subagent_notification>{"status":{"completed":"child"}}</subagent_notification>'))
  expect(turns).toMatchObject([{operations:1,process:[{kind:'tool',output:'result'},{kind:'notification',text:'child'}]}])
})

it('replaces a live wrapper with inner operations and keeps standalone or matching IDs exactly once',()=>{
  const read=record('codex')
  const outer=response({type:'custom_tool_call',call_id:'outer',name:'exec',input:'// @exec\ntext(await tools.exec_command({cmd:"pwd"}))'})
  const command=completed({type:'CommandExecution',id:'cmd',command:['bash','-lc','pwd'],exit_code:2,aggregated_output:'bad',duration:{secs:1,nanos:500000000}})
  expect(read(prompt('go'),outer,command)).toMatchObject([{operations:1,status:'running',process:[{tool:{summary:'pwd',status:'running'}}]}])
  const patch={type:'FileChange',changes:{'a.ts':{unified_diff:'@@\n-a\n+b'}}}
  const [turn]=read(completed({...patch,id:'file'}),output('outer'),completed({...patch,id:'next'}),
    completed({...patch,id:'fail',status:'failed'}),completed({type:'ImageView',path:'image.png',id:'img'}),
    response({type:'function_call',name:'read',call_id:'same'}),completed({type:'McpToolCall',id:'same',server:'s',tool:'read',arguments:{url:'example'},result:{isError:true}}),output('same'),
    completed({type:'Extension',kind:'web.search',query:'look',id:'web'}),completed({type:'Reasoning'}),completed({type:'AgentMessage'}),
    response({role:'assistant',content:'finished'}))
  expect(turn).toMatchObject({answer:'finished',operations:7,files:[{path:'a.ts',additions:2,deletions:2}],fileCount:1})
  expect(turn.process[0]).toMatchObject({exitCode:2,output:'bad',tool:{summary:'pwd',durationMs:1500,status:'failed'}})
  expect(turn.process[5]).toMatchObject({tool:{name:'mcp__s__read',summary:'example',status:'failed'}})
  expect(turn.process[6]).toMatchObject({tool:{summary:'look'}})
})

it('reads failed exit codes in legacy array outputs and preserves wrappers without children',()=>{
  expect(record('codex')(response({type:'custom_tool_call',call_id:'x',name:'exec',input:'show()'}),output('x','Exit code: 3')))
    .toMatchObject([{operations:1,process:[{exitCode:3,tool:{status:'failed',summary:'show()'}}]}])
})

it('uses the most specific operation argument before descriptions and generic fields',()=>{
  expect(summary('Read',{description:'read',file_path:'path',command:'ls'})).toBe('ls')
  expect(summary('Skill',{description:'load',skill:'review'})).toBe('review')
  expect(summary('other',{first:'',second:'value'})).toBe('value')
})

it('reuses question choices, records replies and leaves unanswered prompts out of operation counts',()=>{
  const read=record('codex')
  const q=response({type:'function_call',call_id:'ask',name:'request_user_input_async',arguments:'{"questions":[{"title":"pick","options":["A","B"]}]}'})
  expect(read(q)).toMatchObject([{operations:0,process:[{kind:'question',question:{title:'pick',options:['A','B']}}]}])
  expect(read(output('ask'),prompt('<send_user_message_question_reply>[{"question":"pick","answer":"A"}]</send_user_message_question_reply>')))
    .toMatchObject([{operations:0,process:[{question:{answer:'A'}}]}])
  expect(record('claude')(claude('assistant',[call('q','AskUserQuestion',{questions:[{question:'pick',options:[{label:'yes'}]}]})]),
    claude('user',[{type:'tool_result',tool_use_id:'q'}],{toolUseResult:{answers:{pick:'yes'}}})))
    .toMatchObject([{operations:0,process:[{question:{title:'pick',answer:'yes'}}]}])
})

it('keeps synthetic and API errors out of the answer',()=>{
  for (const row of [claude('assistant','error',{isApiErrorMessage:true}),{type:'assistant',message:{role:'assistant',model:'<synthetic>',content:'error'}}]) {
    const [turn]=record('claude')(row)
    expect(turn).toMatchObject({status:'failed',error:'error'})
    expect(turn.answer).toBeUndefined()
  }
})

it('removes only known standalone directives outside code fences',()=>{
  const body='~~~\n::browser-complete{}\n~~~\n::other{}'
  expect(record('codex')(response({role:'assistant',content:'::browser-complete{}\n'+body}))[0].answer).toBe(body)
})

it('keeps clear boundaries, timestamps and stable numbers without empty thought rows',()=>{
  const rows=[{role:'assistant',text:'',meta:{thinking:'thought'}},{role:'user',text:'go',at:4},
    {role:'assistant',text:'answer',at:8},{role:'assistant',text:'after'}] as const
  expect(recordedTurns([...rows],[3])).toMatchObject([{number:1,startedAt:4,endedAt:8,answer:'answer'},{number:3,cleared:true,answer:'after'}])
})

const exec=(call_id:string,input:string)=>response({type:'custom_tool_call',call_id,name:'exec',input})
const userItem=(text:string)=>completed({type:'UserMessage',content:[{type:'text',text}]})

it('keeps delayed commands running at launch and pairs out-of-order process IDs without counting polls',()=>{
  const read=record('codex')
  const wait=response({type:'function_call',name:'wait',call_id:'w',arguments:'{"cell_id":"5"}'})
  const [live]=read(prompt('start'),userItem('start'),
    exec('a','text(await tools.exec_command({cmd:"echo one"}))'),output('a','Process running with session ID 42'),
    exec('b',"text(await tools.exec_command({cmd: 'echo two'}))"),output('b','{"session_id":43}'),
    exec('poll','text(await tools.write_stdin({session_id:42,chars:""}))'),wait)
  expect(live).toMatchObject({operations:2,process:[
    {tool:{name:'exec_command',summary:'echo one',status:'running'}},{tool:{summary:'echo two',status:'running'}}]})
  const done=(id:string,cmd:string)=>completed({type:'CommandExecution',id:'inner'+id,process_id:id,command:['sh','-c',cmd],
    duration:{secs:4,nanos:0},exit_code:0,aggregated_output:cmd})
  const [turn]=read(output('poll'),output('w'),done('43','echo two'),done('42','echo one'))
  expect(turn).toMatchObject({operations:2,process:[
    {tool:{status:'done',durationMs:4000},output:'echo one'},{tool:{status:'done'},output:'echo two'}]})
})

it('retains script code in details and only surfaces failed waits and polls',()=>{
  const code='const data = [1,2]\ntext(data.length)'
  const [turn]=record('codex')(prompt('start'),exec('s',code),output('s','2'),
    exec('time','text(await tools.clock__curr_time({}))'),output('time'),
    exec('remaining','text(await tools.context__remaining({}))'),output('remaining'),
    response({type:'function_call',call_id:'w',name:'wait'}),output('w','Exit code: 2'),
    exec('p','await tools.write_stdin({session_id:42})'),output('p','Exit code: 1'))
  expect(turn).toMatchObject({operations:3,process:[
    {tool:{name:'script',summary:code},output:'2'},{tool:{name:'wait',status:'failed'}},{tool:{status:'failed'}}]})
})

it('keeps steer messages between operations with one answer and one file total',()=>{
  const patch=(id:string)=>completed({type:'FileChange',id,changes:{'same.ts':{unified_diff:'@@\n+line'}}})
  const turns=record('codex')(prompt('first'),userItem('first'),patch('a'),prompt('more'),userItem('more'),
    patch('b'),userItem('again'),prompt('again'),response({role:'assistant',content:'done'}))
  expect(turns).toMatchObject([{user:'first',answer:'done',operations:2,fileCount:1,files:[{path:'same.ts',additions:2}],
    process:[{kind:'tool'},{kind:'steer',text:'more'},{kind:'tool'},{kind:'steer',text:'again'}]}])
})

it('converts human command envelopes, joins bash output and removes leading reminders',()=>{
  const human=(content:string)=>claude('user',content,{origin:{kind:'human'}})
  const turns=record('claude')(human('<command-name>/review</command-name><command-message>review</command-message><command-args>main</command-args>'),
    human('<bash-input>pwd</bash-input>'),human('<bash-stdout>out</bash-stdout><bash-stderr>err</bash-stderr>'),
    human('<system-reminder>internal</system-reminder>\nkeep'),human('<system-reminder>internal</system-reminder>'))
  expect(turns).toMatchObject([{user:'/review main'},{user:'! pwd',process:[{tool:{name:'Bash',summary:'pwd'},output:'out\nerr'}]},{user:'keep'}])
})

it('retains unchanged completed turn objects when appending a message',()=>{
  const messages=[{role:'user',text:'first'},{role:'assistant',text:'done'},{role:'user',text:'second'}] as const
  const before=recordedTurns([...messages],[],true)
  const after=recordedTurns([...messages,{role:'assistant',text:'updated'}],[],true)
  expect(after[0]).toBe(before[0])
  expect(after[1]).not.toBe(before[1])
})

it.each(['failed','stopped'] as const)('keeps the last text visible before a %s receipt',state=>{
  const [turn]=recordedTurns([{role:'assistant',text:'progress',commentary:true},
    {role:'assistant',text:'partial',commentary:true},{role:'assistant',text:'',state,error:state==='failed'?'timeout':undefined}])
  expect(turn).toMatchObject({status:state,answer:'partial',processCount:1,process:[{text:'progress'}]})
})

it('projects Claude text before the call and counts a background result only after its notification',()=>{
  const detail:Extract<AdminResult,{kind:'detail'}>={kind:'detail',next:null,messages:[],
    session:{driver:'claude',nativeId:'record',title:'',cwd:'/tmp',writer:null,origin:'tui',updatedAt:1}}
  const append=appendDialogue(detail)
  append([claude('user','go'),claude('assistant',[{type:'text',text:'checking'},call('a','Bash',{command:'npm test',run_in_background:true})]),
    claude('user',[{type:'tool_result',tool_use_id:'a',content:'started'}])])
  const process=()=>recordedTurns(detail.messages.map(desktopContent),[],true,'claude')[0].process
  expect(process()).toMatchObject([{kind:'commentary',text:'checking'},{tool:{name:'background_command',status:'running'}}])
  append([claude('user','<task-notification><tool-use-id>a</tool-use-id><status>completed</status><result>ok</result></task-notification>')])
  expect(process()[1]).toMatchObject({tool:{name:'background_command',status:'done',summary:'npm test'},output:'ok'})
  expect(withContent(detail.messages[1]).meta?.tools?.[0].name).toBe('Bash')
})

it('projects Codex structured reads and delayed process completion only for desktop dialogue',()=>{
  const detail:Extract<AdminResult,{kind:'detail'}>={kind:'detail',next:null,messages:[],
    session:{driver:'codex',nativeId:'record',title:'',cwd:'/tmp',writer:null,origin:'tui',updatedAt:1}}
  appendDialogue(detail)([completed({type:'CommandExecution',id:'read',command:['cat','a','b'],
    command_actions:[{type:'read',path:'a'},{type:'read',path:'b'}],aggregated_output:'data'}),
    exec('launch','text(await tools.exec_command({cmd:"npm test"}))'),output('launch','Process running with session ID 42'),
    completed({type:'CommandExecution',id:'complete',process_id:'42',command:['npm','test'],exit_code:0})])
  const [read,command]=detail.messages.map(desktopContent)
  expect(read.meta?.tools).toMatchObject([{name:'read_file',summary:'a\nb'}])
  expect(read.outputs?.[0]).toBe('cat a b\ndata')
  expect(command.meta?.tools).toMatchObject([{name:'background_command',status:'done',summary:'npm test'}])
})
