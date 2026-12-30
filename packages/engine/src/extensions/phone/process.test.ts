import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { PhoneFrame } from '@clef/contracts'
import { toolUpdates } from '@clef/product'
import { OutputStore } from '@clef/output'
import { claudeUpdatePrefix, type TurnProcess } from '@clef/product/process'
import type { TurnData } from '../../session-features/state.ts'
import { TurnRecorder } from '../../projections/process.ts'
import { activity } from './activity.ts'
import { boundProcess, imageData, processes } from './process.ts'

const item = (type:string,id:string,fields:object,done=true) =>
  ({method:done?'item/completed':'item/started',params:{item:{id,type,...fields}}})
const body = (id:string,text:string) => item('agentMessage',id,{text})
const acp = (sessionUpdate:string, data:object) => ({method:'session/update',params:{update:{sessionUpdate,...data}}})
const pi = (text:string) => [{type:'message_start',message:{role:'assistant'}},
  {type:'message_end',message:{role:'assistant',content:[{type:'text',text}]}}]
const agy = (step_type:string,fields:object) => ({event:'step_update',step_update:{step_type,...fields}})
const assistant = (id:string,...content:object[]) => ({type:'assistant',message:{id,content}})
it('keeps Claude progress out of both the thinking list and the final reply',()=>{
  const record=new TurnRecorder('turn')
  record.observe({...assistant('m',{type:'thinking',thinking:'核对目录'}),thinking_display:'updates'},[])
  record.observe(assistant('m',{type:'text',text:'完成'}),[])
  expect(record.log.snapshot(true)).toMatchObject({finalStart:1,segments:[
    {messageId:claudeUpdatePrefix+'m',text:'核对目录'},{messageId:'m',text:'完成'}]})
  expect(record.log.details(0)).toEqual([])
})

const fixtures = {
  Claude: [
    {...assistant('a',{type:'text',text:'开始'},{type:'tool_use',name:'Read',id:'r',input:{file_path:'a.ts'}}),timestamp:'2026-01-01T00:00:00.000Z'},
    {type:'user',timestamp:'2026-01-01T00:00:02.000Z',message:{content:[{type:'tool_result',tool_use_id:'r',content:'ok'}]}},
    assistant('b',{type:'text',text:'结果'}),
  ],
  Codex: [
    body('a','开始'),item('commandExecution','r',{command:'cat a.ts',commandActions:[{type:'read',path:'a.ts'}]}),
    body('b','结果'),item('reasoning','note',{summary:['复核']}),body('c','补充'),
  ],
  ACP: [
    acp('agent_message_chunk',{content:{type:'text',text:'开始'}}),
    acp('tool_call',{kind:'read',toolCallId:'r',title:'Read',locations:[{path:'a.ts'}]}),
    acp('tool_call_update',{toolCallId:'r',status:'completed'}),
    acp('agent_message_chunk',{content:{type:'text',text:'结果'}}),
  ],
  Pi: [
    ...pi('开始'),{type:'tool_execution_start',toolName:'read',toolCallId:'r',args:{path:'a.ts'}},
    {type:'tool_execution_end',toolCallId:'r',result:{content:[{type:'text',text:'ok'}]}},...pi('结果'),
  ],
  Antigravity: [
    agy('agent_response',{text_delta:'开始'}),agy('tool',{step_index:1,state:'DONE',tool_info:{tool_name:'view_file',parameters:{Path:'a.ts'}}}),
    agy('tool',{step_index:2,state:'DONE',tool_name:'update_steps'}),agy('agent_response',{text_delta:'结果'}),
  ],
}
for (const [provider,frames] of Object.entries(fixtures)) it(provider+' retains message order, distinct files and the entire final reply',()=>{
  const record=new TurnRecorder('turn'),live=new TurnRecorder('turn',true), tools=toolUpdates()
  for (const frame of frames) {
    const updates=tools(frame)
    record.observe(frame,updates)
    live.observe(frame,updates)
  }
  const value=record.log.snapshot(true)
  expect(value.finalStart).toBe(1)
  expect(value.collapsible).toBe(true)
  expect(value.segments[0]).toMatchObject({text:'开始',counts:[{category:'read',count:1,failed:0}]})
  expect(value.segments.slice(1).map(s=>s.text)).toEqual(provider==='Codex'?['结果','补充']:['结果'])
  if(provider==='Claude') expect(record.log.details(0)[0].ms).toBe(2000)
  expect(live.log.snapshot(false).segments).toEqual(value.segments.map(s=>({...s,text:undefined})))
})

