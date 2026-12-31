import { afterEach, expect, it, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { PROTOCOL_VERSION, type Decision } from '@clef/contracts'
import type { Events, Transport, Pairing } from '../src/transport'
import { Client, decisionKey, pendingTitle } from '../src/client'
import { externalTurn, sessionTurns } from '../src/conversation'
import { empty, launchKey, type Local } from '../src/tasks'
import type { PhoneSummary } from '../../../packages/contracts/src/phone.ts'

const links = vi.hoisted(() => [] as { events: Events, route: Transport, send: ReturnType<typeof vi.fn>, pairing?: Pairing }[])
vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
const save = vi.hoisted(() => vi.fn(async (_key: string, _value: string) => {}))
const remove = vi.hoisted(() => vi.fn(async (_key: string) => {}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1, setItemAsync: save, deleteItemAsync: remove }))
vi.mock('../src/transport', () => ({
  invitation: () => ({ ...computer('one'), inviteId: 'invite', expiresAt: Date.now() + 60_000 }),
  connect(_c: unknown, route: Transport, events: Events, pairing?: Pairing) {
    const send = vi.fn(() => true)
    links.push({ events, route, send, pairing })
    return { close: events.closed, send }
  },
}))

const session = { session: 's', attempt: 'a', provider: 'codex', state: 'succeeded', title: '任务', run: 'run' }
const summary: PhoneSummary = { type: 'phone.summary', sessions: [session], decisions: [], more: false }
const computer = (host: string) => ({ host, name: host, deviceId: host + '-device', key: 'test', address: 'ws://127.0.0.1:1234' })
async function welcome(host = 'one', sync = true, version: number = PROTOCOL_VERSION) {
  const { events, send } = links.at(-1)!
  const { deviceId } = computer(host)
  events.ready()
  events.message({ type: 'welcome', host, versions: { min: 21, max: version }, version })
  events.message({ type: 'phone.access', device: { deviceId, host, name: 'phone', access: 'control', status: 'active', generation: 1 },
    credential: { deviceId, generation: 1, role: 'phone', deploymentId: host, roomId: host, ticket: 'test', deviceKey: 'test', expiresAt: 10 } })
  if (sync) events.message(summary)
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
  else await new Promise(resolve => setTimeout(resolve, 0))
  return { events, send }
}
async function connected(disk = new Map<string, Local>()) {
  await ready
  const removePhoto=vi.fn()
  const linkSession=vi.fn()
  const client = new Client(() => {}, {
    load(id: string) { return structuredClone(disk.get(id) ?? empty()) },
    save(id: string, value: Local) { disk.set(id, structuredClone(value)) },
    async stage(id:string,value:Local,current:()=>boolean) {
      if (current()) disk.set(id,structuredClone(value))
    },
    linkSession, clearTemporary() {}, temporary() {}, cache() {}, async recover() { throw Error() }, open() { throw Error() }, remove:removePhoto, forget() {},
  })
  client.select(computer('one'))
  return { client, disk, removePhoto, linkSession, ...await welcome() }
}
it('links a relayed task locally only after the Mac accepts the new session',async()=>{
  const {client,send,events,linkSession}=await connected()
  const operationId=client.send({project:'work',text:'接力草稿',upstream:'s',execution:{routeId:'codex',permissionMode:'ask'}})
  const body=send.mock.calls.find(([m])=>m.operationId===operationId)?.[0].body
  expect(body).toMatchObject({kind:'dispatch',projectId:'work',prompt:'接力草稿'})
  expect(body).not.toHaveProperty('upstream')
  expect(linkSession).not.toHaveBeenCalled()
  events.message({type:'receipt',operationId,recordedAt:1,digest:'ok',result:{status:'accepted',sessionId:'next',turnId:'t'}})
  expect(linkSession).toHaveBeenCalledWith('next','s')
  client.disconnect()
})

it('releases gallery queries and downloads when leaving the project',async()=>{
  const {client}=await connected()
  const controller=new AbortController()
  const info=client.tool({kind:'info',session:'s'},false,controller.signal)
  const download=client.download('preview','image',100,0,vi.fn(),controller.signal)
  controller.abort()
  await expect(info).rejects.toThrow('已取消')
  await expect(download).rejects.toThrow('附件传输中断')
  client.disconnect()
})

it('offers supported phone versions and accepts a v21 host', async () => {
  const { client } = await connected()
  client.select(computer('two'))
  const { send } = await welcome('two', true, 21)
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'hello', versions: { min: 21, max: PROTOCOL_VERSION } }))
  expect(client.online).toBe(true)
  client.disconnect()
})
it('does not activate until all initial pages arrive and the Mac confirms the probe', async () => {
  await ready
  const client = new Client(() => {})
  client.pair('fixture')
  await links.at(-1)!.pairing!.save(computer('one'))
  const { events, send } = await welcome('one', false)
  events.message({ type: 'phone.catalog', projects: [], profiles: [] })
  events.message({ ...summary, more: true })
  expect(send).toHaveBeenCalledTimes(1)
  events.message({ ...summary, sessions: [] })
  expect(send).toHaveBeenLastCalledWith({ type: 'phone.probe' })
  expect(client.computers).toHaveLength(0)
  events.message({ type: 'phone.probe' })
  await vi.waitFor(() => expect(client.online).toBe(true))
  expect(client.computers).toHaveLength(1)
  expect(client.summary.sessions).toHaveLength(1)
  client.disconnect()
})
it('discards staged credentials and reports incompatible catalog data without exposing the payload', async () => {
  await ready
  const client = new Client(() => {})
  client.pair('fixture')
  await links.at(-1)!.pairing!.save(computer('one'))
  const { events, send } = await welcome('one', false)
  events.message({ type: 'phone.catalog', projects: [{ id: 'p', name: 'Private', conflictPolicy: 'unknown' }], profiles: [] })
  await vi.waitFor(() => expect(client.error).toContain('同步数据不兼容'))
  expect(client.error).not.toContain('Private')
  expect(client.computers).toHaveLength(0)
  expect(client.pairing).toBe(false)
  expect(remove).toHaveBeenCalledWith('clef.next.phone.one-device')
  expect(send).toHaveBeenCalledTimes(1)
})

