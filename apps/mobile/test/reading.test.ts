import { expect, it } from 'vitest'
import type { Tokens } from 'marked'
import type { PhoneExternal } from '@clef/contracts'
import { routeName } from '../src/tasks'
import { diffBlocks, externalStatus, historyTurns, prependProcess, turnAssets, messageParts, fileTarget, inlinePath, picturePaths, promptText, mergeLatest, messageLink, duration, groupFiles, parseMessage, tableWidths } from '../src/reading'

it('collects each turn separately even with interleaved checks, duplicate files and paging', () => {
  const paths = groupFiles([
    { id: 'old', kind: 'file', path: 'earlier' },
    { id: 'turn1', kind: 'state' },
    { id: '1', kind: 'file', path: 'a.ts' },
    { id: '2', kind: 'check' },
    { id: '3', kind: 'file', path: 'a.ts' },
    { id: '4', kind: 'file', path: 'b.ts' },
    { id: 'turn2', kind: 'state' },
    { id: '5', kind: 'file', path: 'a.ts' },
  ])
  expect([...paths.get('')!]).toEqual(['earlier'])
  expect([...paths.get('turn1')!]).toEqual(['a.ts', 'b.ts'])
  expect([...paths.get('turn2')!]).toEqual(['a.ts'])
})

it('binds late checkpoints to their own turns and drops reverted tool evidence', () => {
  const groups = groupFiles([
    { id: 'file/a/0', kind: 'file', path: 'temporary' },
    { id: 'b', kind: 'state' },
    { id: 'file/b/0', kind: 'file', path: 'reverted' },
    { id: 'change/a/0', kind: 'file', path: 'final' },
    { id: 'change/b/empty', kind: 'file' },
    { id: 'file/a/1', kind: 'file', path: 'late' },
  ])
  expect(groups).toEqual(new Map([['a', new Set(['final'])]]))
})

it('shows duration in readable units', () => {
  expect([0, 60, 1335, 3600, 3661].map(duration)).toEqual(['0 秒', '1 分', '22 分 15 秒', '1 小时', '1 小时 1 分 1 秒'])
})

it('recognizes GFM tables with escaped dividers and preserves table alignment', () => {
  const table = parseMessage('| 文件 | 状态 |\n| --- | ---: |\n| A \\| B | 通过 |')[0] as Tokens.Table
  expect(table.type).toBe('table')
  expect(table.rows[0][0].text).toBe('A | B')
  expect(table.rows[0][1].align).toBe('right')
  expect(tableWidths(table, 340)).toEqual([170, 170])
  table.rows[0][1].text = '很长的文字'.repeat(30)
  expect(tableWidths(table, 280)).toEqual([72, 208])
  expect(tableWidths(table, 160)).toEqual([72, 144])
})

it('keeps code, list nesting, quotations and headings distinct in streamed text', () => {
  const text = '## 标题\n- 列表\n  - 子项\n\n> 引用\n\n```ts\n  const x = 1'
  const tokens = parseMessage(text).filter(t => t.type !== 'space')
  expect(tokens.map(t => t.type)).toEqual(['heading', 'list', 'blockquote', 'code'])
  expect((tokens[1] as Tokens.List).items[0].tokens[1].type).toBe('list')
  expect(tokens.at(-1)).toMatchObject({ lang: 'ts', text: '  const x = 1' })
  expect(parseMessage('正文 | 测试')[0].type).toBe('paragraph')
})

it('refreshes overlapping message cards while retaining older pages and unchanged activity', () => {
  const old: PhoneExternal = { type: 'phone.external', state: 'readonly', session: 's', request: 'r',
    revision: '1', next: null, messages: [{ role: 'user', text: 'start' }, { role: 'assistant', text: 'ok' }] }
  const files = [{ path: 'a.ts', additions: 9, deletions: 1 }]
  const fresh: PhoneExternal = { ...old, next: 1, revision: '2', files, live: { active: true },
    messages: [{ role: 'assistant', text: 'ok', meta: { files } }] }
  const merged = mergeLatest(old, fresh)
  expect(merged.messages).toEqual([old.messages[0], fresh.messages[0]])
  expect(mergeLatest(merged, { ...old, messages: [], unchanged: true })).toMatchObject({ files, live: fresh.live, messages: merged.messages })
})

