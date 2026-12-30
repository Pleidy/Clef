import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PHONE_MIN_VERSION, PhoneFrame, relayOrder } from '@clef/contracts'
import { encodeFrame, MAX_BYTES, versions } from '@clef/wire'
import { Cipher } from '../../../packages/wire/src/crypto.ts'
import { mobilePeer } from '../../../packages/engine/src/extensions/phone/peer.ts'
import { ChildThreads } from '../../../packages/engine/src/projections/children.ts'
import { Timeline, checkLabel } from '../src/timeline'

it('budgets the encrypted first window, reads by reference and batches only live output', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-window-'))
  const device = { host: 'mac', deviceId: 'phone', status: 'active', access: 'control' }
  const timeline = new Timeline('mac', 's')
  const cursor = seq => ({ ...timeline.cursor, generation: 1, seq })
  const summary = randomBytes(165108).toString('base64').slice(0, 220143)
  const children = new ChildThreads()
  const state = {
    sessions: { s: { sessionId: 's', status: 'open', name:'test', execution:{routeId:'codex'}, attemptId:'a' } },
    turns:{t:{turnId:'t',sessionId:'s',status:'running',workspaceId:dir.path,
      verification: { checks:'failed', reason:'failed', failure:{kind:'package', network:true, exitCode:1},
        evidence:[{command:'bash /private/path/package.sh', result:'failed', exitCode:1}] }}}, decisions:{},
    attempts: { a: { attemptId:'a', sessionId:'s', taskId: 'task', currentTurnId: 't' } }, tasks: { task: { taskId:'task',runId:'r',dependsOn:[], worktree: {} } },
    deliveries: [{ kind: 'completion', deliveryId: 'result', sessionId: 's', turnId: 't', outcome: { summary } }],
  }
  const item = vi.fn(() => summary)
  const command = vi.fn(() => ({ type: 'receipt', result: { status: 'accepted' } }))
  const session = { session: 's', title: 'test', provider: 'codex', state: 'running', attempt: 'a', run: 'r' }
  const block = { sessionId: 's', turnId: 't', messageId: 'm', blockId: 'b', kind: 'text', mode: 'delta', text: '好' }
  let push
  const ledger = {
    listeners: new Set(), unread: () => [], watchSession: () => () => {}, desktopState: () => state,
    admin:{feed:{subscribe:()=>()=>{},snapshot:()=>({rows:[]})},phoneTotals:()=>new Map(),cachedCatalog:()=>undefined}, serial:async fn=>fn(),
    desktop: { sessionSummary:()=>undefined, output: { children: () => children, follow(_s, _t, send) {
      push = send
      send({ ...block, mode: 'replace', blockId: 'live', version: 1, text: summary })
      return () => {}
    } } },
    canSteer: () => true, attachmentRefs:async()=>[], item, command, lookup: () => undefined,
    query({ requestId, query }) {
      if (query.kind === 'sessions') return { sessions: [session] }
      const seq = query.cursor.seq + 1
      const event = seq === 1 ? { kind: 'result', state: 'completion', id: 'result', ref: 'result' }
        : { kind: 'check', state: 'failed', id: 'check/t' }
      return { type: 'agent.page', requestId, cursor: cursor(seq), more: seq === 1,
        events: [{ ...event, cursor: cursor(seq), revision: seq }] }
    },
  }
  const keys = { mac: randomBytes(32), phone: randomBytes(32) }
  const phone = new Cipher('phone', keys), mac = new Cipher('mac', keys)
  const frames = []
  let bytes = 0
  const link = {
    closed: new Promise(() => {}),
    send(data, gzip) {
      const packet = mac.seal(['data', data], MAX_BYTES, gzip)
      bytes += encodeFrame(packet).length
      frames.push(phone.open(packet, MAX_BYTES)[1])
    },
  }
  const preset = { routeId: 'codex', profile: 'published', effort: 'low' }
  const project = { id: 'p', path: '/private/project', name: 'P', isolation: 'auto', conflictPolicy: 'queue' }
  const receive = mobilePeer(dir.path, ledger, link, device, () => ({}), () => {}, { projects: [project], profiles: [preset] })
  await receive({ type: 'hello', client: 'mobile', versions })
  expect(frames.find(f => f.type === 'phone.catalog').projects).toEqual([
    { id: 'p', name: 'P', isolation: 'auto', conflictPolicy: 'queue' },
  ])
  expect(PhoneFrame.parse(frames.at(-1)).sessions[0].isolation).toBe('worktree')
  const execution = { ...preset, permissionMode: 'read-only', effort: 'high', fast: true }
  await receive({ type: 'command', operationId: 'launch', body: {
    kind: 'dispatch', taskId: 'x', runId: 'r', prompt: 'test', execution, projectId: 'p',
  } })
  expect(command.mock.calls[0][0].body.execution).toEqual(execution)
  expect(preset.effort).toBe('low')

  const subscriptionId = 'visible'
  const request = phone.seal(['data', { type: 'command', operationId: 'open',
    body: { kind: 'subscribe', subscriptionId, cursor: timeline.cursor } }], MAX_BYTES)
  bytes = encodeFrame(request).length
  frames.length = 0
  await receive(mac.open(request, MAX_BYTES)[1])
  console.info('phone window encrypted bytes', bytes)
  expect(bytes).toBeLessThanOrEqual(64 * 1024)
  expect(frames.shift()).toMatchObject({type:'phone.queue',steer:true,messages:[]})
  expect(frames).toHaveLength(1)
  expect(item).not.toHaveBeenCalled()
  timeline.apply(PhoneFrame.parse(frames[0]))
  expect(timeline.more).toBe(true)
  children.observe({ method: 'item/completed', params: { threadId: 'root', item: {
    type: 'collabAgentToolCall', id: 'a', tool: 'spawnAgent', receiverThreadIds: ['native'], prompt: '查询成都天气',
  } } })
  const child = PhoneFrame.parse(frames.at(-1))
  expect(child).toMatchObject({ type: 'phone.child', turnId: 't', subscriptionId, childId: 'native', state: 'running' })
  timeline.child(child)
  expect(timeline.children.size).toBe(1)
  expect([...timeline.blocks.values()][0].text.length).toBeLessThan(summary.length)
  let text = ''
  do {
    await receive({ type: 'phone.read', subscriptionId, ref: 'result', offset: text.length })
    const result = PhoneFrame.parse(frames.at(-1))
    expect(result.failed).toBeFalsy()
    text += result.text
  } while (frames.at(-1).more)
  timeline.item('result', text)
  expect(timeline.rows.get('result').text === summary).toBe(true)
  state.sessions.s.messages = [{messageId:'queued',prompt:'下一条'}]
  await receive({ type: 'phone.more', subscriptionId })
  expect(frames.at(-2)).toMatchObject({type:'phone.queue',messages:[{messageId:'queued',prompt:'下一条',steer:true}]})
  timeline.apply(PhoneFrame.parse(frames.at(-1)))
  expect(timeline.more).toBe(false)
  expect(checkLabel(timeline.rows.get('check/t').state)).toBe('检查失败')
  expect(timeline.rows.get('check/t').text).toBe('打包 · 检测到网络连接错误 · 退出码 1')
  expect(['passed', 'not-run'].map(checkLabel)).toEqual(['检查通过', ''])

  const withdraw = {type:'command',operationId:'withdraw',body:{kind:'queueRemove',sessionId:'s',messageId:'queued'}}
  device.access = 'readOnly'
  await receive(withdraw)
  expect(frames.at(-1).result.reason).toBe('read-only')
  device.access = 'control'
  await receive(withdraw)
  expect(command.mock.lastCall[0]).toEqual(withdraw)
  using outside=mkdtempDisposableSync(join(tmpdir(),'phone-outside-'))
  writeFileSync(join(outside.path,'a.ts'),'private')
  symlinkSync(join(outside.path,'a.ts'),join(dir.path,'link.ts'))
  writeFileSync(join(dir.path,'a.ts'),Array.from({length:450},(_,i)=>String(i+1)).join('\n'))
  writeFileSync(join(dir.path,'a.png'),'image')
  async function read(action) {
    const request=String(frames.length)
    await receive({type:'phone.action',request,action:{...action,session:'s'}})
    await vi.waitFor(()=>expect(frames.at(-1).request).toBe(request))
    return JSON.parse(PhoneFrame.parse(frames.at(-1)).data)
  }
  expect(await read({kind:'paths',paths:['link.ts','a.ts']})).toEqual({paths:['a.ts']})
  expect(await read({kind:'preview',path:'link.ts'})).toHaveProperty('error')
  const code=await read({kind:'preview',path:'a.ts',line:120})
  expect(code.first).toBe(60)
  expect(code.text.split('\n')[60]).toBe('120')
  expect(code.more).toBe(true)
  const {asset}=await read({kind:'preview',path:'a.png'})
  await receive({type:'phone.download',subscriptionId:'preview',id:asset.id,offset:0})
  await vi.waitFor(()=>expect(frames.at(-1)).toMatchObject({type:'phone.chunk',done:true,data:Buffer.from('image').toString('base64')}))
  vi.useFakeTimers()
  try {
    for (let version = 1; version <= 100; version++) {
      push({ ...block, version })
      if (version === 1) {
        await receive({ type: 'phone.probe' })
        expect(frames.at(-1).type).toBe('phone.probe')
      }
      vi.advanceTimersByTime(10)
    }
    const batches = frames.filter(f => f.type === 'phone.blocks')
    expect(batches).toHaveLength(20)
    for (const batch of batches) for (const row of PhoneFrame.parse(batch).blocks) timeline.append(row)
    expect([...timeline.blocks.values()].at(-1).text).toBe('好'.repeat(100))
    push({ ...block, mode: 'final', version: 101, text: '完成' })
    expect(frames.at(-1).blocks[0].mode).toBe('final')
  } finally { vi.useRealTimers() }
  await receive({type:'command',operationId:'leave',body:{kind:'unsubscribe',subscriptionId}})
  state.tasks.task.worktree.path = dir.path
  mkdirSync(join(dir.path,'.git'))
  writeFileSync(join(dir.path,'.git','HEAD'),'ref: refs/heads/fix/phone\n')
  await receive({type:'command',operationId:'return',body:{kind:'subscribe',subscriptionId:'back',cursor:timeline.cursor}})
  await vi.waitFor(()=>expect(frames).toContainEqual({type:'phone.branch',subscriptionId:'back',branch:'fix/phone'}))
  await receive({type:'command',operationId:'close',body:{kind:'unsubscribe',subscriptionId:'back'}})
})

