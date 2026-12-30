import { Sessions } from '../../main/sessions'
import type { MetricSnapshot } from './types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { GaugeFeed } from './gauge-feed'
import { hash } from './metrics-index'
import { activity } from '../../main/task-activity'
import { readInfo, readTurnResult } from '../../main/task-ipc'
import { cardUpdates, panelContains, panelLayout, panelUsage, panelQuotas, gaugeBounds, gaugeModel, gaugeSize } from './gauge-model'
import { defaults, mergeSettings } from './source-defaults'
import { trayFlags } from './meter'
import { critical, quotaKey } from './metric-sources'
import { displayModel, coordination, type SessionRow } from '../../ports'
import type { AdminResult, DesktopNotice, ProviderAdminCommand } from '@clef/contracts'

vi.mock('../../main/task-activity',()=>({activity:vi.fn(()=>vi.fn())}))
vi.mock('../../main/task-ipc',()=>({readInfo:vi.fn(),readTurnResult:vi.fn(async()=>'')}))

function sample() {
  const settings = defaults('/test')
  const quota = { routeId:'agy', family:'Gemini', window:'5h', usedPercent:99.6264, stale:false }
  settings.pin = quotaKey(quota)
  return {
    settings, quotas:[quota], cpu:37, memory:81, running:1, trend:Array(44).fill(37),
    today:{input:1327000,output:12300}, peak:145, rate:0,
    agents:[{title:'private topic',provider:'codex',phase:'tool',model:'gpt-6.3-astra',rate:0},
      {title:'other session',provider:'',phase:'waiting',rate:0}],
  } as MetricSnapshot
}

it('keys the tray by theme and each enabled critical column at 95%',()=>{
  expect([null,94,95,100].map(critical)).toEqual([false,false,true,true])
  const s=sample()
  s.cpu=95
  expect(trayFlags(s,false,false)).toEqual(['','','1',''])
  s.memory=96
  expect(trayFlags(s,false,true)).toEqual(['','1','1','1'])
  s.settings.cpu=false
  expect(trayFlags(s,false,true)).toEqual(['','1','','1'])
})

it('shows the pinned window, system load and silent sessions without exposing session titles in the compact view', () => {
  const s = sample()
  const view = gaugeModel(s, false, false)
  expect(view).toMatchObject({rate:'0', status:'等待确认', running:2, cpu:37, memory:81, remaining:0.4,
    source:'Antigravity · Gemini',quotaLabel:'5h 剩余', traffic:null})
  expect(JSON.stringify(view)).not.toContain('private topic')
  expect(view.trend).toHaveLength(40)
  s.quotas[0].stale = true
  expect(gaugeModel(s, true, true).remaining).toBeNull()
  s.quotas = []
  expect(gaugeModel(s, false, false)).toMatchObject({remaining:null, quotaLabel:'5h 剩余'})
})

it('abbreviates the dial period while keeping the full remaining quota label for details', () => {
  const s = sample()
  expect(gaugeModel(s, false, false)).toMatchObject({dialQuota:'5h', remaining:0.4})
  s.quotas[0].window = 'weekly'
  s.quotas[0].usedPercent = 32
  s.settings.pin = quotaKey(s.quotas[0])
  expect(gaugeModel(s, false, false)).toMatchObject({dialQuota:'7d', remaining:68, quotaLabel:'周剩余'})
  expect(gaugeModel(s, true, true)).toMatchObject({dialQuota:'7d', remaining:68, quotaLabel:'7d left'})
  s.quotas = []
  expect(gaugeModel(s, false, false)).toMatchObject({dialQuota:'7d', remaining:null})
})

it('keeps all sessions scrollable, handles disabled glow and uses only the existing network sample', () => {
  const s = sample()
  s.agents.push(...s.agents)
  s.settings.animate = false
  s.settings.network = true
  s.networkReady = true
  s.traffic = [{name:'Codex',rx:1024,tx:56}]
  const detail = gaugeModel(s, true, true)
  expect(detail).toMatchObject({input:'1.3M', output:'12.3K', peak:'145', animate:false, traffic:['1.0 KB/s','56 B/s']})
  expect(gaugeSize(detail)).toEqual(gaugeSize(gaugeModel(s,true,false)))
})

