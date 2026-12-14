import { randomUUID } from 'node:crypto'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { actor } from '../decisions/wire.ts'
import { localHost } from '@clef/wire'
import type { Command } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { expect, it, vi } from 'vitest'
import { frames } from '../files/tools.ts'
import { openLedger } from '../ledger.ts'

async function fixture(root: string) {
  const file = (name: string) => join(root, name)
  const configure = (idleSleep?: boolean) => writeFileSync(file('settings.json'), JSON.stringify({
    idleSleep, providerPaths: { codex: file('codex'), agy: file('agy') },
  }))
  configure()
  const script = `#!${process.execPath}
const fs = require('node:fs')
const root = ${JSON.stringify(root)}
const send = value => console.log(JSON.stringify(value))
const log = value => fs.appendFileSync(root + '/writes', value + '\\n')
fs.appendFileSync(root + '/pids', process.pid + ' ' + process.ppid + ' ')
const mode = fs.readFileSync(root + '/mode', 'utf8')
if (process.argv[2] === 'exec') {
  log('exec ' + fs.readFileSync(0, 'utf8'))
  send({ type: 'thread.started', thread_id: 'exec-thread' })
  send({ type: 'item.completed', item: { type: 'agent_message', id: 'm', text: 'done' } })
  send({ type: 'turn.completed' })
} else require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, params } = JSON.parse(line)
  if (method === 'initialize') {
    log('init')
    if (mode === 'auth') return send({ id, error: { code: -32000, message: 'Authentication required' } })
    if (mode === 'incompatible') return send({ id, error: { message: 'unavailable' } })
    send({ id, result: {} })
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    log(method + ' ' + (params.threadId ?? 'new'))
    send({ id, result: { thread: { id: params.threadId ?? 'original' } } })
  }
  if (method === 'turn/start') {
    const prompt = params.input[0].text
    log('native ' + prompt)
    if (mode === 'lost') return process.exit(0)
    send({ method: 'turn/started', params: { turn: { id: 'native' } } })
    if (prompt === 'wait') return send({ method: 'item/commandExecution/requestApproval', id: 0, params: { command: 'pwd' } })
  }
  if (id === 0) send({ method: 'serverRequest/resolved', params: { requestId: id } })
  if (method === 'turn/start' || id === 0) {
    send({ method: 'turn/completed', params: { turn: { id: 'native', status: 'completed' } } })
  }
})`
  for (const cli of ['codex', 'agy']) writeFileSync(file(cli), script, { mode: 0o700 })
  const timers = new Set<() => void>()
  const clock = {
    now: Date.now,
    schedule(ms: number, action: () => void) {
      if (ms === 30 * 60_000) {
        timers.add(action)
        return () => { timers.delete(action) }
      }
      const timer = setTimeout(action, ms)
      return () => clearTimeout(timer)
    },
  }
  const ledger = await openLedger(root, undefined, { clock })
  const command = async (body: Command['body']) => {
    const r = await ledger.serial(() => ledger.command({ type: 'command', body, operationId: randomUUID() }))
    if (r.type !== 'receipt' || r.result.status !== 'accepted') throw new Error('rejected')
    return r.result
  }
  const dispatch = (mode: string, prompt: string, parentAttemptId?: string) => {
    writeFileSync(file('mode'), mode)
    return command({ kind: 'dispatch', projectId: root, taskId: randomUUID(), runId: 'run', prompt, parentAttemptId,
      taskIntent: 'analysis', execution: { routeId: mode === 'auth' ? 'agy' : 'codex' } })
  }
  const done = (id: string) => vi.waitFor(() => expect(ledger.desktopState().turns[id].endedAt).toBeDefined())
  return {
    ledger, command, dispatch, done, timers, configure,
    writes: () => readFileSync(file('writes'), 'utf8').trim().split('\n'),
    async [Symbol.asyncDispose]() {
      await ledger.close()
      const registry = new ProcessRegistry('resident')
      for (const pid of new Set(readFileSync(file('pids'), 'utf8').trim().split(/\s+/).map(Number))) registry.registerDetached(pid)
      expect(registry.sample()).toMatchObject({ residualProcesses: 0, unknown: [] })
    },
  }
}

