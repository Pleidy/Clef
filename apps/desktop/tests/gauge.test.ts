import { expect, it, vi } from 'vitest'
import { GaugeFeed } from '../src/main/gauge-feed'
import { hash } from '../src/main/metrics-index'
import { activity } from '../src/main/task-activity'
import { readInfo } from '../src/main/task-ipc'
import { panelContains, panelLayout, gaugeBounds, gaugeModel, gaugeSize } from '../src/main/gauge-model'
import { defaults, mergeSettings } from '../src/main/source-defaults'
import { quotaKey } from '../src/metric-sources'
import { displayModel, coordination, type MetricSnapshot, type SessionRow } from '../src/ports'
import type { AdminResult, DesktopNotice, ProviderAdminCommand } from '@clef/contracts'

vi.mock('../src/main/task-activity',()=>({activity:vi.fn(()=>vi.fn())}))
vi.mock('../src/main/task-ipc',()=>({readInfo:vi.fn()}))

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
  expect(mergeSettings('/test', {floating:true}).gaugeDetail).toBe(false)
  expect(mergeSettings('/test', {gaugeDetail:true}).gaugeDetail).toBe(true)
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

const area={x:0,y:0,width:1440,height:900}
const dial={x:1296,y:750,width:116,height:116}
it('sizes both modes from the visible count and clamps the last page',()=>{
  for (const [n,width,height] of [[0,420,134],[1,444,644],[2,782,604],[3,1102,604],[4,1310,604],[7,1310,604]]) {
    expect(panelLayout(area,dial,n,false,0).bounds).toMatchObject({width:n?500:420,height:134+72*n})
    expect(panelLayout(area,dial,n,true,0)).toMatchObject({bounds:{width,height},columns:Math.min(4,n),end:Math.min(4,n)})
  }
  expect(panelLayout(area,dial,7,true,1)).toMatchObject({start:4,end:7})
  expect(panelLayout(area,dial,4,true,1)).toMatchObject({start:0,end:4})
})

it('fits four corners and reduces the number of columns before shrinking the body',()=>{
  for (const x of [0,1324]) for (const y of [0,784]) {
    const b=panelLayout(area,{...dial,x,y},4,true,0).bounds
    expect(x ? b.x+b.width : b.x).toBe(x ? 1428 : 12)
    expect(y ? b.y+b.height : b.y).toBe(y ? 788 : 112)
  }
  const left={x:-860,y:24,width:860,height:540}
  expect(panelLayout(left,{...dial,x:-860,y:24},7,true,2)).toMatchObject({columns:2,start:4,end:6,bounds:{x:-848,y:136,width:782,height:428}})
  expect(panelLayout({...left,width:400},{...dial,x:-860,y:24},4,true,0).bounds.width).toBe(388)
})