it('isolates launch drafts by project and computer, races all routes and upgrades a live relay', async () => {
  const { client, events } = await connected()
  const text = { text: '电脑一', photos: [{ file: 'photo.jpg', size: 1, extension: 'jpg' as const }] }
  client.project('work')
  client.draft(launchKey('work'), text)
  client.project('docs')
  expect(client.local.drafts[launchKey('docs')]).toBeUndefined()
  client.draft(launchKey('docs'), { text: '文档' })
  const paired = client.current!
  client.select(computer('two'))
  await welcome('two')
  expect(client.local.drafts[launchKey('work')]).toBeUndefined()
  client.draft(launchKey('work'), { text: '电脑二' })
  client.select({ ...paired, alternate: 'ws://100.64.0.2:1234', relay: 'wss://relay.example.com/clef' })
  expect(links.slice(-3).map(l => l.route.kind)).toEqual(['direct', 'direct', 'relay'])
  const loser = links.at(-2)!
  const remote = await welcome()
  expect(client.route.kind).toBe('relay')
  events.message({ ...summary, sessions: [] })
  events.closed()
  loser.events.message({ ...summary, sessions: [] })
  expect(client.online).toBe(true)
  expect(client.summary.sessions).toHaveLength(1)
  expect(client.local.drafts[launchKey('work')]).toEqual(text)
  expect(client.local.drafts[launchKey('docs')].text).toBe('文档')
  const probing = client.networkChanged()
  remote.events.message({ type: 'phone.probe' })
  await probing
  expect(client.route.kind).toBe('relay')
  await welcome()
  expect(client.route).toMatchObject({ kind: 'direct', address: paired.address })
  client.pause()
  const count = links.length
  await client.networkChanged()
  expect(links).toHaveLength(count)
})
it('confirms a new relay only after secure storage commits', async () => {
  const { client, send, events } = await connected()
  const saved = Promise.withResolvers<void>()
  save.mockImplementationOnce(() => saved.promise)
  const address = 'wss://relay.example.com/clef'
  events.message({ type: 'relay.grant', address, credential: client.current!.credential })
  await Promise.resolve()
  expect(client.current?.relay).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(2)
  saved.resolve()
  await vi.waitFor(() => expect(client.current?.relay).toBe(address))
  expect(send.mock.lastCall![0].type).toBe('phone.relaySaved')
  client.disconnect()
})
it('restores rejected text and photos without overwriting a newer draft, then retries with a new operation', async () => {
  const { client, events, send } = await connected()
  const key = launchKey('work')
  const draft = { project: 'work', text: '旧稿', execution: { routeId: 'pi' }, photos: [
    { file: 'p.jpg', size: 1, extension: 'jpg' as const },
  ] }
  client.local.messages.push({ key, draft, sent: true, id: 'old', attachments: ['handle'] })
  const next = { ...draft, photos: [], text: '新稿' }
  client.draft(key, next)
  events.message({ type: 'receipt', operationId: 'old', recordedAt: 1, digest: 'r',
    result: { status: 'rejected', reason: 'phone-worktree' } })
  const item = client.local.messages[0]
  expect(item.failure).toContain('独立工作树')
  expect(client.local.drafts[key]).toEqual(next)
  expect(item.attachments).toBeUndefined()
  client.restore(item)
  expect(client.local.drafts[key]).toEqual(draft)
  expect(item.draft).toEqual(next)
  client.restore(item)
  client.send(item.draft, undefined, item)
  expect(send.mock.lastCall![0].part.kind).toBe('begin')
  events.message({ type: 'phone.progress', id: send.mock.lastCall![0].id, received: 1, status: 'ready' })
  await vi.waitFor(()=>expect(send.mock.lastCall![0].type).toBe('command'))
  expect(send.mock.lastCall![0].operationId).not.toBe('old')
  expect(send.mock.lastCall![0].body.prompt).toBe('旧稿')
  expect(client.local.drafts[key]).toEqual(next)
  client.disconnect()
})
it('restores a locked session while checking receipts and drains offline edits once per turn', async () => {
  const { client, events, send } = await connected()
  client.view('s')
  const subscription = send.mock.lastCall![0].body.subscriptionId
  const cursor = { host: 'one', stream: 'session/s', seq: 1, generation: 1 }
  events.message({ type: 'phone.view', page: { type: 'agent.page', requestId: subscription, cursor,
    events: [{ cursor, kind: 'state', revision: 1, id: 'turn' }] }, results: {} })
  client.send({ text: 'first' }, session)
  const operationId = send.mock.lastCall![0].operationId
  client.pause()
  client.send({ text: 'edit' }, session)
  client.edit(client.local.messages[1], 'second')
  client.send({ text: 'withdraw' }, session)
  client.edit(client.local.messages[2])
  client.resume()
  const next = await welcome()
  expect(next.send.mock.calls.map(c => c[0].type)).toEqual(['hello', 'phone.organize', 'receipt.get','command'])
  expect(next.send.mock.calls[2][0].operationId).toBe(operationId)
  next.events.message({ type: 'receipt', operationId, recordedAt: 1, digest: 'done',
    result: { status: 'accepted', sessionId: 's', turnId: 'turn' } })
  expect(next.send.mock.calls.slice(3).map(c => c[0].body)).toMatchObject([
    { kind: 'subscribe', cursor: {...cursor,seq:0} }, { kind: 'resume', prompt: 'second' },
  ])
  next.events.message(summary)
  expect(next.send).toHaveBeenCalledTimes(5)
})

const request: Decision = { requestId: 'q', attemptId: 'a', revision: 1, turnId: 't', requestedAt: 10,
  prompt: { kind: 'question', text: '请选择', options: ['是', '否'] }, impact: '', risk: 'normal', state: { status: 'pending' } }
