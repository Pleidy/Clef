import { expect, it } from 'vitest'
import type { MessageBlock, PhoneActivity } from '@clef/contracts'
import { exceedsLines, bodyTurns, turnSummary, currentStep, compactLine, detailGroups, withEarlierSteps, attachProcesses, externalTurn, nativeTurn, sessionTurns, streamingTurn, failureReason, numberedAnswer, primaryAction, sendMode, questionText, replyContext, splitTurn, timeDivider } from '../src/conversation'
import { Timeline } from '../src/timeline'
import { prependProcess } from '../src/reading'

const question = { options: ['蓝色', '绿色'] }
const group = { id: 'q', items: [question] }
const activity: PhoneActivity = { type: 'phone.activity', turnId: 't', subscriptionId: 's', assets: [], steps: [], questions: [group] }
function history() {
  const h = new Timeline('host', 's')
  h.rows.set('t', { id: 't', kind: 'state', cursor: h.cursor, revision: 1 })
  h.activity.set('t', activity)
  return h
}

it('only offers the last question and consumes it on any subsequent user turn', () => {
  const h = history()
  h.activity.set('t', { ...activity, questions: [{ ...group, id: 'first' }, group] })
  h.item('steers/t', JSON.stringify([{ messageId: 's1', prompt: '其他', afterMessageId: 'first' }]))
  expect(replyContext(h).pending?.group).toEqual(group)
  h.rows.set('next', { id: 'next', kind: 'state', cursor: h.cursor, revision: 2, text: '其他' })
  expect(replyContext(h).pending).toBeUndefined()
  expect(replyContext(h).bubbles.size).toBe(0)
})

it('uses the same options for a steer after an answer and rebuilds labels from history', () => {
  const h = history()
  h.rows.set('next', { id: 'next', kind: 'state', cursor: h.cursor, revision: 2, text: '蓝色' })
  h.item('steers/next', JSON.stringify([{ messageId: 's1', prompt: '绿色', afterMessageId: 'm' }]))
  const { pending, recent, bubbles } = replyContext(h)
  expect(pending).toBeUndefined()
  expect(numberedAnswer('2', recent)).toBe('绿色')
  expect([...bubbles]).toEqual([['next', '1 · 蓝色'], ['s1', '2 · 绿色']])
  h.rows.set('later', { id: 'later', kind: 'state', cursor: h.cursor, revision: 3, text: '绿色' })
  expect(replyContext(h).recent).toBeUndefined()
  expect(replyContext(h).bubbles.has('later')).toBe(false)
})

it('handles free-form steers after the question or a later message', () => {
  for (const position of [{ afterMessageId: 'q' }, { afterMessageId: 'm', afterQuestionId: 'q' }]) {
    const h = history()
    h.steers.set('t', [{ messageId: 's', prompt: '蓝色!', ...position }])
    const result = replyContext(h)
    expect(result.pending).toBeUndefined()
    expect(result.bubbles.size).toBe(0)
    expect(result.recent).toEqual(group)
  }
})

it('uses a title or the last non-empty paragraph and converts only exact single-question numbers', () => {
  expect(questionText({ ...question, title: '标题' }, '正文')).toBe('标题')
  expect(questionText(question, '说明\n\n第一行\n第二行\n\n ')).toBe('第一行\n第二行')
  expect(questionText(question, '字'.repeat(121))).toBe('字'.repeat(120))
  for (const input of ['1', '1.', '１']) expect(numberedAnswer(input, group)).toBe('蓝色')
  for (const input of ['0', '3', '1 蓝色', '1.2']) expect(numberedAnswer(input, group)).toBe(input)
  expect(numberedAnswer('1', { ...group, items: [question, question] })).toBe('1')
  expect(numberedAnswer('1')).toBe('1')
})

it('splits live blocks and archived text identically, placing unpositioned steers first', () => {
  const blocks = ['第一段', '后续'].map((text, i): MessageBlock => ({
    turnId: 't', sessionId: 's', kind: 'text', messageId: 'm' + i, blockId: 'text', text, version: 1, mode: 'final',
  }))
  const old = { messageId: 'u', prompt: '补充' }
  const message = { messageId: 'v', prompt: '插话', afterMessageId: 'm0' }
  const separated = [{ kind: 'answer', text: '第一段\n\n后续' }]
  expect(splitTurn('', [], blocks)).toEqual(separated)
  expect(splitTurn('第一段后续', [], [], [3])).toEqual(separated)
  const live = splitTurn('', [old, message], blocks)
  expect(live).toEqual([{ kind: 'steer', message: old }, { kind: 'answer', text: '第一段' },
    { kind: 'steer', message }, { kind: 'answer', text: '后续' }])
  expect(splitTurn('第一段后续', [old, { ...message, offset: 3 }])).toMatchObject(live)
})