it('orders pending first, ignores rate changes and holds results eight seconds and through hover',()=>{
  const rows=new Map<string,SessionRow>()
  const s={...sample(),agents:[],data:{}} as unknown as MetricSnapshot
  const feed=new GaugeFeed(rows,vi.fn(),vi.fn(),()=>undefined,vi.fn())
  const set=(id:string,startedAt:number,state:string)=>rows.set(id,{title:id,turnId:id,session:id,startedAt,state,provider:'codex'} as SessionRow)
  const titles=(now:number,hover=false)=>{
    const count=feed.update(s,hover,now)
    feed.select(0,count,false)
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
  const hovered=(detail:boolean)=>panelContains(panelLayout(area,dial,3,detail,0).bounds,pointer)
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
  feed.select(0,2,false)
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

const command='ls **/*.ts `pwd` /tmp/attachments/id/demo.ts\n# [log](out.txt)'

it('uses engine approval and form payloads and displays the delegated request without local attachments',async()=>{
  const path='/tmp/attachments/00000000-0000-0000-0000-000000000000/demo.png'
  const row={session:'s',turnId:'t',title:'检查布局',provider:'codex',state:'waiting',pending:1} as SessionRow
  const feed=new GaugeFeed(new Map([['s',row]]),vi.fn(),vi.fn(),()=>undefined,vi.fn())
  const s=sample()
  s.agents=[]
  const fields=['选择范围','选择分支'].map((label,i)=>({fieldId:String(i),label,type:'text',required:true}))
  const form={kind:'form',text:JSON.stringify(fields.map(f=>({id:f.fieldId,question:f.label}))),fields}
  const approval={kind:'approval' as const,text:JSON.stringify({tool:'commandExecution',input:{command,cwd:'~/Clef',reason:''}}),sessionApproval:false}
  for (const [prompt,text] of [[approval,command],[form,'选择范围 · 选择分支']] as const) {
    feed.notices=[{turnId:'t',decision:{state:{status:'pending'},prompt}} as DesktopNotice]
    feed.update(s,false,100)
    feed.select(0,1,false)
    expect(feed.cards(false,100)[0].progress).toBe(text)
  }
  vi.mocked(readInfo).mockResolvedValueOnce({turns:[{turnId:'t',input:coordination.zh+'\n检查布局\n附件 · '+path}]})
  feed.select(0,1,true)
  expect(feed.cards(false,100)[0].answer).toBe('正在读取…')
  await Promise.resolve()
  expect(feed.cards(false,100)[0]).toMatchObject({user:'检查布局',note:'选择范围 · 选择分支'})
  feed.notices[0].decision!.prompt=approval
  expect(feed.cards(false,100)[0].note).toBe(command)
  feed.select(0,1,false)
  vi.mocked(readInfo).mockRejectedValueOnce(Error())
  feed.select(0,1,true)
  await vi.waitFor(()=>expect(feed.cards(false,100)[0].answer).toBe('暂时读不到对话内容'))
  feed.close()
})

it('reads only visible brief activities, at most eight, without subscribing to or fetching the conversation',()=>{
  const rows=new Map<string,SessionRow>()
  const watch=vi.fn()
  const feed=new GaugeFeed(rows,vi.fn(),watch,()=>undefined,vi.fn())
  const s=sample()
  s.agents=[]
  for(let i=0;i<10;i++) rows.set(String(i),{session:String(i),turnId:String(i),state:'running',title:'任务',provider:'codex'} as SessionRow)
  const stop=vi.fn()
  vi.mocked(readInfo).mockClear()
  vi.mocked(activity).mockClear().mockImplementation((_,id,_live,send)=>{
    send({steps:[{id,kind:'tool',title:'pnpm test',command:'pnpm test',status:'running'},
      {id:'plan',kind:'plan',title:'计划',status:'success',current:id==='0'?'**核对布局**':undefined}],images:[],messages:[]})
    return stop
  })
  feed.update(s,false,100)
  feed.select(0,10,false)
  expect(activity).toHaveBeenCalledTimes(8)
  expect(feed.cards(false,100).slice(0,2).map(c=>c.progress)).toEqual(['核对布局','pnpm test'])
  feed.select(7,10,false)
  expect(stop).toHaveBeenCalledTimes(7)
  expect(activity).toHaveBeenCalledTimes(10)
  expect(watch).toHaveBeenCalledWith([])
  expect(readInfo).not.toHaveBeenCalled()
  feed.close()
  expect(stop).toHaveBeenCalledTimes(10)
  vi.mocked(activity).mockReset()
})

it('keeps running commands verbatim in brief progress, steps and details for Clef and external sessions',async()=>{
  const row={session:'s',turnId:'t',title:'检查',provider:'codex',state:'running'} as SessionRow
  const session={nativeId:'id',driver:'codex',title:'检查',cwd:'/tmp',updatedAt:0,origin:'tui',writer:null} as const
  const query=async(c:ProviderAdminCommand):Promise<AdminResult>=>c.kind==='history' ?
    {kind:'history',sessions:[session],next:null} :
    {kind:'detail',session,next:null,messages:[{role:'assistant',text:'',meta:{tools:[{name:'exec_command',summary:command,status:'done'}]}}],
      live:{active:true,tools:[{name:'exec_command',summary:command,status:'running'}]}}
  const feed=new GaugeFeed(new Map([['s',row]]),query,vi.fn(),()=>undefined,vi.fn())
  const s=sample()
  s.agents=[{sid:hash('id'),provider:'',title:'Codex',at:2,rate:0}]
  vi.mocked(activity).mockImplementation((_,id,_live,send)=>{
    send({steps:[{id,kind:'tool',title:command,command,status:'running'}],images:[],messages:[]})
    return vi.fn()
  })
  vi.mocked(readInfo).mockResolvedValueOnce({turns:[{turnId:'t',input:'检查'}]})
  feed.update(s,false,100)
  feed.select(0,2,false)
  await Promise.resolve()
  feed.select(0,2,false)
  await vi.waitFor(()=>expect(feed.cards(false,100).map(c=>c.progress)).toEqual([command,command]))
  feed.select(0,2,true)
  for (const card of feed.cards(false,100)) {
    expect(card.note).toBe(command)
    expect(card.steps[0].title).toBe(card.source.startsWith('Clef')?'运行了 '+command:command)
  }
  feed.close()
  vi.mocked(activity).mockReset()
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
  const tick=async(ms:number,full=false)=>{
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
    expect(await tick(0)).toMatchObject({progress:'读取记录',answer:'',user:''})
    const card=await tick(7999,true)
    expect(card).toMatchObject({title:'日志',user:'检查记录',answer:'已完成\n\n查看 记录 和 结果。'})
    expect(JSON.stringify(card)).not.toContain('/attachments/')
    expect(query).toHaveBeenCalledTimes(4)
    await tick(1,true)
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({kind:'detail',revision:'rev'}))
    expect(query).toHaveBeenCalledTimes(5)
    s.agents=[]
    s.data={...s.data,finished:[{sid,state:'completed'}]}
    await tick(1,true)
    await tick(1,true)
    expect(query).toHaveBeenCalledTimes(6)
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
  feed.select(0,1,false)
  await Promise.resolve()
  feed.select(0,1,false)
  await vi.waitFor(()=>expect(card()).toMatchObject({title,model:'Opus 5.6',progress:'正在输出回答'}))
  feed.chats={external:{name:'用户修改的名称'}}
  expect(card().title).toBe('用户修改的名称')
  feed.chats={}
  feed.masterTitles.clear()
  expect(card().title).toBe('检查主题')
  feed.select(0,1,true)
  expect(card().steps[0].title).toBe('使用了 desktop · inspect com.clef.app')
  expect(card().progress).toBe('正在输出回答')
  answer=report
  s.agents=[]
  s.data={...s.data,finished:[{sid,state:'completed'}]}
  feed.update(s,false,100)
  feed.select(0,1,true)
  await vi.waitFor(()=>expect(card().note).toBe('已核对所有主题色。'))
  expect(card().answer).toContain('对话状态 69 · 检查通过')
  expect(card().answer).not.toMatch(/\||---/)
  feed.close()
})