it('migrates old size presets, restores exact diameters and rejects corrupt preferences', () => {
  for (const [value, expected] of [
    ['small',127], ['medium',144], ['large',173], [undefined,144], ['unknown',144],
    [NaN,144], [Infinity,144], [42,64], [450,200], [95.6,96], [83,83],
  ] as const) {
    expect(mergeSettings('/test', {gaugeSize:value}).gaugeSize).toBe(expected)
  }
})

it('keeps a resized gauge on the same display', () => {
  const s = sample()
  const screen = {x:-1440,y:25,width:1440,height:850}
  const initial = gaugeBounds(screen, gaugeSize(gaugeModel(s, true, false)))
  s.settings = mergeSettings('/test', {gaugeSize:'large'})
  const large = gaugeBounds(screen, gaugeSize(gaugeModel(s, true, true)), initial)
  expect(large.width).toBeGreaterThan(initial.width)
  expect(large.x+large.width).toBe(initial.x+initial.width)
  expect(large.y+large.height).toBe(initial.y+initial.height)
  s.settings = mergeSettings('/test', {gaugeSize:'small'})
  const small = gaugeSize(gaugeModel(s, false, false))
  expect(small.width).toBeLessThan(initial.width)
  expect(gaugeBounds(screen, small, {...initial,x:-2000,y:-100})).toMatchObject({x:-1440,y:25})
})

it('keeps the dial round at all sizes with or without traffic and leaves headroom for high speeds', () => {
  const s = sample()
  for (let size=64;size<=200;size++) {
    s.settings.gaugeSize = size
    s.settings.network = false
    const frame = gaugeSize(gaugeModel(s, false, false))
    expect(frame).toEqual({width:size+24,height:size+24})
    s.settings.network = true
    expect(gaugeSize(gaugeModel(s, false, false))).toEqual(frame)
  }
  const sweep = (rate: number) => gaugeModel({...s, rate}, false, false).sweep
  expect(sweep(0)).toBe(0)
  expect(sweep(100)).toBe(0.5)
  expect(sweep(500)).toBeGreaterThan(sweep(100))
  expect(sweep(500)).toBeLessThan(1)
})

const empty={quotas:0,lines:0,results:0,requests:0,providers:0,week:false}
const area={x:0,y:0,width:1440,height:900}
const dial={x:1296,y:750,width:116,height:116}
it('sizes a single strip independently of the scrollable info window',()=>{
  const weekly=sample()
  weekly.quotas[0].window='weekly'
  expect(panelQuotas(weekly)).toMatchObject([{windows:[{period:'weekly',left:0.4}]}])
  const all={quotas:2,lines:3,results:3,providers:3,week:true,requests:2}
  for (const [n,width] of [[0,420],[1,420],[2,744],[3,1036],[4,1216],[7,1216]]) {
    expect(panelLayout(area,dial,n,'live',all)).toMatchObject({bounds:{width},columns:Math.min(4,n)})
    expect(panelLayout(area,dial,n,'info',all)).toMatchObject({bounds:{width:500,height:754},columns:0})
  }
})

it('combines today’s Clef and local usage and keeps missing calendar days at zero',()=>{
  const now=new Date(2026,11,24,13).getTime()
  const s={...sample(),today:{input:90,output:10},history:{'2026-12-24':{input:90,output:10},'2026-12-22':{input:20,output:0}},
    data:{daily:{'2026-12-24':{Codex:{input:40,output:10},Antigravity:{input:10,output:0}}}}} as unknown as MetricSnapshot
  const report={turns:[{routeId:'codex',updatedAt:now,input:40},{routeId:'claude',updatedAt:now-86400000,input:200}]}
  const result=panelUsage(s,report as unknown as Parameters<typeof panelUsage>[1],now)
  expect(result.providers).toEqual([{name:'Codex',share:90},{name:'Antigravity',share:10}])
  expect(result.days.map(d=>d.value)).toEqual([0,0,0,0,20,0,100])
})