it('shows the first time, ten minute gaps and local date changes', () => {
  const at = new Date(2026, 1, 2, 0, 1).getTime()
  expect(timeDivider(at, undefined, at)).toBe('00:01')
  expect(timeDivider(at + 599999, at, at)).toBeUndefined()
  expect(timeDivider(at + 600000, at, at)).toBe('00:11')
  expect(timeDivider(at, at - 120000, at)).toBe('00:01')
  expect(timeDivider(at, undefined, at + 86400000)).toBe('昨天 00:01')
  expect(timeDivider(at, undefined, at + 172800000)).toBe('2月2日 00:01')
  expect(timeDivider(at, undefined, new Date(2027, 0, 1).getTime())).toBe('2026年2月2日 00:01')
})

it('matches an unpositioned exact option and restores only a missing question heading', () => {
  const h = history()
  h.activity.set('t', { ...activity, questions: [{ id: 'q', items: [{ ...question, title: '哪种颜色？' }] }] })
  h.steers.set('t', [{ messageId: 'u', prompt: '其他' }])
  expect(replyContext(h).pending).toBeDefined()
  h.steers.set('t', [{ messageId: 'u', prompt: '绿色' }])
  const context = replyContext(h)
  expect(context.pending).toBeUndefined()
  expect(context.bubbles.get('u')).toBe('2 · 绿色')
  expect(context.headings.get('u')).toBe('哪种颜色？')
  h.rows.set('outcome/t', { kind: 'result', state: 'completion', cursor: h.cursor, revision: 2, id: 'outcome/t', text: '哪种颜色？' })
  expect(replyContext(h).headings.size).toBe(0)
})

it('uses one main action for blank, ready, running and stopping states', () => {
  expect(primaryAction(false, false, false)).toBe('disabled')
  expect(primaryAction(false, true, false)).toBe('send')
  expect(primaryAction(true, false, false)).toBe('stop')
  expect(primaryAction(true, true, false)).toBe('queue')
  expect(primaryAction(true, false, true)).toBe('stopping')
  expect(primaryAction(true, true, true)).toBe('stopping')
})

it('defaults both typed answers and option taps to steering only for a pending question with steering available', () => {
  expect(sendMode(true, true)).toBe('steer')
  expect(sendMode(true, false)).toBe('queue')
  expect(sendMode(false, true)).toBe('queue')
})

it('merges earlier steps by ID and keeps them when the live window moves',()=>{
  const h=history()
  const step=(id:string)=>({id,title:'运行命令',state:'done'})
  h.updateActivity({...activity,stepCount:3,omittedSteps:2,steps:[step('c')]})
  expect(h.activity.get('t')!.stepCount).toBe(3)
  h.item('steps/t',JSON.stringify([step('a'),step('b')]))
  h.updateActivity({...activity,stepCount:4,omittedSteps:2,steps:[step('c'),step('d')]})
  expect(h.activity.get('t')).toMatchObject({omittedSteps:0,steps:['a','b','c','d'].map(step)})
})

it('explains API failures and gives the computer-side action',()=>{
  expect(failureReason('API error 429')).toContain('在电脑上重试')
  expect(failureReason('authentication_failed')).toContain('登录')
  expect(failureReason('billing_error')).toContain('额度')
})

it('shows confirmed steers missing from a live process without renumbering details or duplicating later echoes',()=>{
  const h=history()
  const a={messageId:'a',text:'正在检查',counts:[{category:'command',count:7,failed:1}]}
  const b={messageId:'b',text:'可以试',counts:[]}
  const frame={type:'phone.item' as const,subscriptionId:'n',ref:'process/t'}
  h.processItem({...frame,text:JSON.stringify({segments:[a,b],finalStart:1,collapsible:false})})
  h.item('steers/t',JSON.stringify(['s1','s2'].map(messageId=>({messageId,prompt:messageId,afterMessageId:'a'}))))
  const turn=sessionTurns(h)[0]
  expect(turn.segments).toMatchObject([{ref:'segment/0/t'},{exchange:{prompt:'s1'}},{exchange:{prompt:'s2'}},{ref:'segment/1/t'}])
  expect(turn.result).toEqual(['可以试'])
  h.processItem({...frame,text:JSON.stringify({from:1,segments:[{steerId:'s1',counts:[]},b],finalStart:2,collapsible:false})})
  const live=streamingTurn(h,turn)
  expect(live.segments.map(s=>s.steerId ?? s.messageId)).toEqual(['a','s1','s2','b'])
  expect(live.finalStart).toBe(2)
  expect(h.processes.get('t')?.segments).toHaveLength(3)
})

