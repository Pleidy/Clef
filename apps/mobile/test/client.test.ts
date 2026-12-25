import { it, expect, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { listenWebSocket, Pairing, versions } from '@clef/wire'
import { Client } from '../src/client'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => store.get(key),
  setItemAsync: async (key: string, value: string) => { store.set(key, value) },
  deleteItemAsync: async (key: string) => { store.delete(key) },
}))

it('retains pairing across a manual disconnect, app launch and unexpected encrypted socket drop', async () => {
  await ready
  const macCheck = Promise.withResolvers<import('@clef/wire').Check>()
  let saved: Buffer | undefined
  let active: import('@clef/wire').WireSession | undefined
  const commands: unknown[] = []
  let logins = 0
  const pairing = new Pairing({ role: 'mac', onCheck: macCheck.resolve,
    async activate(_id, key) { saved = key } })
  const host = 'host'
  const server = await listenWebSocket({ macId: host, host: '127.0.0.1', port: 0,
    keyFor: () => saved, pairing, onSession() {},
    onMessage(msg, link) {
      if (!msg || typeof msg !== 'object' || !('type' in msg)) return
      if (msg.type === 'phone.probe') return link.send(msg)
      if (msg.type === 'phone.organize' && 'request' in msg && typeof msg.request === 'string') return link.send({type:'phone.preferences',value:{},ack:msg.request})
      if (msg.type === 'command' && 'operationId' in msg && 'body' in msg) {
        if ((msg.body as {kind:string}).kind === 'subscribe') return
        commands.push(msg.body)
        return link.send({ type: 'receipt', operationId: msg.operationId, digest: 'ok', recordedAt: 1,
          result: commands.length === 1 ? { status: 'accepted' } : { status: 'rejected', reason: 'expired' } })
      }
      if (msg.type !== 'hello') return
      active = link
      logins++
      const deviceId = link.phoneId!
      link.send({ type: 'welcome', host, versions, version: versions.max })
      link.send({ type: 'phone.access', device: { host, deviceId, name: 'phone', status: 'active',
        access: 'control', generation: 1 }, credential: { deviceId, role: 'phone', generation: 1, deploymentId: host,
        roomId: host, expiresAt: Date.now() + 1000, ticket: 'test', deviceKey: 'test' } })
      if (logins === 1) link.send({ type: 'phone.remote', enabled: true, port: 62831,
        candidates: [{ kind: 'lan', address: '192.168.1.4' }], relayPath: '/clef-remote' })
      link.send({ type: 'phone.catalog', projects: [], profiles: [] })
      link.send({ type: 'phone.summary', sessions: [], decisions: [], more: false })
    },
  })
  const checked = Promise.withResolvers<void>(), online = Promise.withResolvers<void>()
  const first: Client = new Client(() => {
    if (first.check) checked.resolve()
    if (first.online) online.resolve()
  })
  const restored = Promise.withResolvers<void>()
  const second: Client = new Client(() => { if (second.online) restored.resolve() })
  try {
    const info = { host, inviteId: 'invite', name: 'Mac', expiresAt: Date.now() + 120_000,
      candidates: [{ kind: 'lan', address: 'ws://127.0.0.1:' + server.port }], invitationKey: pairing.invitationKey.toString('base64') }
    first.pair('clef://pair#' + encodeURIComponent(Buffer.from(JSON.stringify(info)).toString('base64')))
    const mac = await macCheck.promise
    await checked.promise
    expect(mac.code === first.check!.code).toBe(true)
    mac.confirm()
    first.check!.confirm()
    await online.promise
    await vi.waitFor(() => expect(first.current?.remotePort).toBe(62831))
    const session = { session: 's', attempt: 'a', run: 'r', title: '任务', provider: 'codex', state: 'running' }
    first.summary.sessions.push(session)
    first.view('s')
    const history = first.timeline!
    history.rows.set('t', { id: 't', kind: 'state', cursor: history.cursor, revision: 1 })
    function ask(id: string) {
      history.activity.set('t', { type: 'phone.activity', turnId: 't', subscriptionId: 'sub', assets: [], steps: [],
        questions: [{ id, items: [{ options: ['A', 'B'] }] }] })
      return JSON.stringify(['s', 't', id])
    }
    history.steer = true
    const live = ask('live')
    first.quickReply(session, live, [0], 'A')
    first.quickReply(session, live, [1], 'B')
    await vi.waitFor(() => expect(first.replyState(live).sent).toBe(true))
    session.state = 'succeeded'
    const ended = ask('ended')
    first.quickReply(session, ended, [1], 'B')
    await vi.waitFor(() => expect(first.replyState(ended).error).toContain('请求已失效'))
    expect(commands).toEqual([
      { kind: 'resume', mode: 'steer', sessionId: 's', attemptId: 'a', prompt: 'A' },
      { kind: 'resume', sessionId: 's', attemptId: 'a', prompt: 'B' },
    ])
    expect(first.local.messages).toEqual([])
    expect(first.local.pending).toEqual({})
    expect(first.canReply({ ...session, external: true })).toBe(false)
    first.device!.access = 'readOnly'
    expect(first.canReply(session)).toBe(false)
    first.quickReply(session, ended, [0], 'forbidden')
    expect(first.local.pending).toEqual({})
    first.disconnect()
    await second.load()
    await restored.promise
    expect(second.current?.host).toBe(host)
    const id = second.current!.deviceId
    expect(logins).toBe(2)
    expect(second.current?.remoteEnabled).toBe(true)
    expect(second.current?.remoteCandidates).toEqual([{ kind: 'lan', address: '192.168.1.4' }])
    active!.send({ type: 'phone.remote', enabled: false, port: 0, candidates: [], relayPath: '/clef-remote' })
    await vi.waitFor(() => expect(second.current?.remoteEnabled).toBe(false))
    expect(second.current?.remoteCandidates).toBeUndefined()
    expect(second.current?.remotePort).toBeUndefined()
    active!.close()
    await vi.waitFor(() => {
      expect(logins).toBe(3)
      expect(second.online).toBe(true)
    }, { timeout: 4000 })
    expect(second.current?.deviceId).toBe(id)
    expect(second.cause).toBeUndefined()
    expect(second.check).toBeUndefined()
  } finally {
    first.disconnect()
    second.disconnect()
    pairing.cancel()
    await server.close()
  }
})

it('requests turn and process pages on v30 and uses message offsets on older computers',async()=>{
  await ready
  const client=new Client(()=>{})
  const send=vi.fn((_message:unknown)=>false)
  Object.assign(client,{online:true,protocol:30,link:{send}})
  await client.history('s',10)
  await client.history('s',0,undefined,undefined,{processTurn:0,before:40})
  Object.assign(client,{protocol:29})
  await client.history('s',48)
  const frames=send.mock.calls.map(([frame])=>frame)
  expect(frames).toMatchObject([{turnOffset:10},{processTurn:0,before:40},{offset:48}])
  expect(frames[0]).not.toHaveProperty('offset')
  expect(frames[1]).not.toHaveProperty('offset')
  expect(frames[2]).not.toHaveProperty('turnOffset')
})

it('reads the opened original before queued thumbnails',()=>{
  const client=new Client(()=>{})
  const send=vi.fn()
  Object.assign(client,{subscription:'s',link:{send}})
  client.read('picture/1/t')
  Object.assign(client,{online:true})
  client.read('original/0/t')
  expect(send).toHaveBeenCalledWith({type:'phone.read',subscriptionId:'s',ref:'original/0/t'})
})