it('routes only current Clef results, using cached first sentences without reading history',()=>{
  const rows=new Map<string,SessionRow>()
  for (const [i,state] of ['completed','stopped','failed','completed','completed'].entries()) {
    rows.set(String(i),{session:String(i),turnId:'t'+i,run:'r',updatedAt:i+1,title:state,state,reused:i===4?true:undefined} as SessionRow)
  }
  const query=vi.fn()
  const feed=new GaugeFeed(rows,query,vi.fn(),()=>({turn:(id:string)=>id==='3'?{result:'保存成功。第二句。'}:undefined} as unknown as import('../../main/sessions').Sessions),vi.fn())
  feed.update({...sample(),agents:[]},false,100)
  const {finished}=feed.sections(false,100)
  expect(finished.map(r=>[r.state,r.result])).toEqual([['completed','保存成功。'],['failed',''],['stopped','']])
  expect(feed.route(finished[0].key)).toEqual({panel:'session',runId:'r',sessionId:'3',turnId:'t3'})
  expect(query).not.toHaveBeenCalled()
  feed.close()
})

it('reads only visible results of never-opened sessions once, including a failed read',async()=>{
  const rows=new Map<string,SessionRow>()
  for(let i=0;i<5;i++) rows.set(String(i),{session:String(i),turnId:'t'+i,updatedAt:i,
    state:i===0?'running':'completed',title:'任务'} as SessionRow)
  const read=vi.mocked(readTurnResult).mockClear().mockResolvedValueOnce('第一句。第二句。')
    .mockRejectedValueOnce(Error()).mockResolvedValueOnce('第三条。')
  const changed=vi.fn()
  const feed=new GaugeFeed(rows,vi.fn(),vi.fn(),()=>undefined,changed)
  const s={...sample(),agents:[]}
  feed.update(s,false,100)
  feed.sections(false,100,false)
  expect(read).not.toHaveBeenCalled()
  const results=()=>feed.sections(false,100,true).finished.map(r=>r.result)
  expect(results()).toEqual(['','',''])
  results()
  await Promise.resolve()
  expect(changed).toHaveBeenCalledTimes(2)
  expect(results()).toEqual(['第一句。','','第三条。'])
  feed.close()
  feed.update(s,false,200)
  expect(results()).toEqual(['第一句。','','第三条。'])
  expect(read.mock.calls).toEqual([['t4'],['t3'],['t2']])
  feed.close()
})

it('anchors both modes within the display',()=>{
  for (const x of [0,1324]) for (const y of [0,784]) {
    const b=panelLayout(area,{...dial,x,y},4,'live',empty).bounds
    expect(x ? b.x+b.width : b.x).toBe(x ? 1428 : 12)
    expect(y ? b.y+b.height : b.y).toBe(y ? 788 : 112)
  }
  const left={x:-860,y:24,width:860,height:540}
  expect(panelLayout(left,{...dial,x:-860,y:24},7,'live',empty)).toMatchObject({columns:4,bounds:{x:-860,y:136,width:860,height:428}})
})

it('orders pending first, ignores rate changes and holds results eight seconds and through hover',()=>{
  const rows=new Map<string,SessionRow>()
  const s={...sample(),agents:[],data:{}} as unknown as MetricSnapshot
  const feed=new GaugeFeed(rows,vi.fn(),vi.fn(),()=>undefined,vi.fn())
  const set=(id:string,startedAt:number,state:string)=>rows.set(id,{title:id,turnId:id,session:id,startedAt,state,provider:'codex'} as SessionRow)
  const titles=(now:number,hover=false)=>{
    feed.update(s,hover,now)
    return feed.cards(false,now).map(a=>a.title)
  }
  set('b',100,'running')
  set('a',10,'running')
  set('c',200,'waiting')
  expect(titles(500)).toEqual(['c','a','b'])
  s.agents=[{turnId:'b',session:'b',title:'b',rate:300,at:500,provider:'codex'}]
  expect(titles(600)).toEqual(['c','a','b'])
  set('a',10,'completed')
  set('b',100,'failed')
  expect(titles(700)).toHaveLength(3)
  expect(titles(8699)).toHaveLength(3)
  set('d',8500,'running')
  const pointer={x:400,y:200}
  const hovered=(detail:boolean)=>panelContains(panelLayout(area,dial,3,detail?'live':'info',empty).bounds,pointer)
  expect(titles(8700,hovered(true))).toEqual(['c','a','b'])
  expect(titles(8701,hovered(false))).toEqual(['c','d'])
  feed.close()
})

