import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { LocalEngine } from '@clef/client-runtime/local'
import type { DesktopNotice, QuickNotice } from '@clef/contracts'
import { quickKey } from '../src/ports'
import { notificationCenter } from '../src/main/notifications'

const { badge, shown, closed, clicked } = vi.hoisted(() => ({
  badge: vi.fn(), shown: vi.fn(), closed: vi.fn(), clicked: new Map<string, () => void>(),
}))
vi.mock('electron', () => ({
  app: { dock: { setBadge: badge } },
  Notification: class {
    static isSupported() { return true }
    constructor(readonly options: { id: string }) {}
    on(name: string, listener: () => void) {
      if (name === 'click') clicked.set(this.options.id, listener)
    }
    show() { shown(this.options) }
    close() { closed(this.options.id) }
  },
}))

it('deduplicates native quick notices, respects mute, navigates and closes dismissed or expired items', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-notice-'))
  const navigate = vi.fn()
  const publish = vi.fn()
  const read = vi.fn(async () => ({ muted: ['quiet'], providerKeys: {}, preventSleep: false, idleSleep: false }))
  const center = notificationCenter(dir.path, { read, write: vi.fn() }, {} as LocalEngine,
    navigate, publish, zh => zh, () => '', () => false)
  const q: QuickNotice = { id: 'q', sessionId: 's', runId: 'r', turnId: 't', attemptId: 'a',
    title: 'Test', project: 'project', heading: 'Choice', body: 'Pick', options: ['A'], at: 1 }
  const other = { ...q, id: 'other' }
  const items = [q, other, { ...q, id: 'mute', project: 'quiet' }]
  const unread = [{ project: 'quiet', delivery: { resultId: 'done', seq: 1, payload: { kind: 'completed' } } } as DesktopNotice]
  center.receive(unread, items)
  center.receive(unread, items)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  expect(shown).toHaveBeenCalledTimes(2)
  expect(shown).toHaveBeenCalledWith({ id: quickKey(q.id), title: '需要你 · Test', body: 'Choice · Pick' })
  clicked.get(quickKey(q.id))!()
  expect(navigate).toHaveBeenCalledWith({ panel: 'session', sessionId: 's', runId: 'r', turnId: 't' })
  expect(badge).toHaveBeenLastCalledWith('3')
  center.setNoted([quickKey(q.id)])
  expect(center.quickList()).toEqual(items.slice(1))
  expect(closed).toHaveBeenCalledWith(quickKey(q.id))
  center.receive(unread, [])
  expect(closed).toHaveBeenCalledWith(quickKey(other.id))
  expect(publish).toHaveBeenLastCalledWith(unread, [], 0)
  expect(badge).toHaveBeenLastCalledWith('')
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  center.close()
})

it('clears the Dock and tray counts when only passive notices remain without marking them read', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-notice-'))
  const publish = vi.fn()
  const read = vi.fn(async () => ({ muted: ['quiet'], providerKeys: {}, preventSleep: false, idleSleep: false }))
  const center = notificationCenter(dir.path, { read, write: vi.fn() }, {} as LocalEngine,
    vi.fn(), publish, zh => zh, () => '', () => false)
  const stopped = { project: 'quiet', turnId: 't', delivery: {
    resultId: 'stop/t', seq: 1, summary: 'stopped', payload: { kind: 'failed' },
  } } as DesktopNotice
  const decision = (kind: 'question' | 'worktree', seq: number) => ({
    project: 'quiet', delivery: { resultId: kind, seq },
    decision: { requestId: kind, attemptId: 'a', revision: 1, prompt: { kind }, state: { status: 'pending' } },
  } as DesktopNotice)
  const passive = [stopped, decision('worktree', 2)]
  center.receive([...passive, decision('question', 3)])
  expect(badge).toHaveBeenLastCalledWith('1')
  center.receive(passive)
  expect(badge).toHaveBeenLastCalledWith('')
  expect(publish).toHaveBeenLastCalledWith(passive, [], 0)
  expect(center.list()).toEqual(passive)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  center.close()
})