it('keeps Wire nonce order when control overtakes a bulk packet', () => {
  const delivered = []
  const receive = relayOrder(packet => delivered.push(packet[1]))
  for (const seq of ['0', '2', '1']) receive(['sealed', seq, 'ciphertext'])
  expect(delivered).toEqual(['0', '1', '2'])
})

it.each([8, 15, 16])('rejects incompatible mobile version %i', async version => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-model-test-'))
  const sent = []
  const execution = { routeId: 'codex', model: 'one' }
  const ledger = {
    listeners: new Set(), unread: () => [], desktopState: () => ({
      sessions: { s: { execution } }, attempts: { a: { taskId: 't' } }, tasks: { t: { workspaceId: '/app' } },
    }),
    query: () => ({ sessions: [{ session: 's', title: 'Chat', provider: 'codex', state: 'succeeded', attempt: 'a', run: 'r' }] }),
  }
  const receive = mobilePeer(dir.path, ledger, { closed: new Promise(() => {}), send: data => sent.push(data),close:()=>{} },
    { deviceId: 'phone', status: 'active', host: 'mac', access: 'control' }, () => ({}), () => {},
    { projects: [{ id: 'p', name: 'App', path: '/app' }], profiles: [execution] })
  await receive({ type: 'hello', client: 'mobile', versions: { min: 8, max: version } })
  expect(sent).toEqual([{type:'incompatible',versions:{min:PHONE_MIN_VERSION,max:versions.max}}])
})