it('lets the next message through on receipt timeout and only checks the lost message on tap',async()=>{
  vi.useFakeTimers()
  const {client,send}=await connected()
  client.view('s')
  client.send({text:'first'},session)
  const id=send.mock.lastCall![0].operationId
  client.pause()
  client.send({text:'second'},session)
  client.resume()
  const next=await welcome()
  expect(next.send.mock.lastCall![0].body.kind).toBe('subscribe')
  expect(client.checking(id)).toBe(true)
  await vi.advanceTimersByTimeAsync(12000)
  expect(client.local.unconfirmed).toEqual([id])
  expect(next.send.mock.lastCall![0].body).toMatchObject({kind:'resume',prompt:'second'})
  client.checkReceipt(id)
  expect(next.send.mock.lastCall![0]).toEqual({type:'receipt.get',operationId:id})
  next.events.message({type:'receipt.error',operationId:id,code:'unknown'})
  expect(client.local.messages[0].failure).toContain('未查到')
  expect(next.send.mock.calls.filter(([frame])=>frame.body?.kind==='resume')).toHaveLength(1)
  client.disconnect()
})
it('rechecks timed-out messages and named actions once per reconnect without resending them',async()=>{
  vi.useFakeTimers()
  const {client}=await connected()
  client.send({text:'first'},session)
  client.stop(session)
  client.decide(request,{kind:'reply',text:'是'})
  const ids=[...Object.keys(client.local.pending),client.local.messages[0].id]
  expect(Object.values(client.local.pending).map(pendingTitle)).toEqual(['停止任务','回答'])
  client.pause()
  client.resume()
  await welcome()
  await vi.advanceTimersByTimeAsync(12000)
  expect(client.local.unconfirmed).toEqual(ids)
  expect(client.receiptsFor(session)).toEqual(ids.slice(0,2))
  expect(client.receiptsFor({...session,session:'other',attempt:'b'})).toEqual([])
  client.pause()
  client.resume()
  const next=await welcome()
  next.events.message(summary)
  expect(next.send.mock.calls.flatMap(([frame])=>frame.type==='receipt.get'?[frame.operationId]:[])).toEqual(ids)
  for(const operationId of ids)next.events.message({type:'receipt.error',operationId,code:'unknown'})
  expect(client.local.unconfirmed).toEqual([])
  expect(client.local.messages[0].failure).toContain('未查到')
  expect(next.send.mock.calls.some(([frame])=>frame.type==='command')).toBe(false)
  client.disconnect()
})
it('prioritizes a pending question over another alert for the same chat',async()=>{
  const {client,events}=await connected()
  client.view('s')
  const update={...summary,sessions:[session,{...session,session:'else',currentTurn:'t',state:'failed'}],
    decisions:[{sessionId:'s',decision:request},{sessionId:'else',decision:{...request,requestId:'q2'}}]}
  events.message(update)
  expect(client.alerts.map(a=>[a.session,a.text])).toEqual([['else','有问题等你回答']])
  client.dismissAlert()
  events.message(update)
  expect(client.alerts).toHaveLength(0)
  events.message({...update,decisions:[]})
  expect(client.alerts.map(a=>a.text)).toEqual(['任务失败'])
  client.view('else')
  expect(client.alerts).toHaveLength(0)
  client.disconnect()
})
it('stores all selected replies across a reload and tracks stop through confirmation',async()=>{
  const {client,send,events}=await connected()
  client.view('s')
  const h = client.timeline!
  h.rows.set('t', { id: 't', kind: 'state', cursor: h.cursor, revision: 1 })
  const items = [{ options: ['A', 'B'] }, { options: ['C', 'D'] }]
  h.activity.set('t', { type: 'phone.activity', turnId: 't', subscriptionId: 'sub', assets: [], steps: [],
    questions: [{ id: 'group', items }] })
  const key = JSON.stringify(['s', 't', 'group'])
  client.quickReply(session,key,[0,1],'选择')
  const confirm=()=>events.message({type:'receipt',recordedAt:1,digest:'r',operationId:send.mock.lastCall![0].operationId,result:{status:'accepted'}})
  confirm()
  client.stop(session)
  expect(client.stopping(session)).toBe(true)
  confirm()
  expect(client.stopping(session)).toBe(false)
  client.select(computer('two'))
  await welcome('two')
  client.select(computer('one'))
  await welcome()
  expect(client.replyState(key)).toEqual({selected:[0,1],sent:true,pending:false})
  client.disconnect()
})
it('asks only v28 hosts for a fresh session summary',async()=>{
  const {client,send}=await connected()
  client.refreshList()
  expect(send.mock.lastCall![0]).toMatchObject({type:'phone.organize',refresh:true})
  client.select(computer('two'))
  const old=await welcome('two',true,27)
  client.refreshList()
  expect(old.send.mock.lastCall![0]).not.toHaveProperty('refresh')
  client.disconnect()
})
it('resubscribes from the pending question so the timeline receives its decision after foregrounding', async () => {
  const { client, events, send } = await connected()
  client.view('s')
  const cursor = { host: 'one', stream: 'session/s', seq: 2, generation: 1 }
  const start = { ...cursor, seq: 1 }
  events.message({ type: 'phone.view', page: { type: 'agent.page', requestId: send.mock.lastCall![0].body.subscriptionId,
    cursor, events: [{ cursor: start, kind: 'state', revision: 1, id: 'turn' },
      { cursor, kind: 'result', revision: 2, id: 'q', ref: 'q', state: 'question' }] }, results: { q: JSON.stringify(request) } })
  client.pause()
  client.resume()
  const next = await welcome()
  expect(next.send.mock.lastCall![0].body).toMatchObject({ kind: 'subscribe', cursor: {...start,seq:0} })
  client.disconnect()
})
it('binds stop to the current attempt and never queues offline stop or approval', async () => {
  const { client, send } = await connected()
  client.stop(session)
  expect(send.mock.lastCall![0].body).toEqual({ kind: 'stop', target: { attemptId: 'a' } })
  client.pause()
  client.stop(session)
  expect(client.error).toContain('未送达')
  client.decide(request, { kind: 'approve', scope: 'once' })
  expect(client.error).toContain('未送达')
  expect(client.local.messages).toHaveLength(0)
  expect(Object.keys(client.local.pending)).toHaveLength(1)
})
it.each(['question', 'approval'])('shows the desktop winner for competing %s responses', async kind => {
  const { client, events, send } = await connected()
  const decision: Decision = kind === 'question' ? request : { ...request,
    prompt: { kind: 'approval', text: 'pwd', sessionApproval: false } }
  const answer = kind === 'question' ? { kind: 'reply', text: '是' } as const : { kind: 'approve', scope: 'once' } as const
  client.decide(decision, answer)
  client.decide(decision, answer)
  expect(send).toHaveBeenCalledTimes(3)
  const { body, operationId } = send.mock.lastCall![0]
  expect(body).toEqual({ kind: 'answer', decision: decisionKey(request), answer })
  events.message({ type: 'receipt', recordedAt: 1, digest: 'done', operationId, result: { status: 'alreadyDecided',
    result: { actorId: '电脑', decidedAt: 1, choice: kind === 'question' ? { kind: 'reply', text: '否' } : { kind: 'reject' } } } })
  expect(client.error).toContain('电脑')
  expect(client.busy(decision)).toBe(false)
})
it.each(['merge', 'discard'] as const)('submits only %s and the bound preview, rejecting superseded revisions', async kind => {
  const { client, send, events } = await connected()
  const preview = { artifactId: 't', branch: 'topic', head: 'abc', targetBranch: 'main', targetHead: '123' }
  const decision: Decision = { ...request, prompt: { kind: 'worktree', text: '确认', preview } }
  events.message({ ...summary, decisions: [{ sessionId: 's', decision }] })
  client.decide({ ...decision, revision: 2 }, { kind, preview })
  expect(client.error).toContain('预览已失效')
  expect(send).toHaveBeenCalledTimes(2)
  client.decide(decision, { kind, preview })
  expect(send.mock.lastCall![0].body).toEqual({ kind, decision: decisionKey(request), preview })
  expect(pendingTitle(Object.values(client.local.pending)[0])).toBe(kind==='merge'?'合并':'放弃合并')
  events.message({ type: 'phone.review', decision: decisionKey(request), state: 'rejected' })
  expect(client.error).toContain('预览已失效')
  events.message({ type: 'phone.review', decision: decisionKey(request), state: 'merged' })
  expect(client.error).toBe('')
  client.issue('当前发送失败')
  events.message({ type: 'phone.review', decision: decisionKey(request), state: 'discarded' })
  expect(client.error).toBe('当前发送失败')
})

afterEach(() => vi.useRealTimers())