it('coalesces changes, keeps out-of-order completions on their original side of a steer, and never repeats live bodies',async()=>{
  vi.useFakeTimers()
  try {
    const sent:TurnProcess[]=[]
    const stream=processes('sub',f=>{if(f.type==='phone.item')sent.push(JSON.parse(f.text))})
    const live=new TurnRecorder('turn',true)
    const archived=new TurnRecorder('turn')
    function add(...frames:object[]) {
      for (const frame of frames) {
        for (const log of [live,archived]) log.observe(frame,[],[{messageId:'steer'}])
        stream.update('turn',live)
      }
    }
    add(body('a','甲'),item('commandExecution','1',{command:'printf 1'},false))
    stream.declare()
    expect(sent[0].segments[0].counts).toEqual([])
    add(item('userMessage','steer',{}),body('b','乙'),item('commandExecution','2',{command:'printf 2'},false),
      item('commandExecution','2',{command:'printf 2',exitCode:1,aggregatedOutput:'error'}))
    await vi.advanceTimersByTimeAsync(50)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({from:1,segments:[{steerId:'steer'},{messageId:'b',counts:[{count:1,failed:1}]}]})
    add(item('commandExecution','1',{command:'printf 1',exitCode:0}),body('c','最终'))
    await vi.advanceTimersByTimeAsync(50)
    expect(JSON.stringify(sent)).not.toContain('最终')
    expect(sent[2].segments.map(s=>s.counts.length)).toEqual([1,0,1,0])
    stream.finish('turn',archived,true)
    expect(sent[3]).toMatchObject({collapsible:true,finalStart:3,segments:[{text:'甲'},{steerId:'steer'},{text:'乙'},{text:'最终'}]})
    expect(stream.get('turn')!.log.details(2)).toMatchObject([{id:'2',exitCode:1,output:'error'}])
  } finally { vi.useRealTimers() }
})

it('backfills beyond 80 steps, keeps dispatched agent ids and reads the same archived picture after resubscription',async()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),'turn-process-'))
  const store=new OutputStore(join(root.path,'outputs'),0)
  const turn={turnId:'turn',workspaceId:root.path,status:'ended',endedAt:123,outcome:{work:'succeeded',summary:'乙'}} as TurnData
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  writeFileSync(join(root.path,'a.png'),png)
  writeFileSync(join(root.path,'x.txt'),'fixture')
  const frames=[
    body('a','检查文件'),
    ...Array.from({length:81},(_,i)=>item('commandExecution',String(i),{command:'printf 1'})),
    item('collabAgentToolCall','spawn',{tool:'spawnAgent',receiverThreadIds:['worker'],prompt:'核对'}),
    assistant('s',{type:'tool_use',id:'read',name:'Read',input:{file_path:'/outside/a.png'}}),
    {type:'user',message:{content:[{type:'tool_result',tool_use_id:'read',content:Array.from({length:26},()=>({
      type:'image',source:{type:'base64',media_type:'image/png',data:png.toString('base64')}}))}]}},
    item('imageView','outside',{path:'../../outside.png'}),item('imageView','unsupported',{path:'x.txt'}),
    item('imageView','local',{path:'a.png'}),item('imageGeneration','generated',{result:png.toString('base64')}),
    body('final1','甲'),body('final2','乙'),
  ]
  await store.open('turn')
  await store.append('turn',Buffer.from(frames.map(f=>JSON.stringify(f)+'\n').join('')))
  await store.close('turn')
  const live=new TurnRecorder('turn',true),tools=toolUpdates()
  for(const frame of frames)live.observe(frame,tools(frame))
  expect(live.pictures[25]).toEqual({tool:'read',index:25})
  expect(await imageData(root.path,'turn',{tool:'read',index:25})).toEqual(png)
  for(const id of ['before','after']) {
    const sent:PhoneFrame[]=[]
    const view=activity(root.path,id,f=>sent.push(PhoneFrame.parse(f)),true,false,31)
    if(id==='after')view.process.declare()
    await view.history(turn,[],()=>true)
    if(id==='before'){
      expect(sent.some(f=>f.type==='phone.item')).toBe(false)
      view.process.declare()
    }
    const payload=sent.flatMap(f=>f.type==='phone.item'?[f.text]:[]).join('')
    expect(payload).not.toContain('printf')
    expect(payload).not.toContain(png.toString('base64'))
    expect(JSON.parse(payload)).toMatchObject({finalStart:1,collapsible:true,segments:[
      {counts:[{category:'command',count:81},{category:'read',count:4},{category:'agent',count:1}],imageCount:27,images:['0','1','2']},
      {text:'甲'},{text:'乙'}]})
    const data=sent.find(f=>f.type==='phone.activity')!
    expect(data.steps).toHaveLength(id==='after'?0:80)
    expect(data.assets.some(a=>a.purpose==='result')).toBe(true)
    expect(view.process.get('turn')!.log.details(0)[81]).toMatchObject({agentId:'worker'})
    const original=await view.picture(turn,25,true)
    await view.download(original!.id,0)
    expect(sent.at(-1)).toMatchObject({type:'phone.chunk',data:png.toString('base64')})
    expect(await view.picture(turn,26,true)).toMatchObject({name:'a.png'})
    if(process.platform==='darwin')expect(await view.picture(turn,0,false)).toMatchObject({image:{width:1,height:1}})
  }
})