it('keeps completed image layout during snapshot replay and drops missing turns', () => {
  const timeline = new Timeline('mac', 's')
  const old = { subscriptionId: 'old', endedAt: 100, assets: [{ id: 'old-key', name: '生成图片.png', size: 42 }] }
  timeline.activity.set('t', old)
  timeline.activity.set('not-in-snapshot', old)
  timeline.activity.set('unfinished', { ...old, endedAt: undefined })
  const cursor = { host: 'mac', stream: 'session/s', generation: 1, seq: 1 }
  timeline.apply({ page: { cursor, snapshot: true, events: [{ kind: 'state', id: 't', cursor }] }, results: {} })
  expect([...timeline.activity.keys()]).toEqual(['t'])
  expect(timeline.activity.get('t')).toEqual(old)
})

it('never issues a takeover ticket for Antigravity, even with control access', async () => {
  const {externalReader}=await import('../../../packages/engine/src/extensions/phone/external.ts')
  const session={nativeId:'master',driver:'agy',updatedAt:1,writer:null}
  const request=vi.fn(async ({command})=>({result:command.driver==='agy' ? {kind:'detail',session,
    messages:[{role:'assistant',text:'hi'}],next:null} : {kind:'error',code:'unknown-native-session'}}))
  const send=vi.fn()
  const read=externalReader({admin:{request}},()=> 'CLI',()=>true,send)
  await read({session:'master',request:'r'})
  expect(send.mock.lastCall[0]).toMatchObject({state:'readonly',driver:'agy',messages:[{text:'hi'}]})
  expect(send.mock.lastCall[0].ticket).toBeUndefined()
})

it('rechecks control before a queued mobile profile write', async () => {
  const {mobileActions}=await import('../../../packages/engine/src/extensions/phone/actions.ts')
  const device={deviceId:'d',status:'active',access:'control'}
  const send=vi.fn(), publish=vi.fn()
  const run=mobileActions({serial:fn=>{device.access='readOnly';return fn()}},device,()=>true,new Map(),()=>({}),send,'',publish)
  await run({request:'r',action:{kind:'profile',routeId:'codex',alias:'new'}})
  expect(JSON.parse(send.mock.lastCall[0].data).error).toContain('仅可查看')
  expect(publish).not.toHaveBeenCalled()
})