it('times out a stale dial, retries automatically and reconnects immediately after Wi-Fi returns', async () => {
  vi.useFakeTimers()
  const client = new Client(() => {})
  client.select(computer('one'))
  const start = links.length
  const stale = links.at(-1)!
  await vi.advanceTimersByTimeAsync(6000)
  expect(client.cause).toBe('timeout')
  expect(client.connectionInfo[1]).toContain('Wi-Fi')
  await vi.advanceTimersByTimeAsync(1000)
  expect(links).toHaveLength(start + 1)
  await client.networkChanged(false)
  expect(client.cause).toBe('offline')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(links).toHaveLength(start + 1)
  await client.networkChanged(true)
  expect(links).toHaveLength(start + 2)
  await welcome()
  stale.events.closed('verification')
  expect(client.online).toBe(true)
  expect(client.cause).toBeUndefined()
  client.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels old timers on immediate retry, suspends in background and respects manual disconnect', async () => {
  vi.useFakeTimers()
  const client = new Client(() => {})
  client.select(computer('one'))
  links.at(-1)!.events.closed('refused')
  await vi.advanceTimersByTimeAsync(0)
  expect(client.cause).toBe('refused')
  const count = links.length
  client.retryNow()
  await vi.advanceTimersByTimeAsync(2000)
  expect(links).toHaveLength(count + 1)
  client.pause()
  await client.networkChanged(false)
  await client.networkChanged(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(links).toHaveLength(count + 1)
  client.resume()
  expect(links).toHaveLength(count + 2)
  client.disconnect()
  client.resume()
  await client.networkChanged(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(links).toHaveLength(count + 2)
  expect(client.cause).toBeUndefined()
})

it('allows a delayed LAN heartbeat and recovers a silently dropped socket', async () => {
  vi.useFakeTimers()
  const { client, events, send } = await connected()
  const count = links.length
  await vi.advanceTimersByTimeAsync(22_600)
  expect(send.mock.calls.filter(([frame]) => frame.type === 'phone.probe')).toHaveLength(2)
  events.message({ type: 'phone.probe' })
  await vi.advanceTimersByTimeAsync(17_400)
  expect(client.online).toBe(true)
  await vi.advanceTimersByTimeAsync(5000)
  expect(links).toHaveLength(count + 1)
  expect(client.online).toBe(false)
  await welcome()
  expect(client.online).toBe(true)
  client.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

it('retries a connection that authenticated but never sent the first summary', async () => {
  vi.useFakeTimers()
  const client = new Client(() => {})
  client.select(computer('one'))
  const count = links.length
  await welcome('one', false)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(client.cause).toBe('sync')
  await vi.advanceTimersByTimeAsync(1000)
  expect(links).toHaveLength(count + 1)
  await welcome()
  expect(client.online).toBe(true)
  client.disconnect()
})

it('does not loop on an incompatible version and allows an explicit retry', async () => {
  vi.useFakeTimers()
  const client = new Client(() => {})
  client.select(computer('one'))
  const count = links.length
  links.at(-1)!.events.message({ type: 'incompatible', versions: { min: 1, max: 2 } })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(client.cause).toBe('version')
  expect(client.reconnecting).toBe(false)
  expect(links).toHaveLength(count)
  client.retryNow()
  await welcome()
  expect(client.online).toBe(true)
  client.disconnect()
})

it('ignores losing relay failures and preserves queued work across network changes', async () => {
  vi.useFakeTimers()
  const client = new Client(() => {})
  client.select({ ...computer('one'), relay: 'wss://relay.example.com/clef' })
  const count = links.length
  client.draft('s', { text: '本地草稿' })
  links.at(-1)!.events.closed('unavailable')
  await vi.advanceTimersByTimeAsync(0)
  expect(client.cause).toBeUndefined()
  links.at(-2)!.events.closed('unreachable')
  await vi.advanceTimersByTimeAsync(0)
  expect(client.cause).toBe('unreachable')
  await client.networkChanged(true)
  expect(links).toHaveLength(count + 2)
  await welcome()
  expect(client.local.drafts.s.text).toBe('本地草稿')
  client.disconnect()
})

it('queues a busy session immediately, keeps other sessions usable and restores a cancelled retry', async () => {
  const {client,events,send} = await connected()
  const running = {...session,state:'running'}
  events.message({...summary,sessions:[running,{...session,session:'other'}]})
  const draft = {text:'正文',photos:[{file:'p',name:'原名.ts',size:5,extension:'ts'}]}
  client.send(draft,running)
  const m = client.local.messages[0]
  const begin = send.mock.lastCall![0]
  expect(begin.part.name).toBe('原名.ts')
  client.send({text:'继续'},{...session,session:'other'})
  expect(send.mock.lastCall![0].body).toMatchObject({kind:'resume',mode:'queue',sessionId:'other'})
  events.message({type:'phone.progress',id:begin.id,received:0,status:'failed',reason:'电脑无法写入文件'})
  await vi.waitFor(()=>expect(m.failure).toContain('原名.ts'))
  client.retryFile(m,false)
  expect(client.transfers.get(m)?.current).toBe(draft.photos[0])
  client.cancelUpload(m)
  expect(client.local.drafts.s).toEqual(draft)
  client.disconnect()
})

it('uploads offline attachments in order without leaking new fields to v27', async () => {
  const {client} = await connected()
  client.pause()
  client.send({text:'',photos:[{name:'日志.log',file:'p',extension:'log',size:3}]},session)
  client.send({text:'随后'},session)
  const id = client.local.messages[0].id
  client.resume()
  const {send,events} = await welcome('one',true,27)
  const begin = send.mock.lastCall![0]
  expect(begin.part.kind).toBe('begin')
  expect(begin.part).not.toHaveProperty('name')
  events.message({type:'phone.progress',id:begin.id,received:3,status:'ready'})
  await vi.waitFor(()=>expect(send.mock.lastCall![0].operationId).toBe(id))
  expect(send.mock.lastCall![0].body.attachments).toEqual([begin.id])
  events.message({type:'receipt',operationId:id,digest:'ok',recordedAt:1,result:{status:'accepted',sessionId:'s',turnId:'t'}})
  expect(client.local.messages[0]).toMatchObject({sent:false,draft:{text:'随后'}})
  events.message({...summary,sessions:[{...session,state:'succeeded'}]})
  expect(send.mock.lastCall![0].body.prompt).toBe('随后')
  client.disconnect()
})

it('keeps the connection through background upload until the busy session accepts the message', async () => {
  const {client,events,send} = await connected()
  const busy = {...session,state:'running'}
  events.message({...summary,sessions:[busy]})
  client.view('s')
  client.send({text:'',photos:[{file:'图',extension:'jpg',name:'图.jpg',size:10}]},busy)
  const begin = send.mock.lastCall![0]
  const background = {beginUpload:()=>new Promise<void>(()=>{}),endUpload:vi.fn()}
  client.pause(background)
  events.message({type:'phone.progress',id:begin.id,status:'ready',received:10,revision:'a'.repeat(64),name:'图.jpg'})
  await vi.waitFor(()=>expect(send.mock.lastCall![0].body).toMatchObject({kind:'resume',mode:'queue',prompt:''}))
  expect(client.online).toBe(true)
  events.message({type:'receipt',operationId:send.mock.lastCall![0].operationId,digest:'ok',recordedAt:1,
    result:{status:'accepted',state:'queued',sessionId:'s',turnId:'t'}})
  expect(background.endUpload).toHaveBeenCalledOnce()
  expect(client.local.prompts.t).toBe('')
  expect(client.inputs('t')?.assets[0].name).toBe('图.jpg')
  client.disconnect()
})

it('keeps a busy v27 conversation visible locally until idle before starting its upload',async()=>{
  const {client}=await connected()
  client.select(computer('two'))
  const {events,send}=await welcome('two',true,27)
  const busy={...session,state:'running'}
  events.message({...summary,sessions:[busy]})
  client.send({text:'等一下',photos:[{file:'p',size:7,extension:'jpg'}]},busy)
  expect(client.local.messages[0]).toMatchObject({sent:false,draft:{text:'等一下'}})
  expect(send.mock.calls.some(([m])=>m.type==='phone.upload')).toBe(false)
  events.message(summary)
  expect(send.mock.lastCall![0]).toMatchObject({type:'phone.upload',part:{kind:'begin'}})
  client.disconnect()
})

it('expands a numbered draft at send time and rejects a quick reply answered elsewhere', async () => {
  const { client, send } = await connected()
  client.view('s')
  const h = client.timeline!
  h.rows.set('t', { id: 't', kind: 'state', cursor: h.cursor, revision: 1 })
  h.activity.set('t', { type: 'phone.activity', turnId: 't', subscriptionId: 'sub', assets: [], steps: [],
    questions: [{ id: 'q', items: [{ options: ['蓝色', '绿色'] }] }] })
  expect(client.canReply(session)).toBe(true)
  expect(client.showQuestions({...session,state:'archived'})).toBe(false)
  expect(client.showQuestions({...session,closed:true,parentSessionId:'parent'})).toBe(false)
  expect(client.showQuestions({...session,continuation:true})).toBe(false)
  h.steers.set('t', [{ messageId: 'other', prompt: '蓝色', afterMessageId: 'q' }])
  expect(client.canReply(session)).toBe(false)
  client.send({ text: '２' }, { ...session, state: 'running' }, undefined, 'steer')
  expect(send.mock.lastCall![0]).toMatchObject({ body: { prompt: '绿色', mode: 'steer' } })
  client.disconnect()
})

it('declares once per subscription and keeps pushed process pages separate from chunked reads',async()=>{
  const {client,events,send}=await connected()
  client.view('s')
  const subscriptionId = send.mock.lastCall![0].body.subscriptionId
  const cursor = {host:'one',stream:'session/s',seq:1,generation:1}
  const page = {type:'agent.page',requestId:subscriptionId,cursor,events:[{id:'t',kind:'state',cursor,revision:1}]}
  events.message({type:'phone.view',page,results:{t:'请求'}})
  events.message({type:'phone.view',page:{...page,events:[]},results:{}})
  expect(send.mock.calls.filter(([m])=>m.ref==='process/')).toHaveLength(1)
  const item={type:'phone.item',subscriptionId}
  events.message({...item,ref:'process/',text:''})
  const ref='segment/0/t'
  client.read(ref)
  expect(send.mock.lastCall![0]).toMatchObject({type:'phone.read',ref})
  events.message({...item,ref,text:'[',more:true})
  expect(send.mock.lastCall![0]).toMatchObject({type:'phone.read',ref,offset:1})
  const process={segments:[{messageId:'m',text:'核对',counts:[],images:['0']}],finalStart:1,collapsible:false}
  const body=JSON.stringify(process)
  events.message({...item,ref:'process/t',text:body.slice(0,8),more:true})
  events.message({...item,ref:'process/t',text:body.slice(8),offset:8})
  events.message({...item,ref,text:'{"id":"a"}]',offset:1})
  expect(sessionTurns(client.timeline!)[0].segments[0]).toMatchObject({text:'核对',steps:[{id:'a'}]})
  client.read('picture/0/t')
  events.message({...item,ref:'picture/0/t',text:'{"id":"new"}'})
  expect(client.timeline!.pictures.get('picture/0/t')?.id).toBe('new')
  client.view('other')
  events.message({...item,ref:'process/t',text:'{}'})
  expect(client.timeline!.processes.size).toBe(0)
  client.view('s')
  expect(client.timeline!.pictures.size).toBe(0)
  expect(client.timeline!.processes.get('t')).toEqual(process)
  const resumed=send.mock.lastCall![0].body.subscriptionId
  events.message({type:'phone.view',page:{...page,requestId:resumed},results:{}})
  events.message({...item,subscriptionId:resumed,ref:'process/',text:''})
  const loaded=client.requestItem(ref)
  expect(send.mock.lastCall![0]).toMatchObject({subscriptionId:resumed,ref})
  events.message({...item,subscriptionId:resumed,ref,text:'[{"id":"new"}]'})
  await loaded
  expect(sessionTurns(client.timeline!)[0].segments[0].steps).toEqual([{id:'new'}])
  client.disconnect()
})

it('falls back to one step group when a v31 computer rejects the process declaration',async()=>{
  const {client,events,send}=await connected()
  client.view('s')
  const subscriptionId = send.mock.lastCall![0].body.subscriptionId
  const cursor = {host:'one',stream:'session/s',seq:2,generation:1}
  events.message({type:'phone.view',page:{type:'agent.page',requestId:subscriptionId,cursor,
    events:[{id:'t',kind:'state',cursor:{...cursor,seq:1},revision:1},
      {id:'o',kind:'result',cursor,revision:2,state:'completion'}]},results:{t:'核对',o:'没有问题'}})
  events.message({type:'phone.item',subscriptionId,ref:'process/',text:'',failed:true})
  events.message({type:'phone.activity',subscriptionId,turnId:'t',assets:[],steps:[
    {id:'a',tool:'Read',detail:'work.ts',title:'调用工具',state:'done'},
    {id:'b',title:'运行命令',state:'done',command:'git push'}]})
  expect(client.online).toBe(true)
  expect(sessionTurns(client.timeline!)[0]).toMatchObject({
    finalStart:1,collapsible:true,result:['没有问题'],segments:[
      {counts:[{category:'read',count:1},{category:'push',count:1}]},{text:'没有问题'}]})
  client.disconnect()
})

it('shows only the current subscription branch and clears it on detach or session change',async()=>{
  const {client,events}=await connected()
  client.view('s')
  const subscriptionId=client.currentSubscription!
  events.message({type:'phone.branch',subscriptionId,branch:'fix/插话'})
  expect(client.branch).toBe('fix/插话')
  events.message({type:'phone.branch',subscriptionId})
  expect(client.branch).toBeUndefined()
  events.message({type:'phone.branch',subscriptionId,branch:'main'})
  client.view('other')
  events.message({type:'phone.branch',subscriptionId,branch:'old'})
  expect(client.branch).toBeUndefined()
  client.disconnect()
})

it('correlates optional external process metadata with the requested history page',async()=>{
  const {client,events,send}=await connected()
  events.message({...summary,sessions:[{...session,session:'external',external:true}]})
  client.view('external')
  const history=client.history('external')
  const request=send.mock.lastCall![0].request
  expect(request).toMatch(/^process\//)
  const data=JSON.stringify({pictures:{0:{0:['a.png']}}})
  events.message({type:'phone.result',request,data:data.slice(0,8),more:true})
  events.message({type:'phone.result',request,data:data.slice(8),more:false})
  events.message({type:'phone.external',request,session:'external',state:'busy',branch:'feature/phone',messages:[],next:null,
    turns:[{number:0,status:'completed',answer:'结果',files:[],operations:1,fileCount:0,omittedOperations:0,
      omittedFiles:0,omittedProcess:0,processCount:1,
      process:[{kind:'tool',tool:{name:'Read',summary:'a.png',status:'done'}}]}]})
  const result=externalTurn((await history)!.turns![0])
  expect(client.branch).toBe('feature/phone')
  expect(result.segments[0]).toMatchObject({images:['a.png'],counts:[{category:'read',count:1}]})
  client.disconnect()
})

it('queries the selected checkout on v40 and preserves read-only branch display on v39',async()=>{
  const {client,send,events}=await connected()
  client.view('s')
  const action={kind:'gitStatus',session:'s'} as const
  const pending=client.tool(action)
  const frame=send.mock.lastCall![0]
  expect(frame).toMatchObject({type:'phone.action',action})
  events.message({type:'phone.result',request:frame.request,data:'{"branch":"feature/v9"}',more:false})
  await pending
  expect(client.branch).toBe('feature/v9')
  client.select(computer('two'))
  const old=await welcome('two',true,39)
  client.view('s')
  old.events.message({type:'phone.branch',subscriptionId:client.currentSubscription!,branch:'main'})
  expect(client.branch).toBe('main')
  await expect(client.tool(action)).rejects.toThrow('请升级电脑端')
  expect(old.send).not.toHaveBeenCalledWith(expect.objectContaining({action}))
  client.disconnect()
})

it('requests quota only after negotiating v34 and rejects an older host without sending',async()=>{
  const {client,send,events}=await connected()
  const action={kind:'quota',routeId:'custom',serviceId:'two',model:'same'} as const
  const pending=client.tool(action)
  const frame=send.mock.lastCall![0]
  expect(frame).toMatchObject({type:'phone.action',action})
  events.message({type:'phone.result',request:frame.request,data:'[]',more:false})
  expect(await pending).toEqual([])
  client.select(computer('two'))
  const old=await welcome('two',true,33)
  expect(client.supportsQuota).toBe(false)
  await expect(client.tool(action)).rejects.toThrow()
  expect(old.send).not.toHaveBeenCalledWith(expect.objectContaining({action}))
  client.disconnect()
})

const background = { beginUpload: async () => {}, endUpload() {} }
it('keeps a healthy socket over a short app switch and probes on return', async () => {
  vi.useFakeTimers()
  const { client, events, send } = await connected()
  const count = links.length
  client.pause(background)
  events.message(summary)
  await vi.advanceTimersByTimeAsync(3000)
  client.resume()
  expect(send).toHaveBeenLastCalledWith({ type: 'phone.probe' })
  events.message({ type: 'phone.probe' })
  await vi.advanceTimersByTimeAsync(12000)
  expect(client.online).toBe(true)
  expect(links.length).toBe(count)
  client.disconnect()
})
it('recovers after a long background stay without showing a stale disconnect during sync', async () => {
  vi.useFakeTimers()
  const { client } = await connected()
  const count = links.length
  client.pause(background)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(client.online).toBe(false)
  expect(links.length).toBe(count)
  client.resume()
  expect(client.connectionInfo[0]).toContain('正在恢复连接')
  const { events } = await welcome('one', false)
  expect(client.connectionInfo[0]).toContain('正在恢复连接')
  events.message(summary)
  expect(client.online).toBe(true)
  client.disconnect()
})
it('waits until foreground after a socket loss in background', async () => {
  vi.useFakeTimers()
  const { client, events } = await connected()
  const count = links.length
  client.pause(background)
  events.closed('interrupted')
  await vi.advanceTimersByTimeAsync(4000)
  expect(links.length).toBe(count)
  client.resume()
  expect(links.length).toBe(count + 1)
  expect(client.cause).toBeUndefined()
  await welcome()
  client.disconnect()
})

it('expires the hold by wall clock after iOS freezes timers and waits for connectivity', async () => {
  vi.useFakeTimers()
  const { client } = await connected()
  const count = links.length
  client.pause(background)
  await client.networkChanged(false)
  vi.setSystemTime(Date.now() + 30_000)
  client.resume()
  expect(client.online).toBe(false)
  expect(client.cause).toBe('offline')
  expect(client.canRetry).toBe(false)
  expect(links.length).toBe(count)
  await client.networkChanged(true)
  expect(client.recovering).toBe(true)
  expect(client.canRetry).toBe(false)
  await vi.advanceTimersByTimeAsync(6000)
  expect(client.cause).toBe('timeout')
  expect(client.canRetry).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  await welcome()
  expect(client.online).toBe(true)
  expect(client.connectionLog.join(' ')).not.toContain('127.0.0.1')
  client.disconnect()
})

it('allows a slow mesh handshake and replaces an unresponsive foreground socket', async () => {
  vi.useFakeTimers()
  const client = new Client(() => {})
  client.select({ ...computer('one'), address: 'ws://100.100.1.2:1234' })
  const count = links.length
  await vi.advanceTimersByTimeAsync(3000)
  await welcome()
  expect(client.online).toBe(true)
  client.pause(background)
  client.resume()
  await vi.advanceTimersByTimeAsync(5000)
  expect(links.length).toBe(count + 1)
  expect(client.recovering).toBe(true)
  expect(client.canRetry).toBe(false)
  await welcome()
  expect(client.online).toBe(true)
  client.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([false,true])('binds follow-ups and the draft to the first upload even when summary comes first = %s',async early=>{
  const {client,events,send}=await connected()
  client.project('work')
  const execution={routeId:'codex',permissionMode:'ask'}
  const first=client.send({text:'图',project:'work',execution,photos:[{file:'p',size:10,extension:'jpg'}]})
  const upload=send.mock.lastCall![0]
  const picker=client.attachmentTarget(launchKey('work'))
  client.send({text:'补充',project:'work',execution})
  client.draft(launchKey('work'),{text:'未发送',project:'work',execution})
  events.message({type:'phone.progress',id:upload.id,status:'ready',received:10,revision:'a'.repeat(64),name:'图.jpg'})
  await vi.waitFor(()=>expect(send.mock.lastCall![0].operationId).toBe(first))
  const list={...summary,sessions:[session,{...session,session:'created',attempt:'a2',state:'running'}]}
  if(early)events.message(list)
  events.message({type:'receipt',operationId:first,recordedAt:1,digest:'done',result:{status:'accepted',sessionId:'created',turnId:'t'}})
  if(!early)events.message(list)
  const commands=send.mock.calls.map(([m])=>m.body).filter(b=>['dispatch','resume'].includes(b?.kind))
  expect(commands).toMatchObject([{kind:'dispatch'},{kind:'resume',sessionId:'created',attemptId:'a2',prompt:'补充'}])
  expect(client.local.drafts.created?.text).toBe('未发送')
  expect(picker()).toBe('created')
  expect(client.selected).toBe('created')
  client.disconnect()
})

it('queries stalled online actions once and accepts a late receipt without duplicate sends',async()=>{
  vi.useFakeTimers()
  const {client,send,events}=await connected()
  const id=client.send({text:'first'},session)!
  client.send({text:'second'},session)
  client.stop(session)
  const stop=send.mock.lastCall![0].operationId
  await vi.advanceTimersByTimeAsync(8000)
  expect(send.mock.calls.filter(([m])=>m.type==='receipt.get').map(([m])=>m.operationId)).toEqual([id,stop])
  await vi.advanceTimersByTimeAsync(12000)
  events.message({type:'phone.probe'})
  expect(client.local.unconfirmed).toContain(id)
  expect(send.mock.calls.filter(([m])=>m.body?.kind==='resume').map(([m])=>m.body.prompt)).toEqual(['first','second'])
  events.message({type:'receipt',operationId:id,recordedAt:1,digest:'r',result:{status:'accepted',sessionId:'s',turnId:'t'}})
  expect(client.local.unconfirmed).not.toContain(id)
  client.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

it('never dispatches another new chat when the first receipt is uncertain',async()=>{
  vi.useFakeTimers()
  const {client,send,events}=await connected()
  const id=client.send({text:'first',project:'work'})!
  client.send({text:'second',project:'work'})
  await vi.advanceTimersByTimeAsync(8000)
  events.message({type:'receipt.error',code:'unknown',operationId:id})
  expect(client.local.unconfirmed).toContain(id)
  expect(send.mock.calls.filter(([m])=>m.body?.kind==='dispatch')).toHaveLength(1)
  client.disconnect()
})

it('retains missing drafts and pending followups but waits for the matching session before sending',async()=>{
  const {client}=await connected()
  client.view('s')
  client.pause()
  client.send({text:'queued'},session)
  client.draft('s',{text:'draft'})
  client.draft('external/ext',{text:'external draft'})
  client.resume()
  const {events,send}=await welcome('one',false)
  events.message({...summary,sessions:[]})
  expect(client.local.messages).toHaveLength(1)
  expect(send.mock.calls.some(([m])=>m.body?.kind==='resume')).toBe(false)
  events.message(summary)
  expect(client.local.drafts.s.text).toBe('draft')
  expect(client.local.drafts['external/ext'].text).toBe('external draft')
  expect(send.mock.lastCall![0].body).toMatchObject({kind:'resume',sessionId:'s',prompt:'queued'})
  client.disconnect()
})

it('opens a session link without pairing, including a turn before the first summary',async()=>{
  const {client}=await connected()
  client.openSessionLink('s','turn-1')
  expect(client.selected).toBe('s')
  expect(client.jump).toBe('turn-1')
  client.select(computer('two'))
  client.openSessionLink('s','turn-2')
  await welcome('two')
  expect(client.selected).toBe('s')
  expect(client.jump).toBe('turn-2')
  expect(client.pairing).toBe(false)
  client.disconnect()
})

it('expires a stalled history read and ignores the late response',async()=>{
  vi.useFakeTimers()
  const {client,events,send}=await connected()
  const result=client.history('ext')
  const request=send.mock.lastCall![0].request
  await vi.advanceTimersByTimeAsync(12000)
  events.message({type:'phone.external',request,session:'ext',state:'busy',messages:[],next:null})
  expect(await result).toBeUndefined()
  client.disconnect()
})

it('restores one bounded preview and its reading anchor only after matching the computer and session',async()=>{
  const {client,events}=await connected()
  client.view('s')
  const cursor={host:'one',stream:'session/s',seq:2,generation:1}
  events.message({type:'phone.view',page:{type:'agent.page',requestId:client.currentSubscription,cursor,
    events:[{id:'t',kind:'state',cursor:{...cursor,seq:1},revision:1},
      {id:'o',kind:'result',cursor,revision:2,state:'completion'}]},results:{t:'问题\n附件 · /private/movie.mov',o:'答'.repeat(900)}})
  const position={anchor:'t',offset:225,inset:19}
  Object.assign(client.timeline!.position,position)
  client.pause()
  expect(client.local.lastChat?.lines).toEqual([{user:'问题',answer:'答'.repeat(600)+'…'}])
  client.select(computer('two'),true)
  expect(client.coldPreview).toBeUndefined()
  client.select(computer('one'),true)
  expect(client.coldPreview?.session).toBe('s')
  expect(client.selected).toBeUndefined()
  client.resume()
  const sync=await welcome()
  expect(client.selected).toBe('s')
  expect(client.timeline?.position).toEqual(position)
  expect(sync.send.mock.calls.filter(([m])=>m.body?.kind==='subscribe')).toHaveLength(1)
  client.view()
  expect(client.local.lastChat).toBeUndefined()
  client.disconnect()
})

it('does not restore a missing session or persist an external ticket, and lets a link override resume',async()=>{
  const {client,events}=await connected()
  const ext={...session,session:'ext',external:true}
  events.message({...summary,sessions:[session,ext]})
  client.view('ext')
  client.recentExternal.set('ext',{session:'ext',type:'phone.external',request:'r',state:'available',ticket:'secret',
    position:{anchor:'0',offset:54},messages:[{role:'user',text:'hi'},{role:'assistant',text:'hello'}],next:null})
  client.pause()
  expect(client.local.lastChat?.lines).toEqual([{user:'hi',answer:'hello'}])
  expect(JSON.stringify(client.local.lastChat)).not.toContain('secret')
  client.select(computer('two'))
  client.select(computer('one'),true)
  client.resume()
  await welcome()
  expect(client.selected).toBeUndefined()
  expect(client.coldPreview).toBeUndefined()
  client.select(computer('two'))
  client.select(computer('one'),true)
  client.openSessionLink('s','link')
  const other=await welcome('one',false)
  other.events.message({...summary,sessions:[session,ext]})
  expect(client.selected).toBe('s')
  expect(client.jump).toBe('link')
  client.disconnect()
})

it('keeps a stalled video retry scoped to the active file and ignores late progress',async()=>{
  vi.useFakeTimers()
  const {client,events,send}=await connected()
  client.send({text:'检查',photos:[{name:'图.jpg',file:'p',size:4,extension:'jpg'},
    {name:'录屏.mov',file:'v',size:5,extension:'mov'}]},session)
  const first=send.mock.lastCall![0].id
  events.message({type:'phone.progress',id:first,status:'ready',received:4})
  await vi.advanceTimersByTimeAsync(0)
  const original=send.mock.lastCall![0].id
  const message=client.local.messages[0]
  await vi.advanceTimersByTimeAsync(20000)
  const current=send.mock.lastCall![0]
  events.message({type:'phone.probe'})
  expect(current).toMatchObject({type:'phone.upload',part:{kind:'begin',name:'录屏.mov'}})
  expect(current.id).not.toBe(original)
  events.message({type:'phone.progress',id:original,status:'ready',received:5})
  await vi.advanceTimersByTimeAsync(20000)
  expect(message.failedFile).toBe(1)
  expect(message.failure).toContain('录屏.mov')
  client.retryFile(message,false)
  const last=send.mock.lastCall![0].id
  events.message({type:'phone.progress',id:last,status:'ready',received:5})
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.lastCall![0].body.attachments).toEqual([first,last])
  client.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels obsolete external reads without accepting stale branch data',async()=>{
  const {client,events,send}=await connected()
  events.message({...summary,sessions:[{...session,session:'ext',external:true}]})
  client.view('ext')
  const stop=new AbortController()
  const job=client.history('ext',0,undefined,undefined,undefined,stop.signal)
  const request=send.mock.lastCall![0].request
  stop.abort()
  events.message({type:'phone.external',session:'ext',state:'busy',request,branch:'old',messages:[],next:null})
  expect(await job).toBeUndefined()
  expect(client.branch).toBeUndefined()
  client.disconnect()
})

it('clears recovered alerts and never announces diagnostics, passive reviews or background agent failures',async()=>{
  const {client,events}=await connected()
  client.view('s')
  const peer={...session,session:'else',currentTurn:'first',checksFailed:true}
  const child={...peer,session:'child',parentSessionId:'else',state:'failed',currentTurn:'worker'}
  const preview={artifactId:'t',branch:'topic',head:'abc',targetBranch:'main',targetHead:'123'}
  const decision:Decision={...request,prompt:{kind:'worktree',text:'确认',preview}}
  events.message({...summary,sessions:[session,peer,child],decisions:[{sessionId:'else',decision}]})
  expect(client.alerts).toEqual([])
  expect(client.needs.sessions.size).toBe(0)
  events.message({...summary,sessions:[session,{...peer,state:'failed'}]})
  expect(client.alerts.map(a=>a.text)).toEqual(['任务失败'])
  events.message({...summary,sessions:[session,{...peer,state:'running',currentTurn:'next'}]})
  expect(client.alerts).toEqual([])
  events.message({...summary,sessions:[session,{...peer,state:'waiting'}],decisions:[{sessionId:'else',decision:request}]})
  expect(client.alerts.map(a=>a.text)).toEqual(['有问题等你回答'])
  client.note(client.alerts[0].key)
  expect(client.alerts).toEqual([])
  client.disconnect()
})

const temporaryDraft={text:'临时问题',project:'clef:temporary',execution:{routeId:'codex',permissionMode:'full-access'}}
const accepted=(operationId:string)=>({type:'receipt',operationId,digest:'ok',recordedAt:1,
  result:{status:'accepted',sessionId:'s',turnId:'t'}})

it('opens a Mac Chat receipt without replacing the Task project or its draft',async()=>{
  const {client,events}=await connected()
  client.project('work')
  client.draft(launchKey('work'),{text:'项目草稿'})
  const task=launchKey(temporaryDraft.project)
  client.draft(task,{text:'临时工作区草稿'})
  client.launchKey=launchKey(temporaryDraft.project,true)
  client.draft(client.launchKey,temporaryDraft)
  const first=client.send(temporaryDraft,undefined,undefined,'queue',client.launchKey)!
  expect(client.local.messages[0].key).toBe('chat:clef:temporary')
  expect(client.local.drafts[client.launchKey]).toEqual({text:'',project:temporaryDraft.project})
  expect(client.local.drafts[task].text).toBe('临时工作区草稿')
  events.message(accepted(first))
  expect(client.selected).toBe('s')
  expect(client.local.project).toBe('work')
  expect(client.local.drafts[launchKey('work')].text).toBe('项目草稿')
  client.disconnect()
})

it('retains a read-only conversation on exit without changing normal permissions, drafts or media',async()=>{
  const {client,events,send,disk}=await connected()
  const normal=launchKey(temporaryDraft.project)
  client.draft(normal,{text:'普通草稿'})
  client.beginEphemeral()
  const key=client.ephemeral!.key
  expect(key).toMatch(/^ephemeral:/)
  client.draft(key,temporaryDraft)
  expect(client.local.drafts[key]).toBeUndefined()
  const first=client.send(temporaryDraft)!
  expect(send.mock.lastCall![0].body.execution.permissionMode).toBe('read-only')
  expect(disk.get('one-device')?.ephemeralOp).toBe(first)
  client.draft(key,{text:'临时草稿'})
  events.message(accepted(first))
  expect(client.selected).toBe('s')
  expect(client.visibleSummary.sessions).toEqual([])
  expect(client.drafts.s.text).toBe('临时草稿')
  client.local.retrieved={op:{session:'s',draft:{text:'临时取回'}}}
  client.send({text:'临时排队'},session)
  client.draft('s',{text:'临时编辑'})
  client.pause()
  expect(client.local.lastChat).toBeUndefined()
  expect(JSON.stringify(disk.get('one-device'))).not.toMatch(/临时/)
  expect(disk.get('one-device')?.ephemeralIds).toEqual(['s'])
  client.closeEphemeral()
  expect(client.ephemeralOpen).toBe(false)
  expect(client.selected).toBeUndefined()
  expect(client.visibleSummary.sessions).toEqual([])
  expect(client.mediaKey).toBe('one-device')
  expect(client.drafts[normal].text).toBe('普通草稿')
  client.send(temporaryDraft)
  expect(client.local.messages.at(-1)).toMatchObject({key:normal,draft:{execution:{permissionMode:'full-access'}}})
  client.beginEphemeral()
  expect(client.selected).toBe('s')
  expect(client.mediaKey).toBe('ephemeral:one-device')
  expect(client.drafts.s.text).toBe('临时编辑')
  client.disconnect()
})

it('binds a late temporary receipt in the background without opening it or replacing a normal draft',async()=>{
  const {client,events,disk}=await connected()
  client.beginEphemeral()
  const id=client.send(temporaryDraft)!
  client.draft(client.ephemeral!.key,{text:'临时续写'})
  client.closeEphemeral()
  const normal=launchKey('work')
  client.draft(normal,{text:'正常编辑'})
  events.message(accepted(id))
  expect(client.selected).toBeUndefined()
  expect(client.drafts).toEqual({[normal]:{text:'正常编辑'}})
  expect(client.ephemeral!.drafts.s.text).toBe('临时续写')
  expect(JSON.stringify(disk.get('one-device'))).not.toContain('临时')
  client.select(computer('two'))
  expect(client.ephemeral).toBeUndefined()
  expect(disk.get('one-device')?.pendingDeletes).toEqual(['s'])
  client.disconnect()
})

it('recovers a pending launch by ID after restart without saving its message',async()=>{
  const first=await connected()
  first.client.beginEphemeral()
  const id=first.client.send(temporaryDraft)!
  first.client.disconnect()
  const {client,events,send}=await connected(first.disk)
  expect(send).toHaveBeenCalledWith({type:'receipt.get',operationId:id})
  events.message(accepted(id))
  expect(client.selected).toBeUndefined()
  expect(client.visibleSummary.sessions).toEqual([])
  client.beginEphemeral()
  expect(client.selected).toBe('s')
  client.disconnect()
})

it('deletes a late launch receipt without opening or binding the ordinary draft',async()=>{
  const {client,events,send,disk,removePhoto}=await connected()
  client.beginEphemeral()
  const first=client.send(temporaryDraft)!
  client.send({...temporaryDraft,text:'临时排队'})
  const photo={file:'draft.jpg',size:3,extension:'jpg' as const}
  client.draft(client.ephemeral!.key,{text:'临时草稿',photos:[photo]})
  client.destroyEphemeral()
  expect(removePhoto).toHaveBeenCalledWith(photo)
  expect(client.local.messages).toEqual([])
  expect(disk.get('one-device')?.pendingDeleteOps).toEqual([first])
  events.message({type:'receipt.error',operationId:first,code:'unknown'})
  events.message(accepted(first))
  expect(client.selected).toBeUndefined()
  expect(client.local.launches).toBeUndefined()
  expect(client.local.pendingDeleteOps).toEqual([])
  expect(client.local.pendingDeletes).toEqual(['s'])
  const frame=send.mock.lastCall![0]
  expect(frame.action).toEqual({kind:'delete',session:'s'})
  events.message({type:'phone.result',request:frame.request,data:'{"deleted":["s"]}',more:false})
  await Promise.resolve()
  expect(client.local.pendingDeletes).toEqual([])
  expect(client.visibleSummary.sessions).toEqual([])
  client.disconnect()
})

it('hides an offline deletion from pending decisions and retries on reconnect',async()=>{
  const {client,events,disk}=await connected()
  client.beginEphemeral()
  events.message(accepted(client.send(temporaryDraft)!))
  events.message({...summary,sessions:[{...session,state:'waiting'}],decisions:[{sessionId:'s',decision:request}]})
  expect(client.needs.requests).toEqual([])
  client.pause()
  client.destroyEphemeral()
  expect(disk.get('one-device')?.pendingDeletes).toEqual(['s'])
  expect(client.visibleSummary.sessions).toEqual([])
  client.resume()
  const {send}=await welcome()
  expect(send).toHaveBeenCalledWith(expect.objectContaining({action:{kind:'delete',session:'s'}}))
  expect(client.selected).toBeUndefined()
  client.disconnect()
})


it('resumes a retained temporary session after cold start and deletes only on reset',async()=>{
  const first=await connected()
  first.client.beginEphemeral()
  first.events.message(accepted(first.client.send(temporaryDraft)!))
  first.client.disconnect()
  const {client,send}=await connected(first.disk)
  expect(client.coldPreview).toBeUndefined()
  expect(client.visibleSummary.sessions).toEqual([])
  expect(client.ephemeralOpen).toBe(false)
  expect(client.local.pendingDeletes).toBeUndefined()
  client.beginEphemeral()
  expect(client.selected).toBe('s')
  const key=client.ephemeral!.key
  client.resetEphemeral()
  expect(client.ephemeralOpen).toBe(true)
  expect(client.ephemeral!.key).not.toBe(key)
  expect(client.selected).toBeUndefined()
  expect(send).toHaveBeenCalledWith(expect.objectContaining({action:{kind:'delete',session:'s'}}))
  client.disconnect()
})

it('keeps model service keys out of phone storage and never sends key actions to v38',async()=>{
  const {client,send,events,disk}=await connected()
  const id='svc-00000000-0000-4000-8000-000000000001',baseUrl='https://example.invalid'
  const service={id,name:'Service',protocol:'openai-responses',baseUrl,models:['one','two'],credentialType:'bearer',hasKey:true}
  events.message({type:'phone.catalog',projects:[],profiles:[],modelServices:[service]})
  expect(client.local.catalog.modelServices).toEqual([service])
  const action={kind:'pullServiceKey',id,baseUrl} as const
  const pending=client.tool(action)
  const frame=send.mock.lastCall![0]
  expect(frame).toMatchObject({type:'phone.action',action})
  events.message({type:'phone.result',request:frame.request,data:'{"key":"private-token"}',more:false})
  expect(await pending).toEqual({key:'private-token'})
  client.select(computer('two'))
  const old=await welcome('two',true,38)
  await expect(client.tool(action)).rejects.toThrow('控制权限')
  expect(old.send).not.toHaveBeenCalledWith(expect.objectContaining({action}))
  expect(JSON.stringify([...disk])).not.toContain('private-token')
  client.disconnect()
})