it('matches only the native hash and sends no identifiers, commands or markup to the panel as code',async()=>{
  const title='<img src=x onerror="alert(1)">'
  const session={nativeId:'native-id',title,driver:'claude',cwd:'/tmp',updatedAt:0,origin:'desktop',writer:null} as const
  const query=vi.fn(async()=>({kind:'history' as const,sessions:[session],next:null}))
  const watch=vi.fn()
  const feed=new GaugeFeed(new Map(),query,watch,()=>undefined,vi.fn())
  const s=sample()
  s.agents=['native-id','other'].map(id=>({sid:hash(id),provider:'',title:'Claude Desktop · 12345',rate:3,at:10}))
  feed.update(s,false,100)
  feed.select(0,2,true)
  await Promise.resolve()
  const cards=feed.cards(false,100)
  expect(cards[0]).toMatchObject({title,open:true})
  expect(cards[1]).toMatchObject({title:'Claude 桌面端',open:false})
  expect(JSON.stringify(cards)).not.toContain('native-id')
  expect(feed.route(cards[0].key)?.masterSessionId).toBe('native-id')
  expect(feed.route(cards[1].key)).toBeUndefined()
  expect(query).toHaveBeenCalledTimes(1)
  expect(watch).toHaveBeenCalledWith([])
  feed.close()
  expect(feed.route(cards[0].key)).toBeUndefined()
  expect(watch).toHaveBeenLastCalledWith(null)
})

const sessionData=()=>({
  turn:()=>({turnId:'t',sessionId:'s',progress:['running']}),turnDecisions:()=>[],turnBlocks:()=>[],
}) as unknown as import('../../main/sessions').Sessions

const command='ls **/*.ts `pwd` /tmp/attachments/id/demo.ts\n# [log](out.txt)'

it('uses engine approval and form payloads and passes the original request to the shared attachment renderer',async()=>{
  const path='/tmp/attachments/00000000-0000-0000-0000-000000000000/demo.png'
  const row={session:'s',turnId:'t',title:'检查布局',provider:'codex',state:'waiting',pending:1} as SessionRow
  const feed=new GaugeFeed(new Map([['s',row]]),vi.fn(),vi.fn(),sessionData,vi.fn())
  const s=sample()
  s.agents=[]
  const fields=['选择范围','选择分支'].map((label,i)=>({fieldId:String(i),label,type:'text',required:true}))
  const form={kind:'form',text:JSON.stringify(fields.map(f=>({id:f.fieldId,question:f.label}))),fields}
  const approval={kind:'approval' as const,text:JSON.stringify({tool:'commandExecution',input:{command,cwd:'~/Clef',reason:''}}),sessionApproval:false}
  for (const [prompt,text] of [[approval,command],[form,'选择范围 · 选择分支']] as const) {
    feed.notices=[{turnId:'t',decision:{state:{status:'pending'},prompt}} as DesktopNotice]
    feed.update(s,false,100)
    const {requests}=feed.sections(false,100)
    expect(requests[0].question).toBe(text)
    expect(feed.route(requests[0].key)).toMatchObject({sessionId:'s',turnId:'t'})
    expect(feed.cards(false,100)).toMatchObject([{phase:'waiting'}])
  }
  row.pending=0
  row.state='running'
  feed.update(s,false,100)
  vi.mocked(readInfo).mockResolvedValueOnce({turns:[{turnId:'t',input:coordination.zh+'\n检查布局\n附件 · '+path}]})
  feed.select(0,1,true)
  expect(feed.cards(false,100)[0].placeholder).toBe('正在读取…')
  await Promise.resolve()
  expect(feed.cards(false,100)[0].body).toMatchObject({info:{turns:[{input:coordination.zh+'\n检查布局\n附件 · '+path}]}})
  feed.select(0,0,true)
  vi.mocked(readInfo).mockRejectedValueOnce(Error())
  feed.select(0,1,true)
  await vi.waitFor(()=>expect(feed.cards(false,100)[0].placeholder).toBe('暂时读不到对话内容'))
  feed.close()
})