it('keeps foreground questions and completions in the list without notifying again on blur', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-viewing-'))
  let focused = true
  const read = vi.fn(async () => ({ muted: [], providerKeys: {}, preventSleep: false, idleSleep: false }))
  const center = notificationCenter(dir.path,{read,write:vi.fn()},{} as LocalEngine,vi.fn(),vi.fn(),zh=>zh,()=>'',id=>focused && id==='here')
  const done = {title:'Done',project:'p',delivery:{resultId:'done',sessionId:'here',seq:1,payload:{kind:'completed'}}} as DesktopNotice
  const quick = {id:'one',sessionId:'here',runId:'r',turnId:'t',attemptId:'a',title:'Ask',project:'p',heading:'',body:'?',options:[],at:1}
  shown.mockClear()
  center.receive([done],[quick,{...quick,id:'two',sessionId:'there'}])
  await vi.waitFor(()=>expect(shown).toHaveBeenCalledTimes(1))
  expect(shown.mock.calls[0][0].id).toBe(quickKey('two'))
  expect(center.list()).toContain(done)
  expect(center.quickList()).toHaveLength(2)
  focused = false
  center.receive([done],[quick,{...quick,id:'three'}])
  await vi.waitFor(()=>expect(shown).toHaveBeenCalledTimes(2))
  expect(shown.mock.calls[1][0].id).toBe(quickKey('three'))
  center.close()
})

it('notifies once for a blocked turn, keeps completed deliveries and clears failures on recovery',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'cf-blockers-'))
  const read=vi.fn(async()=>({muted:[],providerKeys:{},preventSleep:false,idleSleep:false}))
  const row={turnId:'now',state:'running',run:'r'} as import('../src/ports').SessionRow
  const center=notificationCenter(dir.path,{read,write:vi.fn()},{} as LocalEngine,vi.fn(),vi.fn(),zh=>zh,()=>'',()=>false,()=>row)
  const result=(turnId:string,seq:number,kind:string)=>({project:'p',title:'Chat',turnId,
    delivery:{resultId:turnId,sessionId:'s',seq,summary:'result',payload:{kind,checks:'failed'}}} as DesktopNotice)
  const passive=[result('old',1,'failed'),result('done',2,'completed'),
    {...result('review',3,'approval'),decision:{prompt:{kind:'worktree'},state:{status:'pending'}}} as DesktopNotice]
  shown.mockClear()
  closed.mockClear()
  center.receive(passive)
  await vi.waitFor(()=>expect(read).toHaveBeenCalledOnce())
  expect(shown).not.toHaveBeenCalled()
  expect(center.list()).toEqual(passive)
  const items=[...passive,result('now',4,'failed')]
  center.receive(items)
  await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(2))
  expect(shown).not.toHaveBeenCalled()
  row.state='failed'
  center.refresh()
  expect(shown.mock.calls.map(([item])=>item.id)).toEqual(['now'])
  center.receive(items)
  await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(3))
  expect(shown).toHaveBeenCalledOnce()
  row.turnId='next'
  row.state='running'
  center.refresh()
  expect(closed).toHaveBeenCalledWith('now')
  expect(center.list()).toHaveLength(4)
  center.close()
})

it('keeps plain text approval actions but ignores a failed child without a queued dependent', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-approval-'))
  const read = vi.fn(async () => ({ muted: [], providerKeys: {}, preventSleep: false, idleSleep: false }))
  const row = { turnId:'t', run:'r', state:'failed', parentSessionId:'p' } as import('../src/ports').SessionRow
  const dependent = vi.fn(() => false)
  const center = notificationCenter(dir.path, {read,write:vi.fn()}, {} as LocalEngine, vi.fn(), vi.fn(), zh=>zh, ()=>'', ()=>false, ()=>row, dependent)
  const result = (seq:number) => ({ project:'p', title:'Task', turnId:'t',
    delivery:{resultId:String(seq),sessionId:'s',seq,summary:'result',payload:{kind:'failed'}} } as DesktopNotice)
  const approval = {...result(3),decision:{requestId:'q',revision:1,attemptId:'a',
    prompt:{kind:'approval',text:'pwd'},state:{status:'pending'}}} as DesktopNotice
  shown.mockClear()
  center.receive([result(1)])
  await vi.waitFor(() => expect(dependent).toHaveBeenCalledOnce())
  expect(shown).not.toHaveBeenCalled()
  dependent.mockReturnValue(true)
  center.receive([result(2),approval])
  await vi.waitFor(() => expect(shown).toHaveBeenCalledOnce())
  expect(shown.mock.calls[0][0]).toMatchObject({id:'3',body:'pwd',actions:[{text:'拒绝'},{text:'允许一次'}]})
  center.receive([result(4)])
  await vi.waitFor(() => expect(shown).toHaveBeenCalledTimes(2))
  expect(shown.mock.calls[1][0].id).toBe('4')
  center.close()
})