it('switches to exec only before delivery, and reports agy login and unknown delivery separately', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-switch-')
  await using f = await fixture(dir.path)
  const before = await f.dispatch('incompatible', 'once')
  await f.done(before.turnId!)
  expect(f.ledger.item('report/' + before.turnId)).toBe('done')
  const after = await f.dispatch('lost', 'uncertain')
  await f.done(after.turnId!)
  expect(f.ledger.status().attention).toContainEqual({ sessionId: after.sessionId, turnId: after.turnId, reason: 'review' })
  const auth = await f.dispatch('auth', 'private')
  await f.done(auth.turnId!)
  expect(f.ledger.item('report/' + auth.turnId)).toMatch(/agy.*登录/)
  expect(f.writes()).toEqual(['init', 'exec once', 'init', 'thread/start new', 'native uncertain', 'init'])
})

it('reuses a live CLI, sleeps only after opt-in and inactivity, then resumes the same thread', async () => {
  using dir = mkdtempDisposableSync('/tmp/cf-idle-')
  await using f = await fixture(dir.path)
  const parent = await f.dispatch('ok', 'parent')
  const sessionId = parent.sessionId!
  await f.done(parent.turnId!)
  const processState = () => f.ledger.desktopState().sessions[sessionId].process
  expect(processState()).toBe('alive')
  expect(f.timers.size).toBe(0)
  const next = await f.command({ kind: 'continue', sessionId, prompt: 'wait' })
  await vi.waitFor(() => expect(f.ledger.counts().needsYou).toBe(1))
  const original = { attemptId: parent.attemptId!, requestId: next.turnId + '/0', revision: 1 }
  await f.command({ kind: 'answer', decision: original,
    answer: { kind: 'approve', scope: 'once' } })
  await f.done(next.turnId!)
  expect(f.writes()).toEqual(['init', 'thread/start new', 'native parent', 'native wait'])
  async function approvals(id: string) {
    let count = 0
    for await (const frame of frames(dir.path, id)) if (frame.method === 'item/commandExecution/requestApproval') count++
    return count
  }
  expect(await approvals(parent.turnId!)).toBe(0)
  expect(await approvals(next.turnId!)).toBe(1)
  f.configure(true)
  await vi.waitFor(() => expect(f.timers.size).toBe(1))
  const leave = f.ledger.watchSession(sessionId)
  expect(f.timers.size).toBe(0)
  const child = await f.dispatch('ok', 'wait', parent.attemptId)
  await vi.waitFor(() => expect(f.ledger.counts().needsYou).toBe(1))
  leave()
  expect(f.timers.size).toBe(0)
  await f.command({ kind: 'answer', decision: { attemptId: child.attemptId!, requestId: child.turnId + '/0', revision: 1 },
    answer: { kind: 'approve', scope: 'once' } })
  await f.done(child.turnId!)
  expect(f.timers.size).toBe(2)
  for (const expire of f.timers) expire()
  await vi.waitFor(() => expect(processState()).toBe('dead'))
  const after = await f.command({ kind: 'continue', sessionId, prompt: 'wait' })
  await vi.waitFor(() => expect(f.ledger.counts().needsYou).toBe(1))
  const late = await f.ledger.serial(() => f.ledger.command({ type: 'command', operationId: 'late',
    body: { kind: 'answer', decision: original, answer: { kind: 'reject' } } }))
  expect(late).toMatchObject({ result: { status: 'alreadyDecided' } })
  await f.command({ kind: 'answer', decision: { ...original, requestId: after.turnId + '/0' },
    answer: { kind: 'approve', scope: 'once' } })
  await f.done(after.turnId!)
  expect(f.writes().slice(-3)).toEqual(['init', 'thread/resume original', 'native wait'])
  f.configure(false)
  await vi.waitFor(() => expect(f.timers.size).toBe(0))
  expect(processState()).toBe('alive')
})