it('reuses the body across clock ticks and invalidates it for blocks, child rows and release',async()=>{
  const row={session:'s',turnId:'t',title:'检查',provider:'codex',state:'running',startedAt:1} as SessionRow
  const rows=new Map([['s',row]])
  const turn=sessionData().turn('s','t')
  let block={turnId:'t',text:'first',version:1}
  const sessions={turn:()=>turn,turnBlocks:()=>[block],turnDecisions:()=>[]} as unknown as Sessions
  const feed=new GaugeFeed(rows,vi.fn(),vi.fn(),()=>sessions,vi.fn())
  vi.mocked(readInfo).mockResolvedValueOnce({turns:[{turnId:'t',input:'检查'}]})
  feed.update({...sample(),agents:[]},false,100)
  feed.select(0,1,true)
  const loading=feed.cards(false,100)[0]
  await Promise.resolve()
  const sent=new Map<number,number>()
  const send=(now:number)=>cardUpdates(feed.cards(false,now),sent)[0]
  const first=send(100)
  expect(first.body).toBeDefined()
  expect(first.bodyRev).not.toBe(loading.bodyRev)
  const tick=send(1100)
  expect(tick.rev).not.toBe(first.rev)
  expect(tick.bodyRev).toBe(first.bodyRev)
  expect(tick.reuseBody).toBe(true)
  expect(tick.body).toBeUndefined()
  block={turnId:'t',text:'next',version:2}
  const updated=send(1100)
  expect(updated.bodyRev).not.toBe(tick.bodyRev)
  expect(updated.body).toMatchObject({messages:[block]})
  rows.set('child',{...row,session:'child',masterSessionId:'s'})
  const child=send(1100)
  expect(child.bodyRev).not.toBe(updated.bodyRev)
  expect(child.body?.children).toHaveLength(1)
  feed.select(0,0,true)
  const released=send(1100)
  expect(released.bodyRev).not.toBe(child.bodyRev)
  expect(released.reuseBody).toBeUndefined()
  expect(released.body).toBeUndefined()
  expect(sent.size).toBe(0)
  feed.close()
})

it('keeps shells across the strip and subscribes only to visible sessions',async()=>{
  const rows=new Map<string,SessionRow>()
  const watch=vi.fn(),stop=vi.fn()
  const feed=new GaugeFeed(rows,vi.fn(),watch,sessionData,vi.fn())
  const s={...sample(),agents:[]}
  for(let i=0;i<6;i++) rows.set(String(i),{session:String(i),turnId:String(i),state:'running',title:'任务',provider:'codex'} as SessionRow)
  vi.mocked(readInfo).mockClear().mockImplementation(async c=>({turns:[{turnId:'sessionId' in c?c.sessionId:''}]}))
  vi.mocked(activity).mockClear().mockReturnValue(stop)
  feed.update(s,false,100)
  const loaded=()=>feed.cards(false,100).map(c=>!!c.body)
  feed.select(0,4,true)
  await Promise.resolve()
  expect(loaded()).toEqual([true,true,true,true,false,false])
  feed.select(2,6,true)
  await Promise.resolve()
  expect(loaded()).toEqual([false,false,true,true,true,true])
  expect(stop).toHaveBeenCalledTimes(2)
  expect(watch).toHaveBeenLastCalledWith(['2','3','4','5'])
  expect(readInfo).toHaveBeenCalledTimes(6)
  feed.close()
  expect(stop).toHaveBeenCalledTimes(6)
  expect(watch).toHaveBeenLastCalledWith(null)
  vi.mocked(activity).mockReset()
})

it('omits a master waiting only for its active child even during hover',()=>{
  const parent={session:'p',turnId:'p',state:'running',title:'Parent'} as SessionRow
  const child={session:'c',turnId:'c',state:'running',masterSessionId:'p',title:'Child'} as SessionRow
  const feed=new GaugeFeed(new Map([['p',parent],['c',child]]),vi.fn(),vi.fn(),sessionData,vi.fn())
  const s={...sample(),agents:[]}
  expect(feed.update(s,false,100)).toBe(2)
  parent.activity='waitingForAgents'
  expect(feed.update(s,true,101)).toBe(1)
  expect(feed.cards(false,101)[0].title).toBe('Child')
  feed.close()
})

