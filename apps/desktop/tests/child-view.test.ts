import { expect, it } from 'vitest'
import type { AdminResult, NativeHistorySession, ProviderAdminCommand } from '@clef/contracts'
import type { SessionRow } from '../src/ports'
import { agentTree, childPhase, childrenOf, compactTokens, duration, external, phases } from '../src/renderer/child-model'
import { dialogue, findHistory, sendExternal } from '../src/renderer/external-history'
import { Overview } from '../src/renderer/model'
import { activity } from '../src/renderer/session-list'
import { navigationRoots } from '../src/renderer/tree'

const base: SessionRow = { run: 'first', session:'one', attempt:'a', title:'核对版本', turnId:'t', provider:'codex',
  projectId:'/test', origin:'delegated', masterSessionId:'main', state:'completed', pending:0, checkpoint:'none', merge:'unavailable' }

it('shows a single main chat, newest assignment per child, and only nonempty groups in priority order', () => {
  const model = new Overview()
  for (const run of ['first', 'second']) model.runs.set(JSON.stringify(['main',run]),
    { masterSessionId:'main', run, total:2, completed:0, source:'CLI' })
  const rows: SessionRow[] = [ { ...base, reused:true }, { ...base, session:'two', state:'waiting', pending:1 },
    { ...base, run:'second', state:'running' }, { ...base, run:'second', session:'other' } ]
  const roots = navigationRoots(model.tree(rows))
  expect(roots).toHaveLength(1)
  expect(activity(roots[0])).toBe('waiting')
  expect(external(roots[0].master)).toBe(true)
  const children = childrenOf(roots[0].master)
  expect(children).toHaveLength(3)
  expect(children.find(row => row.session === 'one')?.run).toBe('second')
  const groups = Map.groupBy(children.filter(row => !row.pending), row => childPhase(row))
  expect(phases.filter(phase => groups.has(phase))).toEqual(['running','completed'])
  const main: SessionRow = { ...base, origin:'main', masterSessionId:undefined, session:'main', run:'parent' }
  const internal = navigationRoots(model.tree([...rows, main]))
  expect(internal).toHaveLength(1)
  expect(external(internal[0].master)).toBe(false)
  expect(internal[0].route).toMatchObject({panel:'session', sessionId:'main'})
  expect(navigationRoots(model.tree([{ ...main, parentSessionId:'hidden' }, { ...main, origin:'provider' }]))).toEqual([])
})

it('keeps a single completed history entry when the projected Claude agent is still running', () => {
  const title = '核对草稿接口文档'
  const history = { nativeId:'agent', parentId:'root', name:title, status:'completed' as const, startedAt:1000, endedAt:15000, operations:6 }
  const result = agentTree('root', [history], [{ agentId:'tool', owner:{ ...base, provider:'claude' }, state:'running', title, turnId:'t',
    step:{ id:'tool', kind:'agent', status:'success', nativeId:'agent', title } }])
  expect(result).toMatchObject([{ ...history, source:{agentId:'tool'} }])
})

it('keeps external continuations out of numbered runs and child totals', () => {
  const model = new Overview()
  const run = 'clef-external/main/' + crypto.randomUUID()
  model.runs.set(JSON.stringify(['main',base.run]), { masterSessionId:'main', run:base.run, total:1, completed:1, source:'Codex' })
  model.runs.set(JSON.stringify(['main',run]), { masterSessionId:'main', run, total:1, completed:0, source:'Clef' })
  expect(activity(navigationRoots(model.tree([base]), [], new Set(['main']))[0])).toBe('running')
  const [root] = navigationRoots(model.tree([base, { ...base, run, session:'reply', state:'running' }]))
  expect(root.master?.source).toBe('Codex')
  expect(root.master?.runs).toHaveLength(1)
  expect(childrenOf(root.master)).toEqual([base])
  expect(root.running).toBe(true)
})

it('keeps missing usage distinct from zero and rounds across unit boundaries', () => {
  expect([null, 0, 936, 1000, 8426, 999949, 999950, 1200000, 2770000000].map(compactTokens))
    .toEqual(['—','0','936','1k','8.4k','999.9k','1m','1.2m','2.8b'])
  expect([null, 0, 48600, 2823000].map(duration)).toEqual(['—','00:00','00:48','47:03'])
})

const master = { id:'thread', source:'CLI' } as const
const record: NativeHistorySession = { nativeId:'thread', driver:'claude', origin:'tui', cwd:'/project', title:'Main', updatedAt:1, writer:null }
const missing: AdminResult = { kind:'error', code:'unknown-native-session' }
const detail = (session:NativeHistorySession): AdminResult => ({kind:'detail', session, messages:[], next:null})

it('resolves CLI history by exact native identity and never dispatches if a writer appeared during confirmation', async () => {
  const calls: ProviderAdminCommand[] = []
  const query = async (command:ProviderAdminCommand) => {
    calls.push(command)
    return command.kind === 'detail' && command.driver === 'claude' ? detail({ ...record, writer:'tui' }) : missing
  }
  expect(await findHistory(master,query)).toMatchObject({ driver:'claude', writer:'tui' })
  await expect(sendExternal(master,record,'hi',query)).rejects.toThrow('busy')
  expect(calls.every(call => call.kind === 'detail')).toBe(true)
  await expect(findHistory(master,async () => missing)).rejects.toThrow('missing')
  await expect(findHistory(master,async () => detail(record))).rejects.toThrow('ambiguous')
  await expect(findHistory(master,async () => ({kind:'error',code:'provider-admin-failed'}))).rejects.toThrow('unverified')
})

