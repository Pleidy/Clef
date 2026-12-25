import { randomBytes, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { PHONE_MIN_VERSION } from '@clef/contracts'
import { versions } from '@clef/wire'
import { keychainServices } from '../../../packages/keychain/src/index.ts'
import { createRelay } from '../../../packages/relay/src/server.ts'
import { startEngine } from '../../../packages/engine/src/server.ts'
import { modelSelection, selectModel } from '../src/models'
import { composerExecution } from '../src/permissions'
import { command } from '../src/tasks'
import { connect } from '../src/transport'

// Darwin's per-user TMPDIR plus the CI temp directory can exceed sun_path.
const socketRoot = process.platform === 'darwin' ? '/tmp' : tmpdir()
const secrets = vi.hoisted(() => new Map())
vi.mock('../../../packages/keychain/src/index.ts', async original => ({
  ...await original(),
  macKeychain: () => ({ async get(ref) { return secrets.get(ref.account) } }),
}))

it('keeps the encrypted old relay usable until the phone confirms the replacement, then reconnects', async () => {
  await ready
  using dir = mkdtempDisposableSync(join(socketRoot, 'c4-phone-'))
  const root = randomBytes(32).toString('hex')
  const key = randomBytes(32).toString('base64')
  const relay = createRelay(root, join(dir.path, 'relay.sqlite'))
  relay.server.listen(0, '127.0.0.1')
  await once(relay.server, 'listening')
  const url = 'ws://127.0.0.1:' + relay.server.address().port + '/clef'
  const next = 'wss://relay.example.com/next'
  const lanes = []
  const Native = WebSocket
  vi.stubGlobal('WebSocket', class extends Native {
    constructor(address) { super(address === 'wss://relay.example.com/clef' || address === next ? url : address) }
    send(data) {
      if (typeof data === 'string') {
        const frame = JSON.parse(data)
        if (frame.type === 'frame') lanes.push(frame.lane)
      }
      super.send(data)
    }
  })
  const save = (file, value) => writeFileSync(join(dir.path, file + '.json'), JSON.stringify(value))
  const deviceId = 'mobile', host = 'computer'
  secrets.set('deployment', root)
  secrets.set(host, randomBytes(32).toString('hex'))
  secrets.set(host + '/' + deviceId, key)
  save('settings', { relay: { address: 'wss://relay.example.com',
    passwordRef: { account: 'deployment', service: keychainServices.relay } } })
  save('phones', { host, address: '127.0.0.1', port: 0,
    devices: [{ deviceId, name: 'fixture', host, status: 'active', access: 'control', generation: 1 }],
    catalog: { profiles: [{ routeId: 'pi' }], projects: [] } })
  save('relay-devices', { roomId: 'r1', devices: [{ deviceId, generation: 1,
    keyRef: { service: keychainServices.device, account: host + '/' + deviceId } }] })
  const engine = await startEngine(dir.path)
  const relayClient = engine.extensions.get('phone').relay
  try {
    const { port } = JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8'))
    const computer = { host, deviceId, key, address: 'ws://127.0.0.1:' + port }
    for (const path of ['direct', 'old', 'new']) {
      const route = path === 'direct' ? { kind: 'direct' } : { kind: 'relay', open: () => new WebSocket(url) }
      const updated = Promise.withResolvers(), closed = Promise.withResolvers(), upload = Promise.withResolvers()
      const done = Promise.withResolvers()
      const link = connect(computer, route, {
        ready() { link.send({ type: 'hello', client: 'mobile', versions }) },
        message(value) {
          if (value.type === 'relay.grant') {
            computer.credential = value.credential
            if (value.address === next) updated.resolve()
          }
          if (value.type === 'phone.progress' && value.status !== 'uploading') upload.resolve(value)
          if (route.kind === 'direct' && computer.credential) done.resolve()
          if (route.kind === 'relay' && value.type === 'phone.catalog') done.resolve(value.profiles)
        },
        closed() { closed.resolve(); done.reject(Error('Transport closed')) },
      })
      try {
        const profiles = await done.promise
        if (route.kind === 'relay') expect(profiles).toEqual([{ routeId: 'pi' }])
        if (path === 'old') {
          save('settings', { relay: { address: next, passwordRef: { account: 'deployment', service: keychainServices.relay } } })
          await relayClient.reload()
          await updated.promise
          expect(relayClient.status().devices[0].awaitingConfirmation).toBe(true)
          const data = randomBytes(98304)
          const send = part => link.send({ type:'phone.upload', id:'photo', part })
          send({ kind:'begin', name:'日志.log', extension:'log', size:data.length })
          for (const offset of [0,49152]) send({kind:'chunk',offset,data:data.subarray(offset,offset+49152).toString('base64')})
          const digest = createHash('sha256').update(data).digest()
          send({kind:'finish',sha256:digest.toString('base64')})
          expect(await upload.promise).toMatchObject({status:'ready',name:'日志.log',revision:digest.toString('hex')})
          expect(lanes).toContain('bulk')
          link.send({ type: 'phone.relaySaved', ticket: computer.credential.ticket })
          await closed.promise
          expect(relayClient.status().devices[0].awaitingConfirmation).toBeUndefined()
        }
      } finally { link.close() }
    }
  } finally {
    await engine.close()
    await relay.close()
    vi.unstubAllGlobals()
  }
})

it('round-trips ordinary chats and named shortcuts across the encrypted phone and desktop connection', async () => {
  await ready
  using dir = mkdtempDisposableSync(join(socketRoot, 'clef-phone-services-'))
  const host = 'catalog-host', deviceId = 'catalog-phone', key = randomBytes(32).toString('base64')
  secrets.set(host, randomBytes(32).toString('hex'))
  secrets.set(host + '/' + deviceId, key)
  let unavailable = false
  const calls = []
  await using server = createServer((req, res) => {
    calls.push(req.url)
    const second = req.url === '/two/v1/models'
    if (second && unavailable) res.statusCode = 503
    res.end(JSON.stringify({ data: [
      { id: 'same', efforts: second ? ['medium', 'high'] : [], fast: second },
      { id: 'hidden', efforts: ['ultra'] },
    ] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const services = ['one', 'two'].map(id => ({ id, name: id, baseUrl: 'http://127.0.0.1:' + server.address().port + '/' + id + '/v1',
    protocol: 'openai-responses', models: ['same', 'hidden'] }))
  const presets = services.map((s, i) => ({ id: i ? 'work' : 'default', alias: i ? '编排' : '默认',
    serviceId: s.id, model: 'same', permissionMode: 'ask', effort: 'high', guardrails: { enabled: true, text: 'fixture only' } }))
  const routeId = 'my-relay'
  const proxy = { id: routeId, name: 'OC Go', baseUrl: services[0].baseUrl, protocol: services[0].protocol, driver: 'codex',
    runMode: 'proxy', modelProfiles: presets,
    models: [{ id: 'same', label: 'same', efforts: ['low', 'medium', 'high', 'max'] }],
    bindings: services.map(s => ({ serviceId: s.id, routeId: 'my-relay--' + s.id, models: ['same'] })) }
  const profiles = presets.map(({ alias, model, permissionMode, effort }) => ({ routeId, profile: alias, model, permissionMode, effort }))
  const save = (file, value) => writeFileSync(join(dir.path, file + '.json'), JSON.stringify(value))
  save('settings', { customProviders: [proxy], modelServices: services })
  save('phones', { host, address: '127.0.0.1', port: 0,
    devices: [{ deviceId, name: 'fixture', host, status: 'active', access: 'control', generation: 1 }],
    catalog: { profiles, projects: [{ id: 'test', name: 'Test', path: dir.path, isolation: 'shared' }] } })
  save('relay-devices', { roomId: 'test', devices: [{ deviceId, generation: 1,
    keyRef: { service: keychainServices.device, account: host + '/' + deviceId } }] })
  // No model credentials or external network are needed to test dispatch and the session summary.
  const engine = await startEngine(dir.path, undefined, { reference: () => undefined, read: async () => undefined })
  try {
    const { port } = JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8'))
    const computer = { host, deviceId, key, address: 'ws://127.0.0.1:' + port }
    let saved
    for (const max of [11, PHONE_MIN_VERSION, versions.max]) {
      const updates = []
      const disconnected = Promise.withResolvers()
      const received = Promise.withResolvers(), sessions = new Map(), receipts = new Map()
      const insights = new Map()
      const link = connect(computer, { kind: 'direct' }, {
        ready() { link.send({ type: 'hello', client: 'mobile', versions: { min: max, max } }) },
        message(value) {
          if (value.type === 'phone.result') insights.set(value.request,JSON.parse(value.data))
          if (value.type === 'incompatible') received.resolve(value)
          if (value.type === 'phone.catalog') { updates.push(value); received.resolve(value) }
          if (value.type === 'phone.summary') for (const row of value.sessions) sessions.set(row.session, row)
          if (value.type === 'receipt' || value.type === 'receipt.error') receipts.set(value.operationId, value)
        },
        closed() { disconnected.resolve(); received.reject(Error('Transport closed')) },
      })
      try {
        const catalog = await received.promise
        if (max === 11) {
          expect(catalog).toEqual({ type: 'incompatible', versions: { min: PHONE_MIN_VERSION, max: versions.max } })
          await disconnected.promise
          expect(updates).toHaveLength(0)
          continue
        }
        expect(catalog.routes[0].models.map(m => m.label)).toEqual(['same · one', 'same · two'])
        expect(JSON.stringify(catalog)).not.toContain('fixture only')
        if(max>=24){
          const board={published:1000,entries:[{model:'example',effort:'high',score:76,route:'internal'}]}
          save('modeldial',{version:1,data:{enabled:true,board,alerts:true}})
          save('extensions',{version:1,enabled:{modeldial:true}})
          link.send({type:'phone.action',request:'insights',action:{kind:'modelInsights'}})
          await vi.waitFor(()=>expect(insights.get('insights')).toEqual({
            board:{published:1000,entries:[{model:'example',effort:'high',score:76}]}
          }))
          save('extensions',{version:2,enabled:{modeldial:false}})
          link.send({type:'phone.action',request:'disabled',action:{kind:'modelInsights'}})
          await vi.waitFor(()=>expect(insights.get('disabled')).toEqual({}))
        }
        const send = async (id, execution) => {
          link.send(command({ id, key: 'new:test', sent: false, draft: { text: 'test', project: 'test', execution } }))
          await vi.waitFor(() => expect([...receipts.keys()], id).toContain(id))
          return receipts.get(id).result
        }
        if (saved) {
          expect(catalog.routes[0].models[1].efforts).toEqual(['medium', 'high'])
          const queued = composerExecution(catalog, { text: 'test', execution: saved, requestedPermission: 'ask' })
          const result = await send('after-reconnect', queued)
          expect(result.status).toBe('accepted')
          await vi.waitFor(() => expect(sessions.get(result.sessionId)?.execution).toMatchObject({
            serviceId: 'two', effort: 'medium', permissionMode: 'ask',
          }))
          continue
        }
        const plain = composerExecution(catalog, { text: '' })
        expect(plain).toMatchObject({ routeId, serviceId: 'one', effort: 'high', permissionMode: 'full-access' })
        const initial = modelSelection(catalog, plain)
        expect(initial.model.efforts).toEqual(['low', 'medium', 'high', 'max'])
        expect(initial.execution.effort).toBe('high')
        expect(catalog.routes[0].models[1].efforts).toEqual([])
        link.send({ type: 'phone.models', routeId })
        await vi.waitFor(() => expect(updates).toHaveLength(2))
        expect(calls.sort()).toEqual(['/one/v1/models', '/two/v1/models'])
        const models = updates[1].routes[0].models
        expect(models).toMatchObject([
          { id: 'same', serviceId: 'one', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
          { id: 'same', serviceId: 'two', efforts: ['medium', 'high'], fast: true },
        ])
        expect(models[0].fast).toBeFalsy()
        unavailable = true
        link.send({ type: 'phone.models', routeId })
        await vi.waitFor(() => expect(updates).toHaveLength(3))
        expect(updates[2].routes[0].models).toEqual(models)
        const changed = selectModel({ ...plain, effort: 'max' }, models[0])
        const started = await send('max', changed)
        expect(started.status).toBe('accepted')
        await vi.waitFor(() => expect(sessions.get(started.sessionId)?.execution?.effort).toBe('max'))
        expect(await send('invalid-level', { ...changed, serviceId: 'two' })).toMatchObject({ status: 'rejected' })
        expect(await send('denied', { ...plain, model: 'hidden' })).toMatchObject({ status: 'rejected' })
        for (const [index, preset] of catalog.profiles.entries()) {
          const execution = composerExecution(catalog, { text: '', execution: preset, selectedProfile: preset.profile })
          const result = await send('op-' + index, execution)
          expect(result).toMatchObject({ status: 'accepted' })
          await vi.waitFor(() => expect(sessions.has(result.sessionId)).toBe(true))
          const row = sessions.get(result.sessionId)
          expect(row.provider).toBe(routeId)
          expect(row.execution).toMatchObject({ routeId, model: 'same', serviceId: index === 2 ? 'two' : 'one',
            permissionMode: index ? 'ask' : 'full-access' })
          expect(row.execution.profile).toBe(preset.profile)
        }
        unavailable = false
        saved = selectModel({ ...plain, effort: 'medium' }, models[1])
        expect((await send('before-reconnect', saved)).status).toBe('accepted')
      } finally { link.close() }
    }
  } finally {
    await engine.close()
    secrets.delete(host)
    secrets.delete(host + '/' + deviceId)
  }
})