it('uses running labels and preserves structured steps for Clef and external cards',async()=>{
  const row={session:'s',turnId:'t',title:'检查',provider:'codex',state:'running',startedAt:1} as SessionRow
  const session={nativeId:'id',driver:'codex',title:'检查',cwd:'/tmp',updatedAt:0,origin:'tui',writer:null} as const
  const query=async(c:ProviderAdminCommand):Promise<AdminResult>=>c.kind==='history' ?
    {kind:'history',sessions:[session],next:null} :
    {kind:'detail',session,next:null,messages:[{role:'assistant',text:'',meta:{tools:[{name:'exec_command',summary:command,status:'done'}]}}],
      live:{active:true,tools:[{name:'exec_command',summary:command,status:'running'}]}}
  const feed=new GaugeFeed(new Map([['s',row]]),query,vi.fn(),sessionData,vi.fn())
  const s=sample()
  s.agents=[{sid:hash('id'),provider:'',title:'Codex',at:2,rate:0}]
  vi.mocked(activity).mockImplementation((_,id,_live,send)=>{
    send({steps:[{id,kind:'tool',title:command,command,status:'running'}],images:[],messages:[]})
    return vi.fn()
  })
  vi.mocked(readInfo).mockResolvedValueOnce({turns:[{turnId:'t',input:'检查'}]})
  feed.update(s,false,100)
  feed.select(0,2,true)
  await Promise.resolve()
  feed.select(0,2,true)
  await vi.waitFor(()=>expect(feed.cards(false,100).map(c=>c.progress)).toEqual(['正在运行命令','正在运行命令']))
  feed.select(0,2,true)
  await Promise.resolve()
  expect(feed.cards(false,100)).toMatchObject([
    {body:{activity:{steps:[{command}]}}},
    {body:{history:{messages:[{meta:{tools:[{summary:command}]}}]}}}
  ])
  feed.close()
  vi.mocked(activity).mockReset()
})

async function slowHistory(driver:'codex'|'claude'='codex') {
  vi.useFakeTimers()
  const session={nativeId:'long',title:'日志',driver,cwd:'/tmp',updatedAt:0,origin:'tui',writer:null} as const
  const page:AdminResult={kind:'detail',session,next:null,revision:'rev',messages:[{role:'assistant',text:'读取完成'}]}
  const pending=Promise.withResolvers<AdminResult>()
  const read=vi.fn(async():Promise<AdminResult>=>page).mockImplementationOnce(()=>pending.promise)
  const feed=new GaugeFeed(new Map(),async c=>c.kind==='history' ?
    {kind:'history',sessions:[session],next:null} : read(),vi.fn(),()=>undefined,vi.fn())
  onTestFinished(()=>{feed.close();vi.useRealTimers()})
  const s=sample()
  s.agents=[{sid:hash('long'),provider:'',title:driver==='claude'?'Claude Code':'Codex',at:1,rate:0}]
  feed.update(s,false,Date.now())
  const select=async(ms:number,full=true)=>{
    await vi.advanceTimersByTimeAsync(ms)
    feed.select(0,1,full)
    await vi.advanceTimersByTimeAsync(0)
    return feed.cards(false,Date.now())[0]
  }
  await select(0)
  await select(0)
  await vi.advanceTimersByTimeAsync(4200)
  return {select,read,pending,page}
}

it('releases an in-flight external detail on leaving live mode',async()=>{
  const {select,read,pending,page}=await slowHistory()
  const shell=await select(0,false)
  pending.resolve(page)
  expect(shell.body).toBeUndefined()
  expect((await select(0)).body).toMatchObject({history:{messages:[{text:'读取完成'}]}})
  expect(read).toHaveBeenCalledTimes(2)
})

it('refreshes five seconds after a slow first read and after the Claude cache expires',async()=>{
  const {select,read,pending,page}=await slowHistory('claude')
  pending.resolve(page)
  await select(0)
  await select(4999)
  expect(read).toHaveBeenCalledTimes(1)
  await select(1)
  expect(read).toHaveBeenCalledTimes(2)
  read.mockImplementationOnce(async()=>{vi.setSystemTime(Date.now()+4200);return page})
  await select(600000)
  await select(5000)
  expect(read).toHaveBeenCalledTimes(4)
})

it('retains cost-based backoff when the first history read fails',async()=>{
  const {select,read,pending}=await slowHistory()
  pending.reject(Error())
  await select(0)
  await select(41999)
  expect(read).toHaveBeenCalledTimes(1)
  await select(1)
  expect(read).toHaveBeenCalledTimes(2)
})