it('keeps message offsets and steers stable across live updates and the final archived answer',()=>{
  const h=history()
  h.queue=[{messageId:'q',prompt:'下一轮',steer:false}]
  h.steers.set('t',[{messageId:'s',prompt:'插话'}])
  const frame={type:'phone.item' as const,subscriptionId:'n',ref:'process/t'}
  const segment={messageId:'m',counts:[]}
  h.processItem({...frame,text:JSON.stringify({segments:[segment],finalStart:0,collapsible:false})})
  h.append({sessionId:'s',turnId:'t',kind:'text',messageId:'m',blockId:'b',version:1,mode:'final',text:'核查结果'})
  h.processItem({...frame,text:JSON.stringify({from:1,segments:[{steerId:'s',counts:[]},{...segment,start:2}],finalStart:2,collapsible:false})})
  const turns=sessionTurns(h)
  expect(turns[0].segments).toMatchObject([{text:'核查'},{exchange:{prompt:'插话'}},{text:'结果'}])
  expect(turns[1]).toMatchObject({id:'q',status:'queued',user:'下一轮'})
  h.processItem({...frame,text:JSON.stringify({segments:[{...segment,text:'核查'},{counts:[],steerId:'s'},
    {counts:[],text:'结果'},{counts:[],text:'要点'}],finalStart:2,collapsible:true})})
  h.blocks.clear()
  h.rows.set('o',{kind:'result',id:'o',state:'completion',cursor:h.cursor,revision:2,text:'要点'})
  expect(sessionTurns(h)[0]).toMatchObject({result:['结果','要点'],collapsible:true})
})

it('uses the full recorded overview while loading older process steps and preserves their images',async()=>{
  const source:import('@clef/contracts').ExternalTurn={number:8,status:'completed',user:'请检查',answer:'结果',
    files:[],operations:1,fileCount:0,omittedOperations:1,omittedFiles:0,omittedProcess:2,processCount:3,
    process:[{kind:'commentary',text:'结论'}]}
  const overview={segments:[{messageId:'0',text:'核查',images:['i'],counts:[{category:'read' as const,count:1,failed:0}]},
    {messageId:'2',text:'结论',counts:[]},{messageId:'3',text:'结果',counts:[]}],finalStart:1,collapsible:true}
  attachProcesses([source],{processes:{8:overview}})
  expect(externalTurn(source).result).toEqual(['结论','结果'])
  const earlier:typeof source={...source,process:[{kind:'commentary',text:'核查'},
    {kind:'tool',tool:{name:'Read',status:'done',summary:'a.png'}}]}
  attachProcesses([earlier],{pictures:{8:{1:['i']}}})
  const pages:number[]=[]
  const shown:number[]=[]
  const {turn:joined}=await withEarlierSteps(source,[0],async(number,before)=>{
    pages.push(before)
    expect(number).toBe(8)
    return {turns:[{...earlier,process:[earlier.process[before-1]]}],next:before-1}
  },rows=>{shown.push(rows.length);return true})
  expect(shown).toEqual([0,1])
  expect(pages).toEqual([2])
  expect(joined).toEqual(prependProcess(source,earlier.process.slice(1),1))
  const turn=externalTurn(joined)
  expect(externalTurn(joined)).toBe(turn)
  await withEarlierSteps(joined,[0],async()=>{throw Error('已齐全，不应再读')},rows=>{
    expect(rows.map(r=>r.value)).toEqual(['a.png'])
    return true
  })
  expect(turn.segments[0].steps).toMatchObject([{images:['i'],category:'read'}])
  expect(turn.result).toEqual(['结论','结果'])
})

it('builds the same process and final result shape for native child lines',()=>{
  const h=history()
  for(const [id,kind,text] of [['a/0','prompt','检查'],['b/0','step','运行命令 · 完成'],
    ['c/0','text','第一'],['c/8000','text','句'],['d/0','text','第二句']] as const){
    h.child({type:'phone.child',turnId:'t',childId:'c',subscriptionId:'n',title:'任务',state:'completed',line:{id,kind,text}})
  }
  const turn=nativeTurn([...h.children.values()][0])
  expect(turn).toMatchObject({user:'检查',result:['第一句','第二句'],collapsible:true,finalStart:1})
  expect(turn.segments[0].counts).toEqual([{category:'command',count:1,failed:0}])
})

