import { mkdtempDisposableSync } from 'node:fs'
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
  using dir = mkdtempDisposableSync('/tmp/cf-notice-')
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
  using dir = mkdtempDisposableSync('/tmp/cf-notice-')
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
  using dir = mkdtempDisposableSync('/tmp/cf-viewing-')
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