it('retries unseen histories, throttles incremental reads by cost and refreshes on completion',async()=>{
  vi.useFakeTimers()
  const session={nativeId:'id',title:'**日志**\n附件 · /tmp/attachments/id/file',driver:'agy',cwd:'/tmp',updatedAt:0,origin:'desktop',writer:null} as const
  const query=vi.fn(async(c:ProviderAdminCommand):Promise<AdminResult>=>{
    if(c.kind==='history') return {kind:'history',next:null,sessions:[session]}
    vi.setSystemTime(Date.now()+800)
    return {kind:'detail',session,next:null,revision:'rev',messages:[
      {role:'user',text:'检查记录\n附件 · /tmp/attachments/id/file'},
      {role:'user',text:'<environment_context>配置</environment_context>'},
      {role:'user',text:'<task-notification><summary>完成</summary></task-notification>'},
      {role:'assistant',text:'# **已完成**\n\n查看 [记录](file:///tmp/attachments/id/file) 和 `结果`。'}
    ],live:{active:true,focus:'**读取记录**'}}
  }).mockRejectedValueOnce(Error()).mockResolvedValueOnce({kind:'history',sessions:[],next:null})
  const feed=new GaugeFeed(new Map(),query,vi.fn(),()=>undefined,vi.fn())
  const s=sample(),sid=hash('id')
  s.agents=[{sid,provider:'',title:'Antigravity · 1',rate:0,at:1}]
  const tick=async(ms:number,full=true)=>{
    await vi.advanceTimersByTimeAsync(ms)
    feed.update(s,false,Date.now())
    feed.select(0,1,full)
    await vi.advanceTimersByTimeAsync(0)
    return feed.cards(false,Date.now())[0]
  }
  try {
    expect((await tick(0)).open).toBe(false)
    await tick(9999)
    expect(query).toHaveBeenCalledTimes(1)
    expect((await tick(1)).open).toBe(false)
    expect((await tick(10000)).open).toBe(true)
    expect(await tick(0)).toMatchObject({progress:'读取记录',body:expect.any(Object)})
    const card=await tick(4999,true)
    expect(card.title).toBe('日志')
    expect(card.body).toMatchObject({history:{messages:[
      {text:expect.stringContaining('检查记录')},{text:expect.stringContaining('task-notification')},
      {text:expect.stringContaining('# **已完成**')}]}})
    expect(query).toHaveBeenCalledTimes(4)
    await tick(1,true)
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({kind:'detail',revision:'rev'}))
    expect(query).toHaveBeenCalledTimes(5)
    await tick(7999,true)
    expect(query).toHaveBeenCalledTimes(5)
    await tick(1,true)
    expect(query).toHaveBeenCalledTimes(6)
    s.agents=[]
    s.data={...s.data,finished:[{sid,state:'completed'}]}
    await tick(1,true)
    await tick(1,true)
    expect(query).toHaveBeenCalledTimes(7)
  } finally {feed.close();vi.useRealTimers()}
})

it('formats model IDs for display without guessing unknown variants',()=>{
  expect(['gpt-6.3-astra','claude-opus-5-6','claude-haiku-5-5','claude-3-5-sonnet-20241022',
    'claude-sonnet-4-20250514','claude-fable-5-2','claude-opus-5-6[1m]','claude-private-5-6'].map(displayModel)).toEqual(
    ['GPT-6.3 Astra','Opus 5.6','Haiku 5.5','Sonnet 3.5','Sonnet 4','Fable 5.2','Opus 5.6 · 1M','claude-private-5-6'])
})

