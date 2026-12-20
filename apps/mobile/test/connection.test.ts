import { afterEach, expect, it, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { PROTOCOL_VERSION, type Decision } from '@clef/contracts'
import type { Events, Transport, Pairing } from '../src/transport'
import { Client, decisionKey } from '../src/client'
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
async function connected() {
  await ready
  const disk = new Map<string, Local>()
  const client = new Client(() => {}, {
    load(id: string) { return structuredClone(disk.get(id) ?? empty()) },
    save(id: string, value: Local) { disk.set(id, structuredClone(value)) },
    async stage(id:string,value:Local,current:()=>boolean) {
      if (current()) disk.set(id,structuredClone(value))
    },
    open() { throw Error() }, remove() {}, forget() {},
  })
  client.select(computer('one'))
  return { client, ...await welcome() }
}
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
  await Promise.resolve()
  expect(send.mock.lastCall![0].operationId).not.toBe('old')
  expect(send.mock.lastCall![0].body.prompt).toBe('旧稿')
  expect(client.local.drafts[key]).toEqual(next)
  client.disconnect()
})
it('restores a locked session only after receipts and drains offline edits once per turn', async () => {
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
  expect(next.send.mock.calls.map(c => c[0].type)).toEqual(['hello', 'phone.organize', 'receipt.get'])
  expect(next.send.mock.lastCall![0].operationId).toBe(operationId)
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
  events.message({ type: 'phone.review', decision: decisionKey(request), state: 'rejected' })
  expect(client.error).toContain('预览已失效')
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
