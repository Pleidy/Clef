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