it('trims UTF-8 commentary first without mutating its on-demand source',()=>{
  const log=new TurnRecorder('turn')
  log.observe(body('start','文字'.repeat(18000)),[])
  log.observe(item('commandExecution','step',{command:'pwd'}),[])
  log.observe(body('end','正文'),[])
  const result=boundProcess(log.log.snapshot(true))
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(65536)
  expect(result.segments[0].truncated).toBe(true)
  expect(result.segments[1].text).toBe('正文')
  expect(log.log.snapshot(true).segments[0].text?.length).toBe(36000)
})

it('retains unchanged segments, adjusts shared message offsets and drops pending deltas on snapshot replacement',async()=>{
  vi.useFakeTimers()
  try {
    const sent:TurnProcess[]=[]
    const feed=activity('', 'sub',f=>{if(f.type==='phone.item')sent.push(JSON.parse(f.text))})
    const live=new TurnRecorder('t',true)
    const tools=toolUpdates()
    const frames=[agy('agent_response',{text_delta:'前'.repeat(70000)+'核对'}), fixtures.Antigravity[1],agy('agent_response',{text_delta:'结果'})]
    for(const frame of frames)live.observe(frame,tools(frame))
    const before=live.log.snapshot(false).segments
    expect(before[1].start).toBe(70002)
    feed.process.trimmed.set(before[0].messageId!,70000)
    feed.process.update('t',live)
    feed.process.declare()
    expect(sent[0].segments[1].start).toBe(2)
    live.observe(item('commandExecution','last',{command:'test',aggregatedOutput:'x\n'.repeat(10)}),[])
    const after=live.log.snapshot(false).segments
    expect(after[0]).toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    expect(live.log.details(1)[0].outputTruncated).toBe(true)
    feed.process.update('t',live)
    feed.stop()
    await vi.advanceTimersByTimeAsync(60)
    expect(sent).toHaveLength(1)
  } finally {vi.useRealTimers()}
})

it.each([31,32])('sends structured Codex and TodoWrite steps only to checklist peers (v%d)',version=>{
  const sent:object[]=[]
  const stream=activity('', 'sub',frame=>{
    if (frame.type==='phone.item') sent.push(JSON.parse(frame.text))
  },true,true,version).process
  const recorder=new TurnRecorder('turn')
  recorder.observe({method:'turn/plan/updated',params:{plan:[{step:'scan',status:'inProgress'}]}},[])
  stream.update('turn',recorder)
  stream.declare()
  recorder.observe(assistant('a',{type:'tool_use',name:'TodoWrite',input:{todos:[{content:'read',status:'completed'}]}}),[])
  stream.finish('turn',recorder,true)
  if (version===32) expect(sent).toMatchObject([
    {checklist:{steps:[{title:'scan',status:'in_progress'}]}},
    {checklist:{steps:[{title:'read',status:'done'}]}}
  ])
  else expect(JSON.stringify(sent)).not.toContain('checklist')
  expect(recorder.log.details(0)).toMatchObject([{category:'plan',value:'read'}])
})