it('extracts file chip labels and in-app destinations from Markdown', () => {
  const [paragraph] = parseMessage('[file](file:///a%20b.ts#L2) [chat](clef://session/child-1?turn=t)') as Tokens.Paragraph[]
  expect(paragraph.tokens.filter(t => t.type === 'link').map(t => messageLink((t as Tokens.Link).href)))
    .toEqual([{ file: 'a b.ts' }, { session: 'child-1', turn: 't' }])
})

it('cleans prompt headings and bold markers while keeping line breaks and indentation', () => {
  expect(promptText('## 标题\n  **重点**\n#123 *原文*')).toBe('标题\n  重点\n#123 *原文*')
})

it('labels only a confirmed native Gemini route as Gemini CLI', () => {
  const catalog = { projects: [], profiles: [] }
  expect(routeName(catalog, 'gemini')).toBe('gemini')
  const name = (driver: string) => routeName({ ...catalog, routes: [{ id: 'gemini', name: 'Proxy', driver }] }, 'gemini')
  expect(name('codex')).toBe('Proxy')
  expect(name('gemini')).toBe('Gemini CLI')
})

it('keeps completed paragraphs stable and fenced code intact across 30k streamed characters',()=>{
  const head='正文。'.repeat(500)+'\n\n'
  const code='```go\n'+ 'func f() {}\n\n'.repeat(150)+'```\n\n'
  const text=head+code+head.repeat(19)
  const parts=messageParts(text)
  expect(parts.join('')).toBe(text)
  expect(parts.slice(0,2)).toEqual([head,code])
  expect(messageParts(text+'新内容').slice(0,parts.length)).toEqual(parts)
})
it('resolves local line references, inline paths and image positions',()=>{
  expect(fileTarget('file:///src/a%20b.ts#L42')).toEqual({path:'/src/a b.ts',line:42})
  expect(fileTarget('src/main.rs:8:2')).toEqual({path:'src/main.rs',line:8})
  expect(fileTarget('https://example.com/a.ts')).toBeUndefined()
  expect('见 src/main.rs:8 。'.match(inlinePath)).toEqual(['src/main.rs:8'])
  expect(picturePaths('![图](img/a.png) [源](a.ts) ![图](file:///b.jpg)')).toEqual(['img/a.png','/b.jpg'])
})

it('separates inputs and process assets and only repeats unmentioned results, retaining original download indices',()=>{
  const file = {name:'notes.pdf',id:'file',input:false,size:10,path:'/work/notes.pdf'}
  const image = {name:'shot.png',id:'image',input:true,size:5}
  const assets = [image,{...image,input:false,purpose:'process' as const},{...file,purpose:'result' as const},
    {...image,name:'生成图片.png',input:false,purpose:'result' as const}]
  expect(turnAssets(assets,'','input').map(x=>x.index)).toEqual([0])
  expect(turnAssets(assets,'请看 notes.pdf。','result').map(x=>x.index)).toEqual([3])
  expect(turnAssets([image,{...image,input:false},file],'notes.pdf','result').map(x=>x.index)).toEqual([2])
  expect(turnAssets([file],'[下载](./notes.pdf)','result')).toEqual([])
})

it('groups legacy messages after paging, keeping the same turn number, tools, steer and per-turn files',()=>{
  const tool={name:'Bash',summary:'pwd',status:'done'} as const
  const file={path:'first.ts',additions:1,deletions:0}
  const messages:PhoneExternal['messages']=[
    {role:'user',text:'start'},{role:'assistant',text:'',meta:{tools:[tool],files:[file]}},
    {role:'user',text:'also',steer:true},{role:'assistant',text:'answer'},
    {role:'user',text:'next'},{role:'assistant',text:'ok'}]
  const latest=historyTurns({messages:messages.slice(3),next:3})
  const all=historyTurns({messages,next:null})
  expect(all).toMatchObject([{number:0,user:'start',answer:'answer',operations:1,fileCount:1,process:[{kind:'tool'},{kind:'steer',text:'also'}]},
    {number:latest.at(-1)!.number,user:'next',answer:'ok',operations:0,fileCount:0}])
})