it('uses external master names and renders tool context and long reports separately from progress',async()=>{
  const session={nativeId:'external',driver:'claude',title:'',cwd:'/tmp',updatedAt:0,origin:'desktop',writer:null} as const
  const title='排查启动失败时的配置读取和工作目录，检查命令行与桌面端两种入口的模型配置、权限和运行环境是否保持一致'
  const report='# 回归报告\n\n已核对所有主题色。未发现异常。\n\n| 项目 | 结果 |\n| --- | --- |\n'+
    Array.from({length:70},(_,i)=>'| 对话状态 '+i+' | 检查通过 |').join('\n')
  let answer='A：成立。继续排查。'
  const query=async(c:ProviderAdminCommand):Promise<AdminResult>=>c.kind==='history' ?
    {kind:'history',sessions:[session],next:null} :
    {kind:'detail',session,next:null,messages:[{role:'user',text:'检查主题\n具体要求'},{role:'assistant',text:answer,
      meta:{tools:[{name:'mcp__desktop__inspect',summary:'com.clef.app',status:'done'}]}}]}
  const feed=new GaugeFeed(new Map(),query,vi.fn(),()=>undefined,vi.fn())
  const s=sample(),sid=hash('external')
  s.agents=[{sid,provider:'',title:'Claude Desktop · 33627',model:'claude-opus-5-6',at:2,rate:0}]
  const card=()=>feed.cards(false,100)[0]
  feed.masterTitles.set('external',title)
  feed.update(s,false,100)
  feed.select(0,1,true)
  await Promise.resolve()
  feed.select(0,1,true)
  await vi.waitFor(()=>expect(card()).toMatchObject({title,model:'Opus 5.6',progress:'正在输出回答'}))
  feed.chats={external:{name:'用户修改的名称'}}
  expect(card().title).toBe('用户修改的名称')
  feed.chats={}
  feed.masterTitles.clear()
  expect(card().title).toBe('检查主题')
  feed.select(0,1,true)
  expect(card().body).toMatchObject({history:{messages:[{}, {meta:{tools:[{summary:'com.clef.app'}]}}]}})
  expect(card().progress).toBe('正在输出回答')
  answer=report
  s.agents=[]
  s.data={...s.data,finished:[{sid,state:'completed'}]}
  feed.update(s,false,100)
  feed.select(0,1,true)
  await vi.waitFor(()=>expect(card().body).toMatchObject({history:{messages:[{}, {text:report}]}}))
  feed.close()
})

it('keeps requests and completed reviews independent of the live Sessions subscription through hover',async()=>{
  const sessions=new Sessions({} as never,vi.fn())
  const rows=new Map<string,SessionRow>()
  for(const [id,state] of [['a','running'],['b','running'],['merge','completed'],['approval','waiting'],['question','waiting']]){
    rows.set(id,{session:id,title:id,turnId:id,state,provider:'codex',pending:state==='running'?0:1,
      merge:id==='merge'?'ready':'unavailable'} as SessionRow)
  }
  const notices=['merge','approval','question'].map(turnId=>({turnId,decision:{
    requestId:turnId,turnId,state:{status:'pending'},prompt:{kind:turnId==='merge'?'worktree':turnId,text:'确认操作'},
    impact:JSON.stringify({text:'说明',preview:{}}),requestedAt:0}} as DesktopNotice))
  const watched:string[][]=[]
  Object.assign(sessions,{connected:true,link:{send:({body}:any)=>{
    if(body.kind!=='subscribe')return
    const id=body.cursor.stream.slice(8)
    const decision=notices.find(n=>n.turnId===id)?.decision
    queueMicrotask(()=>sessions['receive']({type:'snapshot',subscriptionId:body.subscriptionId,
      watermark:{...body.cursor,generation:1,seq:1},items:decision?[{item:{kind:'decision',value:decision}}]:[]} as never))
  }}})
  sessions.watchSessions(['merge','approval','question'])
  await Promise.resolve()
  expect(sessions.turnDecisions('merge','merge')).toHaveLength(1)
  const feed=new GaugeFeed(rows,vi.fn(),ids=>{
    sessions.watchSessions(ids)
    if(ids)watched.push(ids)
  },()=>sessions,vi.fn())
  const s=sample()
  s.agents=[]
  feed.notices=notices
  vi.mocked(readInfo).mockResolvedValue({turns:[]})
  for(let i=0;i<12;i++){
    const count=feed.update(s,i%2===1,1000*i)
    const {requests,finished}=feed.sections(false,i*1000)
    const layout=panelLayout(area,dial,count,'live',empty)
    feed.select(0,layout.columns,true)
    await Promise.resolve()
    expect([count,layout.columns,requests.length]).toEqual([4,4,2])
    expect(requests.map(r=>r.impact)).toEqual(['',''])
    expect(finished.map(r=>r.title)).toEqual(['merge'])
    expect(watched).toEqual([['approval','question','a','b']])
  }
  expect(sessions.turnDecisions('merge','merge')).toEqual([])
  feed.notices=[]
  sessions.show('approval')
  await Promise.resolve()
  feed.update(s,false,13000)
  expect(feed.sections(false,13000).requests).toHaveLength(0)
  feed.close()
})