it('retains summaries on resume, requests only asset rebinding and replays unfinished turns',()=>{
  const h=history()
  h.cursor.seq=5
  h.rows.set('t',{...h.rows.get('t')!,text:'检查',cursor:{...h.cursor,seq:4}})
  h.activity.set('old',{...activity,endedAt:1})
  h.child({type:'phone.child',turnId:'old',childId:'c',subscriptionId:'s',title:'任务',state:'completed'})
  h.activity.set('image',{...activity,endedAt:1,assets:[{id:'one',name:'photo.png',size:2,input:false}]})
  h.processes.set('old',{segments:[],finalStart:0,collapsible:false})
  h.startSubscription(true)
  expect(h.refreshAssets()).toEqual(['image'])
  expect(h.processes.has('old')).toBe(true)
  expect(h.resumeCursor().seq).toBe(3)
  const frame={type:'phone.item' as const,subscriptionId:'s',ref:'process/t'}
  h.processItem({...frame,text:JSON.stringify({from:1,segments:[]})})
  expect(h.processes.has('t')).toBe(false)
  h.processItem({...frame,text:JSON.stringify({segments:[0,0,2].map(start=>({counts:[],start,messageId:'m'})),finalStart:2,collapsible:false})})
  h.append({sessionId:'s',turnId:'t',kind:'text',messageId:'m',blockId:'b',version:1,mode:'final',text:'核对结果'})
  expect(h.process('t')?.segments.map(s=>s.text)).toEqual([undefined,'核对','结果'])
})

it('merges notes, protects impact categories and reserves the gallery width without ellipses',()=>{
  const counts=[{category:'command' as const,count:1,failed:0}]
  expect([...detailGroups([{counts:[],plan:true},{counts},{counts:[],thinking:true}])]).toEqual([[1,[0,1,2]]])
  const items=[{category:'command',text:'已运行 5 个命令（1 个失败）'},{category:'read',text:'已读取 2 个文件'},
    {category:'delete',text:'已删除 1 项'},{category:'push',text:'已推送 1 次'}]
  expect(compactLine(items,7,358,1)).toEqual({text:'已删除 1 项，已推送 1 次',visible:3,extra:4,lines:1})
  expect(compactLine(items,2,259,1)).toMatchObject({visible:1,extra:0})
  expect(compactLine(items,7,358,1.25).lines).toBe(2)
})

it('reuses completed turns and recomputes only the streaming turn',()=>{
  const h=history()
  h.rows.set('live',{id:'live',kind:'state',cursor:h.cursor,revision:2})
  const before=sessionTurns(h)
  h.append({sessionId:'s',turnId:'live',kind:'text',messageId:'m',blockId:'b',version:1,mode:'delta',text:'核对'})
  const live=streamingTurn(h,before[1])
  const after=sessionTurns(h)
  expect(live.segments).toEqual(after[1].segments)
  expect(live.segments.at(-1)?.text).toBe('核对')
  expect(after[0]).toBe(before[0])
  expect(after[1]).not.toBe(before[1])
})

it('shows current external steps immediately and stops paging when that segment is complete',async()=>{
  const command={kind:'tool',tool:{name:'exec_command',status:'done',summary:'pwd'}} as const
  const source:import('@clef/contracts').ExternalTurn={number:1,status:'completed',answer:'结果',
    files:[],operations:3,fileCount:0,omittedOperations:2,omittedFiles:0,omittedProcess:4,processCount:5,process:[command]}
  const counts=[{category:'command' as const,count:1,failed:0}]
  attachProcesses([source],{processes:{1:{segments:[
    {messageId:'0',text:'检查',counts},{messageId:'2',text:'核对',counts:[{...counts[0],count:2}]},{messageId:'5',text:'结果',counts:[]}
  ],collapsible:true,finalStart:2}}})
  const actions:string[]=[]
  await withEarlierSteps(source,[1],async(_,before)=>{
    actions.push('read '+before)
    return {turns:[{...source,process:[command]}],next:before-1}
  },steps=>{actions.push(steps.map(s=>s.id).join(','));return true})
  expect(actions).toEqual(['4','read 4','3,4'])
})