it('keeps earlier loaded turns and process items when refreshing the latest page',()=>{
  const [first,last]=historyTurns({next:null,messages:[{role:'user',text:'1'},{role:'user',text:'2'},
    {role:'assistant',text:'',meta:{tools:['a','b','c'].map(summary=>({name:'Read',summary,status:'done'}))}}]})
  const short={...last,process:last.process.slice(2),omittedProcess:2,omittedOperations:2}
  const partial=prependProcess(short,last.process.slice(1,2),1)
  expect(partial).toMatchObject({operations:3,omittedProcess:1,omittedOperations:1})
  const full=prependProcess(partial,last.process.slice(0,1),null)
  expect(full).toEqual(last)
  const page:PhoneExternal={type:'phone.external',state:'readonly',session:'s',request:'r',next:null,messages:[],turns:[first,full]}
  const fresh=mergeLatest(page,{...page,next:1,turns:[{...short,answer:'done'}]})
  expect(fresh.turns).toEqual([first,{...last,answer:'done'}])
  expect(fresh.next).toBeNull()
  expect(mergeLatest(fresh,{...page,turns:undefined,unchanged:true}).turns).toBe(fresh.turns)
})

it('offers only the available external session action and explains all nine states', () => {
  const page: PhoneExternal = { type:'phone.external', session:'s', request:'r', state:'available', driver:'codex', messages:[], next:null }
  const status = (p?: PhoneExternal, online=true, control=true, running=false, stopping=false, error='') =>
    externalStatus(p,online,control,running,stopping,error)
  expect(status({...page,state:'busy'})).toMatchObject({label:'正在电脑上使用',reason:'仅可查看，电脑空闲后可续发'})
  expect(status({...page,live:{active:true},ticket:'test'}).canSend).toBe(true)
  expect(status({...page,state:'busy'},true,false).reason).toBe('这台手机没有发送权限')
  expect(status({...page,state:'busy'}).action).toBeUndefined()
  expect(status(page,true,true,true)).toMatchObject({label:'Clef 处理中',action:'stop'})
  expect(status(page,true,true,true,true).label).toBe('正在停止')
  expect(status({...page,driver:'agy'}).reason).toContain('Antigravity')
  expect(status({...page,error:'缺少更早的记录'}).reason).toContain('无法续发')
  expect(status(page,false)).toMatchObject({label:'连接中断',action:'connect'})
  expect(status(page,true,true,false,false,'读取出错')).toMatchObject({label:'读取失败',action:'retry'})
  expect(status().label).toBe('正在读取')
  expect(status({...page,ticket:'test'}).label).toBe('可以继续发送')
  expect(status(page).reason).toBe('没有发送凭证')
  expect(status(page,true,false).reason).toContain('没有发送权限')
})

it('groups adjacent diff lines without merging additions into removals',()=>{
  const plus=Array(3000).fill('+line').join('\n')
  expect(diffBlocks('@@ header\n-old\n-older\n'+plus+'\n unchanged')).toEqual([
    {kind:'selection',text:'@@ header'},{kind:'remove',text:'-old\n-older'},
    {kind:'add',text:plus},{text:' unchanged'},
  ])
})

it('replaces a completed turn when only same-count process details changed',()=>{
  const [turn]=historyTurns({next:null,messages:[{role:'user',text:'question'},{role:'assistant',text:'answer'}]})
  const page:PhoneExternal={type:'phone.external',state:'readonly',session:'s',request:'r',next:null,messages:[],
    turns:[{...turn,status:'completed',processCount:1,process:[{kind:'commentary',text:'old'}]}]}
  const next=structuredClone(page)
  next.turns![0].process=[{kind:'commentary',text:'new'}]
  expect(mergeLatest(page,next).turns).toEqual(next.turns)
})