it('deletes a waiting tree without draining its sibling and never recycles delivery cursors',async()=>{
  using dir = mkdtempDisposableSync('/tmp/cf-delete-')
  let seq = 0
  {
    await using f = await fixture(dir.path)
    const parent = await f.dispatch('ok','parent')
    await f.done(parent.turnId!)
    const sibling = await f.dispatch('ok','sibling')
    await f.done(sibling.turnId!)
    await f.dispatch('ok','wait',parent.attemptId)
    await vi.waitFor(()=>expect(f.ledger.counts().needsYou).toBe(1))
    const noted = Object.keys(f.ledger.desktopState().decisions)
    f.ledger.prefs.apply({noted,chats:{[parent.sessionId!]:{pinned:true}}},false)
    expect(f.ledger.counts().needsYou).toBe(0)
    const snapshots: number[] = []
    const watch = await f.ledger.desktop.watch({subscriptionId:'desktop',cursor:{stream:'overview',host:localHost,generation:0,seq:0}},frame=>{
      if (frame.type==='snapshot') snapshots.push(frame.watermark.generation)
    })
    const search = (text:string) => f.ledger.files.handle({type:'files.query',requestId:randomUUID(),
      query:{kind:'search',text}}, actor('desktop'))
    expect(await search('parent')).toMatchObject({result:{kind:'search',hits:expect.arrayContaining([expect.objectContaining({sessionId:parent.sessionId})])}})
    const before = await f.ledger.unread({consumerId:'test'})
    const keep = before.find(d=>d.sessionId===sibling.sessionId)!
    await f.command({kind:'deleteSession',sessionId:parent.sessionId!})
    watch.close()
    expect(new Set(snapshots).size).toBe(2)
    expect(await search('parent')).toMatchObject({result:{kind:'search',hits:[]}})
    expect(await search('sibling')).toMatchObject({result:{kind:'search',hits:expect.arrayContaining([expect.objectContaining({sessionId:sibling.sessionId})])}})
    expect(Object.keys(f.ledger.desktopState().sessions)).toEqual([sibling.sessionId])
    expect(await f.ledger.unread({consumerId:'test'})).toEqual([keep])
    expect(f.ledger.prefs.read().noted).toEqual([])
    expect(f.ledger.prefs.read().chats).toEqual({})
    const replayed = f.ledger.prefs.apply({noted,order:[parent.sessionId!,sibling.sessionId!],
      chats:{[parent.sessionId!]:{pinned:true},[sibling.sessionId!]:{name:'old override',archived:true}}},true)
    expect(replayed).toMatchObject({noted:[],order:[sibling.sessionId!]})
    expect(replayed.chats).toEqual({[sibling.sessionId!]:{archived:true}})
    seq = f.ledger.desktopState().maxDeliverySeq!
    expect(seq).toBeGreaterThan(keep.seq)
  }
  const ledger = await openLedger(dir.path)
  await using _cleanup = { [Symbol.asyncDispose]: ledger.close }
  expect(ledger.desktopState().maxDeliverySeq).toBe(seq)
  const [survivor] = await ledger.unread({consumerId:'test'})
  expect(survivor.seq).toBeLessThan(seq)
  const body:Command['body'] = {kind:'continue',sessionId:survivor.sessionId!,prompt:'more'}
  await ledger.serial(()=>ledger.command({type:'command',operationId:'more',body}))
  await vi.waitFor(()=>expect(ledger.desktopState().maxDeliverySeq).toBe(seq+1))
  await ledger.serial(()=>ledger.command({type:'command',operationId:'delete',body:{kind:'deleteSession',sessionId:survivor.sessionId!}}))
  expect(await ledger.lookup('more')).toMatchObject({result:{status:'rejected',reason:'session-deleted'}})
  expect(await ledger.unread({consumerId:'test'})).toEqual([])
},15000)