it('reads all history pages without presenting tool output or environment envelopes as user chat', async () => {
  const result = await dialogue(record, async command => command.kind === 'detail' && command.offset === 0 ?
    { kind:'detail',session:record, next:3, messages:[{role:'tool',text:'output'}, {role:'user',text:'<environment_context>info'}, {role:'user',text:'hello'}] } :
    { kind:'detail',session:record, next:null,messages:[{role:'assistant',text:'hi'}] })
  expect(result.messages.map(message=>message.text)).toEqual(['hello','hi'])
})

it('shows an Antigravity master launched by CLI without offering takeover', async () => {
  const query = async (c:ProviderAdminCommand) => c.kind==='detail' && c.driver==='agy' ? detail({...record,driver:'agy'}) : missing
  const current=await findHistory(master,query)
  expect(current.driver).toBe('agy')
  await expect(sendExternal(master,current,'no',query)).rejects.toThrow('busy')
})

it('resolves a unique Gemini CLI master and retains tool-only responses', async () => {
  const session = { ...record, driver: 'gemini' as const }
  const query = async (c: ProviderAdminCommand) => c.kind === 'detail' && c.driver === 'gemini' ? detail(session) : missing
  expect(await findHistory(master, query)).toEqual(session)
  const tools = [{ name: 'list', summary: 'list', status: 'done' as const }]
  expect((await dialogue(session, async () => ({ kind: 'detail', session, next: null,
    messages: [{ role: 'assistant', text: '', meta: { tools } }] }))).messages).toEqual([
    { role: 'assistant', text: '', meta: { tools } },
  ])
})

it('uses native offsets when a delta follows hidden envelopes',async()=>{
  const first=await dialogue(record,async()=>({kind:'detail',session:record,next:null,revision:'a',messages:[
    {role:'user',text:'<environment_context>hidden'},{role:'user',text:'hello'},{role:'assistant',text:'partial'}]}))
  const next=await dialogue(record,async()=>({kind:'detail',session:record,next:null,revision:'b',replaceFrom:2,
    messages:[{role:'assistant',text:'complete'}]}),first)
  expect(next.messages.map(m=>m.text)).toEqual(['hello','complete'])
})

it('retains first-page metadata and prepends complete tail pages at stable offsets',async()=>{
  const result=await dialogue(record,async c=>c.kind==='detail' && !c.offset ?
    {kind:'detail',session:record,messages:[{role:'user',text:'one'}],next:1,files:[],priorIds:['root'],tokens:22,clearedAt:[0]} :
    {kind:'detail',session:record,messages:[{role:'assistant',text:'two'}],next:null})
  expect(result).toMatchObject({files:[],tokens:22,priorIds:['root'],clearedAt:[0]})
  const query=async(c:ProviderAdminCommand)=>({kind:'detail' as const,session:record,revision:'r',
    ...(c.kind==='detail' && c.offset ? {next:null,messages:[{role:'user' as const,text:'one'}]} :
      {next:1,files:[],clearedAt:[1],messages:[{role:'user' as const,text:'two'}]})})
  const tail=await dialogue(record,query,undefined,undefined,true)
  const full=await dialogue(record,query,tail,undefined,tail.base)
  expect(full).toMatchObject({base:0,files:[],clearedAt:[1],messages:[{text:'one'},{text:'two'}]})
  const files=[{path:'x',additions:1,deletions:0}]
  const prior={...full,files}
  expect((await dialogue(record,async c=>({...await query(c),files:undefined}),prior,undefined,true)).files).toBe(files)
  expect((await dialogue(record,query,prior,undefined,true)).files).toEqual([])
  const rewritten=await dialogue(record,async()=>({kind:'detail',session:record,revision:'new',next:1,
    messages:[{role:'user',text:'changed'}]}),full,undefined,true)
  expect(rewritten).toMatchObject({base:1,messages:[{text:'changed'}]})
  const calls:string[]=[]
  await findHistory(master,async c=>{
    if(c.kind==='detail')calls.push(c.driver)
    return detail(record)
  },record.driver)
  expect(calls).toEqual([record.driver])
})

it('keeps prepended Codex turns in place when a changed tail starts at a nonconsecutive byte position',async()=>{
  const session={...record,driver:'codex' as const}
  const read=(positions:number[],next:number|null,revision:string,replaceFrom?:number)=>async():Promise<AdminResult>=>({
    kind:'detail',session,next,positions,revision,replaceFrom,messages:positions.map(n=>({role:'user',text:String(n)}))})
  const latest=await dialogue(session,read([800,900],800,'a'),undefined,undefined,true)
  const earlier=await dialogue(session,read([123,470],null,'a'),latest,undefined,800)
  const appended=await dialogue(session,read([900,2000],900,'b',900),earlier,undefined,true)
  expect(appended.positions).toEqual([123,470,800,900,2000])
  expect(appended.messages[0]).toBe(earlier.messages[0])
  expect(appended.base).toBe(0)
})