it('uses the last started step from v32, or the active step from v31 without an intro',()=>{
  const steps=[{title:'scan',status:'in_progress' as const},{title:'review',status:'in_progress' as const}]
  const source:import('@clef/contracts').ExternalTurn={number:0,status:'running',files:[],operations:0,fileCount:0,
    omittedOperations:0,omittedFiles:0,omittedProcess:0,processCount:1,process:[{kind:'steps',steps,current:0,intro:'scan'}]}
  const plan=externalTurn(source).checklist
  expect(plan?.intro).toBe('scan')
  expect(currentStep(plan)).toBe(0)
  const old=externalTurn({...source,process:[{kind:'steps',steps:[{title:'one',status:'done'},steps[1]]}]})
  expect(old.checklist?.intro).toBeUndefined()
  expect(currentStep(old.checklist)).toBe(1)
  expect(currentStep({steps:[{title:'one',status:'pending'}]})).toBe(-1)
})

it('updates the checklist without replacing earlier message segments and clears it on removal',()=>{
  const h=history()
  const frame={type:'phone.item' as const,subscriptionId:'n',ref:'process/t'}
  const checklist={steps:[{title:'read',status:'in_progress'}]}
  h.processItem({...frame,text:JSON.stringify({segments:[{text:'begin',counts:[]}],finalStart:0,collapsible:false})})
  const before=sessionTurns(h)[0]
  for(const next of [checklist,undefined]){
    h.processItem({...frame,text:JSON.stringify({from:1,segments:[],finalStart:0,collapsible:false,checklist:next})})
    const turn=sessionTurns(h)[0]
    expect(turn.checklist).toEqual(next)
    expect(turn.segments).toEqual(before.segments)
  }
})

it('fills truncated Clef segments once and restores external exchanges outside the step page',()=>{
  const h=history()
  const frame={type:'phone.item' as const,subscriptionId:'n',ref:'process/t'}
  const part={messageId:'m',counts:[],text:'节',truncated:true}
  expect(h.processItem({...frame,text:JSON.stringify({segments:[part],finalStart:0,collapsible:false})})).toEqual(['body/0/t'])
  h.item('body/0/t','完整内容')
  expect(h.processItem({...frame,text:JSON.stringify({from:1,segments:[],finalStart:0,collapsible:false})})).toEqual([])
  expect(h.process('t')?.segments[0]).toMatchObject({text:'完整内容',truncated:false})
  const turn:import('@clef/contracts').ExternalTurn={number:2,status:'completed',user:'短',answer:'短',processCount:1,
    files:[],operations:0,fileCount:0,omittedOperations:0,omittedFiles:0,omittedProcess:1,process:[]}
  attachProcesses([turn],{bodies:{2:{user:'完整问题',answer:'完整回答',exchanges:{0:{kind:'steer',text:'补充'}}}},
    processes:{2:{segments:[{steerId:'0',counts:[]},{messageId:'1',text:'完整回答',counts:[]}],finalStart:1,collapsible:false}}})
  expect(turn.user).toBe('完整问题')
  expect(externalTurn(turn).segments[0].exchange).toMatchObject({kind:'steer',text:'补充'})
  expect(externalTurn(turn).result).toEqual(['完整回答'])
})

it('counts only body turns and joins changes, decisions, checks and children by turn ID',()=>{
  const h=new Timeline('host','s')
  const cursor=h.cursor
  for(const id of ['one','two','three'])h.rows.set(id,{id,cursor,revision:1,kind:'state',state:'succeeded',text:id})
  h.rows.set('change/one/0',{id:'change/one/0',cursor,revision:2,kind:'file',path:'a.ts'})
  h.rows.set('check/two',{id:'check/two',cursor,revision:2,kind:'check',state:'passed'})
  h.child({type:'phone.child',subscriptionId:'sub',turnId:'two',childId:'a',state:'running',title:'Child'})
  h.queue=[{messageId:'waiting',prompt:'draft',steer:false}]
  const turns=bodyTurns(h,{session:'s',attempt:'a',title:'S',provider:'codex',run:'r',state:'succeeded'}, {})
  const summary=turnSummary(h,turns,[{turnId:'one'},{turnId:'two'}])
  expect(summary.map(r=>[r.turn.id,r.number,r.changed,r.decision,r.child])).toEqual([
    ['one',1,true,true,false],['two',2,false,true,true],['three',3,false,false,false],
  ])
})

it('estimates ten visual lines before measuring paragraphs, code and wrapped messages',()=>{
  const code=['段落','','~~~','1','2','3','4','5','6','~~~'].join('\n')
  expect(exceedsLines(code,10,320)).toBe(false)
  expect(exceedsLines(code+'\n结尾',10,320)).toBe(true)
  expect(exceedsLines('字'.repeat(200),10,320)).toBe(false)
  expect(exceedsLines('字'.repeat(201),10,320)).toBe(true)
  expect(exceedsLines('word'.repeat(100),10,320)).toBe(false)
})
