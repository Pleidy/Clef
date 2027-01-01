import { photoSource } from '@clef/provider-admin'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { hkdfSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectWebSocket, Pairing, taskLabel, versions, type Clock, type Json, type WireSession } from '@clef/wire'
import { DirectInvite, PhoneFrame, PROTOCOL_VERSION, type PhoneAdmin, type PhoneNotice } from '@clef/contracts'
import { buildNumber, productVersion } from '@clef/product'
import { challenge, phoneAuth, verify } from '@clef/relay/auth'
import { transition } from '@clef/orchestrator'
import { openLedger } from '../../ledger.ts'
import { mobilePeer } from './peer.ts'
import { mobileActions } from './actions.ts'
import { activity } from './activity.ts'
import * as external from './external.ts'
import * as transfers from './uploads.ts'
import { phoneServer } from './index.ts'

it.each([21, 23])('v%d binds both approvals, commits only after initial sync, rejects reused invites and persists revocation', async max => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-mobile-'))
  const ledger = await openLedger(dir.path)
  const secrets = new Map<string, string>()
  let now = Date.now()
  const deadlines = new Set<() => void>()
  const clock: Clock = { now: () => now, schedule(_ms, expire) {
    deadlines.add(expire)
    return () => deadlines.delete(expire)
  } }
  const start = () => phoneServer(dir.path, ledger, () => false, clock, {
    async set(ref, key) { secrets.set(ref.account, key) },
    async delete(ref) { secrets.delete(ref.account) },
    async get(ref) { return secrets.get(ref.account)! },
  })
  let server = await start()
  const updates:unknown[]=[]
  server.subscribe(event=>updates.push(structuredClone(event)))
  let notice: PhoneNotice
  let confirm = Promise.withResolvers<Extract<PhoneNotice, { type: 'phone.check' }>>()
  const manage = (action: PhoneAdmin['action']) => server.manage({ type: 'phone.manage', action }, event => {
    notice = event
    if (event.type === 'phone.check') confirm.resolve(event)
  })
  async function invite(copied = false) {
    confirm = Promise.withResolvers()
    await manage({ kind: 'invite', name: 'Mac', address: '127.0.0.1', copied })
    if (notice.type !== 'phone.invite') throw Error('Invitation missing')
    const data = decodeURIComponent(notice.link.split('#')[1])
    return DirectInvite.parse(JSON.parse(Buffer.from(data, 'base64').toString()))
  }
  const phoneId = 'synthetic-phone'
  let saved: Buffer | undefined
  function pair(info: DirectInvite, onMessage: (message: Json) => void = () => {}) {
    const checked = Promise.withResolvers<import('@clef/wire').Check>()
    const pairing = new Pairing({ role: 'phone', invitationKey: Buffer.from(info.invitationKey, 'base64'),
      onCheck: checked.resolve, async save(key) { saved = key } }, clock)
    const connected = connectWebSocket(info.candidates[0].address, {
      macId: info.host, phoneId, pairing, onMessage,
    }).catch(() => undefined).finally(() => pairing.cancel())
    return { checked: checked.promise, connected }
  }
  try {
    const wrong = pair(await invite())
    const first = await confirm.promise
    const wrongCheck = await wrong.checked
    wrongCheck.confirm()
    await manage({ kind: 'allow', connectionId: first.connectionId, code: first.code === '000000' ? '111111' : '000000' })
    expect(await wrong.connected).toBeUndefined()
    expect(saved).toBeUndefined()

    const expired = pair(await invite())
    await expired.checked
    now += 120_001
    for (const expire of deadlines) expire()
    expect(await expired.connected).toBeUndefined()
    expect(secrets.size).toBe(0)

    // The two confirmations alone do not prove that the phone can read the catalog.
    const snapshot = Promise.withResolvers<void>()
    const interruptedInvite = await invite()
    const interrupted = pair(interruptedInvite, value => {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'phone.summary') snapshot.resolve()
    })
    const firstCheck = await confirm.promise
    await manage({ kind: 'allow', connectionId: firstCheck.connectionId, code: firstCheck.code })
    const interruptedCheck = await interrupted.checked
    interruptedCheck.confirm()
    const failed = (await interrupted.connected)!
    failed.send({ type: 'hello', client: 'mobile', versions })
    await snapshot.promise
    failed.close()
    await vi.waitFor(() => expect(notice.type).toBe('phone.cancelled'))
    expect(server.device(phoneId)).toBeUndefined()
    expect(secrets.has(interruptedInvite.host + '/' + phoneId)).toBe(false)
    expect(JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8')).devices).toHaveLength(0)
    expect(updates).toHaveLength(1)
    saved = undefined

    const info = await invite(true)
    expect(info.expiresAt).toBe(now + 600_000)
    now += 120_001
    const ack = Promise.withResolvers<void>()
    const initial = Promise.withResolvers<void>()
    const current = pair(info, value => {
      if (!value || typeof value !== 'object' || !('type' in value)) return
      if (value.type === 'phone.summary' && 'more' in value && !value.more) initial.resolve()
      if (value.type === (max === 21 ? 'phone.preferences' : 'phone.probe')) ack.resolve()
    })
    const check = await confirm.promise
    const local = await current.checked
    expect(local.code === check.code).toBe(true)
    await manage({ kind: 'allow', connectionId: first.connectionId, code: first.code })
    await manage({ kind: 'allow', connectionId: check.connectionId, code: check.code })
    expect(saved).toBeUndefined()
    local.confirm()
    const link = (await current.connected)!
    expect(server.device(phoneId)).toBeUndefined()
    link.send({ type: 'hello', client: 'mobile', versions: { min: 21, max } })
    await initial.promise
    expect(server.device(phoneId)).toBeUndefined()
    link.send(max === 21 ? { type: 'phone.organize', request: 'sync', patch: {}, seed: false } : { type: 'phone.probe' })
    await ack.promise
    expect(server.device(phoneId)?.lastSeenAt).toBe(now)
    expect(secrets.size).toBe(2)
    expect(await pair(info).connected).toBeUndefined()
    await manage({kind:'remoteSecrets',deviceIds:[phoneId]})
    expect(notice!).toMatchObject({type:'phone.remoteSecrets',host:info.host,devices:[{deviceId:phoneId,generation:1,
      authKeyBase64:Buffer.from(hkdfSync('sha256',saved!,info.host,'com.clef.remote.v1/device-key/'+phoneId,32)).toString('base64')}]})
    await manage({kind:'remoteEndpoint',enabled:true,port:5678,allowedDevices:[phoneId],candidates:[]})
    expect(notice!).toMatchObject({type:'phone.devices',browserDevices:[]})
    await manage({ kind: 'readOnly', deviceId: phoneId })
    await manage({kind:'remoteSecrets',deviceIds:[phoneId]})
    expect(notice!).toMatchObject({type:'phone.remoteSecrets',devices:[]})
    const endpoint=Promise.withResolvers<Json>()
    await link.closed
    const receive = Promise.withResolvers<Json>()
    const catalog = Promise.withResolvers<Json>()
    const serviceUpdate = Promise.withResolvers<Json>()
    const denied = Promise.withResolvers<Json>()
    function reconnect() {
      return connectWebSocket(info.candidates[0].address, { macId: info.host, phoneId, key: saved!,
        onMessage(value) {
          if (value && typeof value === 'object' && 'type' in value) {
            if (value.type === 'phone.remote') endpoint.resolve(value)
            if (value.type === 'phone.access') receive.resolve(value)
            if (value.type === 'phone.catalog' && Array.isArray(value.projects) && value.projects.length) catalog.resolve(value)
            if (value.type==='phone.catalog' && Array.isArray(value.modelServices) && value.modelServices.length)serviceUpdate.resolve(value)
            if (value.type === 'receipt') denied.resolve(value)
          }
        },
      })
    }
    now += 61_000
    const again: WireSession = await reconnect()
    again.send({ type: 'hello', client: 'mobile', deviceName: 'Test Phone', versions })
    const auth = PhoneFrame.parse(await receive.promise)
    if (auth.type !== 'phone.access') throw Error('Missing credential')
    expect(await endpoint.promise).toEqual({type:'phone.remote',enabled:false,port:0,relayPath:'/clef-remote',candidates:[]})
    expect(auth.device).toMatchObject({ name: 'Test Phone', access: 'readOnly' })
    const profiles = [{ routeId: 'codex', profile: '63A', model: 'fixture' }]
    const project = { id: 'work', name: 'Work', isolation: 'auto', conflictPolicy: 'worktree' } as const
    await manage({ kind: 'catalog', projects: [{ ...project, path: '/private/path' }], profiles })
    expect(PhoneFrame.parse(await catalog.promise)).toEqual({ type: 'phone.catalog', modelServices: [], projects: [project], profiles: [{ routeId: 'codex' }, ...profiles], routes: [{ id: 'codex', name: 'codex', driver: 'codex' }] })
    const service={id:'svc-00000000-0000-4000-8000-000000000001',name:'Service',protocol:'openai-chat',
      baseUrl:'https://test.invalid',models:['model'],credentialType:'bearer'} as const
    const settingsFile=join(dir.path,'settings.json')
    writeFileSync(settingsFile,JSON.stringify({...JSON.parse(readFileSync(settingsFile,'utf8')),modelServices:[service]}))
    await manage({ kind:'catalog',projects:[{...project,path:'/private/path'}],profiles })
    expect(PhoneFrame.parse(await serviceUpdate.promise)).toMatchObject({modelServices:[{...service,hasKey:false}]})
    expect(server.device(phoneId)?.name).toBe('Test Phone')
    expect(JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8')).devices).toMatchObject([
      { name: 'Test Phone', lastSeenAt: now, access: 'readOnly' },
    ])
    expect(JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8')).remoteVerifiedAt).toBeUndefined()
    const closed = Promise.withResolvers<void>()
    const remote: WireSession = { phoneId, closed: closed.promise, close: closed.resolve, send() {} }
    server.listener.onSession(remote, true)
    server.listener.onMessage({ type: 'hello', client: 'mobile', versions }, remote)
    await ledger.serial(async () => manage({ kind: 'list' }))
    expect(JSON.parse(readFileSync(join(dir.path, 'phones.json'), 'utf8')).remoteVerifiedAt[phoneId]).toBeGreaterThan(0)
    remote.close()
    const nonce = challenge(info.host)
    const proof = phoneAuth(auth.credential, nonce.nonce, Date.now())
    expect(verify(secrets.get(info.host)!, nonce, { ...proof }, Date.now())).toMatchObject({ deviceId: phoneId, role: 'phone', generation: 1 })
    again.send({ type: 'command', operationId: 'answer', body: { kind: 'answer',
      decision: { requestId: 'q', attemptId: 'a', revision: 1 }, answer: { kind: 'approve', scope: 'once' } } })
    expect(await denied.promise).toMatchObject({ result: { status: 'rejected', reason: 'read-only' } })
    await manage({ kind: 'revoke', deviceId: phoneId })
    expect(secrets.has(info.host + '/' + phoneId)).toBe(false)
    await again.closed
    expect(updates).toMatchObject([{revision:0,devices:[],browserDevices:[]},{revision:1,reason:'activated'},
      {revision:2,reason:'readOnly'},
      {revision:3,type:'desktop.phoneDevicesSnapshot',devices:[{deviceId:phoneId, name:'Test Phone', lastSeenAt:now}]},
      {revision:4,reason:'revoked'}])
    const state = readFileSync(join(dir.path, 'phones.json'), 'utf8')
    expect(state.includes(saved!.toString('base64'))).toBe(false)
    expect(JSON.parse(state).devices[0]).toMatchObject({ status: 'revoked', generation: 2 })
    await server.close()
    server = await start()
    await invite()
    await expect(reconnect()).rejects.toThrow()
  } finally {
    await server.close()
    await ledger.close()
  }
})

it('opens Antigravity artifacts only in the project and current session storage',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-phone-artifacts-'))
  const cwd=join(dir.path,'project')
  const brain=join(dir.path,'.gemini','antigravity','brain')
  const storage=join(brain,'current')
  const doc=join(storage,'review.md')
  const image=join(storage,'preview','screen.png')
  const denied=[join(storage,'.system_generated','log.md'),join(brain,'other','review.md'),join(storage,'credentials.json')]
  for(const folder of [cwd,join(storage,'preview'),join(storage,'.system_generated'),join(brain,'other')])
    mkdirSync(folder,{recursive:true})
  writeFileSync(image,readFileSync(new URL('../../../../../apps/mobile/icon.png',import.meta.url)))
  for(const path of [doc,...denied])writeFileSync(path,'artifact')
  writeFileSync(join(cwd,'review.md'),'project')
  const ledger=await openLedger(dir.path)
  try {
    let data=''
    const media=activity(dir.path,'preview',()=>{})
    const preview=vi.spyOn(media,'preview')
    const run=mobileActions(ledger,{deviceId:'d',generation:1,host:'h',status:'active',name:'Phone',access:'readOnly'},
      ()=>true,new Map(),()=>({projects:[],profiles:[]}),frame=>{if(frame.type==='phone.result')data=frame.data},
      dir.path,undefined,{media,root:()=>({cwd,storage,driver:'agy',paths:new Map(),images:new Map()})})
    async function read(path:string){
      await run({type:'phone.action',request:'read',action:{kind:'preview',session:'current',path}},PROTOCOL_VERSION)
      return JSON.parse(data)
    }
    await run({type:'phone.action',request:'paths',action:{kind:'paths',session:'current',paths:[doc,image,...denied]}},PROTOCOL_VERSION)
    expect(JSON.parse(data).paths).toEqual([doc,image])
    expect(await read('review.md')).toMatchObject({text:'project'})
    expect(await read(doc)).toMatchObject({text:'artifact'})
    expect(await read(image)).toHaveProperty('asset.name','screen.png')
    expect(preview).toHaveBeenCalledWith(storage,expect.stringContaining('/current/preview/screen.png'),false)
    for(const path of denied)expect(await read(path)).toHaveProperty('error')
  } finally { await ledger.close() }
})

it('passes Antigravity activity and bounded changes through phone.external and expires unchanged activity', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-history-'))
  const session = '12345678-1234-1234-1234-123456789abc'
  const logs = join(dir.path, '.gemini', 'antigravity', 'brain', session, '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, 'transcript.jsonl'), [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', media: [{ uri: join(logs, '..', '..', '.user_uploaded', 'shot.png') }] },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', thinking: 'a'.repeat(1000), content: 'changed',
      tool_calls: [{ name: 'write_file', args: { Path: '/a.ts', Content: '字'.repeat(3000) } }] },
    { type: 'GENERIC', source: 'MODEL', status: 'DONE' },
  ].map(r => JSON.stringify(r)).join('\n'))
  vi.stubEnv('HOME', dir.path)
  const ledger = await openLedger(dir.path)
  try {
    const send = vi.fn()
    const read = external.externalReader(ledger, () => 'Antigravity', () => true, send)
    const request = { type: 'phone.history' as const, request: 'r', session, recent: true }
    await read(request)
    const frame = send.mock.lastCall![0]
    expect(PhoneFrame.parse(frame)).toMatchObject({ state: 'readonly', live: { active: true },
      files: [{ path: '/a.ts' }], messages: [
        { role: 'user', text: '', meta: { images: [{ name: 'shot.png', file: 'shot.png' }] } },
        { meta: { thinking: 'a'.repeat(800), files: frame.files } },
      ] })
    expect(Buffer.byteLength(frame.files[0].patch)).toBeLessThanOrEqual(4096)
    await read({ ...request, revision: frame.revision })
    expect(send.mock.lastCall![0].unchanged).toBe(true)
    const turns = external.externalReader(ledger, () => 'Antigravity', () => true, send, () => true, undefined, () => true)
    await turns({ ...request, revision: frame.revision })
    expect(send.mock.lastCall![0]).toMatchObject({ unchanged: false, turns: [{ operations: 1 }] })
    await turns({ ...request, revision: send.mock.lastCall![0].revision })
    expect(send.mock.lastCall![0].unchanged).toBe(true)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 610000)
    await read({ ...request, revision: frame.revision })
    expect(send.mock.lastCall![0]).toMatchObject({ unchanged: false, live: { active: false } })
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await ledger.close()
  }
})

it('uses the original history cursor after filtering and keeps the latest output within budget',async()=>{
  const session={driver:'codex',nativeId:'s',cwd:'/repo',updatedAt:1}
  const detail={kind:'detail',session}
  const admin={
    request:async({command}:{command:{driver:string}})=>({result:command.driver==='codex'?detail:{kind:'error',code:'unknown-native-session'}}),
    recentHistory:vi.fn(),
  }
  const send=vi.fn()
  const read=external.externalReader({admin} as never,()=>'Codex',()=>false,send,()=>true)
  const request={type:'phone.history',session:'s',request:'read',recent:true} as const
  const giant={role:'assistant',text:'\x01'.repeat(200000)}
  const newest={role:'assistant',text:'new'}
  const older=[{role:'tool',text:'skip'},giant]
  admin.recentHistory.mockResolvedValueOnce({...detail,next:5,messages:[...older,newest]})
  await read(request)
  expect(send.mock.lastCall![0]).toMatchObject({next:7,messages:[newest]})
  admin.recentHistory.mockResolvedValueOnce({...detail,next:5,messages:older})
  await read({...request,offset:7})
  expect(send.mock.lastCall![0]).toMatchObject({next:5,messages:[giant]})
  const outputs=Object.fromEntries(Array.from({length:60},(_,i)=>[i,'x'.repeat(950)]))
  const files=Array.from({length:85},(_,i)=>({path:String(i),additions:1,deletions:0}))
  admin.recentHistory.mockResolvedValueOnce({...detail,next:null,files,messages:[{...newest,outputs},{...newest,outputs}]})
  await read(request)
  const page=send.mock.lastCall![0]
  expect(page.fileCount).toBe(85)
  expect(page.files).toHaveLength(80)
  expect(page.messages[1].outputs).toEqual(outputs)
  expect(Buffer.byteLength(JSON.stringify(page.messages.map((m:{outputs:unknown})=>m.outputs)))).toBeLessThanOrEqual(65536)
})

it('negotiates v21 through v40 per peer while keeping Gemini child sessions visible', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-phone-'))
  const ledger = await openLedger(dir.path)
  const state = ledger.desktopState()
  const device = { deviceId: 'phone', generation: 1, host: 'host', status: 'active', name: 'Phone', access: 'control' } as const
  const history = { type: 'phone.external', request: 'r', session: 'master', state: 'available', driver: 'gemini',
    ticket: 'takeover', messages: [{ role: 'user', text: 'original' }], next: null } as const
  vi.spyOn(external, 'externalReader').mockImplementation((_ledger, _allowed, _control, send) => async () =>
    send({ ...history, messages: [...history.messages] }))
  const child = transition(state, { type: 'dispatch', operationId: 'start', taskId: 'task', runId: 'run',
    attemptId: 'a', sessionId: 'child', turnId: 'turn', input: 'test', workspaceId: dir.path, execution: { routeId: 'gemini' },
    name: taskLabel({ title: 'Child', master_session_id: 'master', master_source: 'CLI' })! }, 1)
  child.state.decisions.ask = { status:'pending', turnId:'turn', requestedAt:2, request:{
    requestId:'ask', attemptId:'a', revision:1, stepId:'tool', kind:'approval', prompt:'pwd',
    detail:{kind:'approval',text:'pwd',sessionApproval:false}
  } }
  vi.spyOn(ledger, 'desktopState').mockReturnValue(child.state)
  try {
    vi.spyOn(ledger.desktop, 'sessionSummary').mockReturnValue({
      run:'run', session:'child', attempt:'a', turnId:'turn', title:'Child', provider:'gemini',
      origin:'delegated', projectId:dir.path, state:'running', pending:0, checkpoint:'none', merge:'unavailable',
      activity:'commandExecution', stoppedBy:'master', repeatedCommand:{command:'pwd',times:8}, quotaPause:{auto:true,resetsAt:1000},
    })
    expect(versions).toEqual({ min: PROTOCOL_VERSION, max: PROTOCOL_VERSION })
    for (const max of [21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 38, 39, 40]) {
      const closed = Promise.withResolvers<void>()
      const sent: Json[] = []
      const peer = mobilePeer(dir.path, ledger, { closed: closed.promise, close: closed.resolve, send: frame => sent.push(frame) },
        device, () => ({ deviceId:device.deviceId, generation:device.generation, role: 'phone', deploymentId: 'host', roomId: 'host', ticket: 't', deviceKey: 'k', expiresAt: 1 }),
        closed.resolve, { projects: [
          { id: 'test', name: 'Test', path: dir.path, conflictPolicy: 'parallel' },
          { id: 'queued', name: 'Queued', path: dir.path, conflictPolicy: 'queue' },
        ], profiles: [{ routeId: 'gemini' }] })
      await peer({ type: 'hello', client: 'mobile', versions: { min: 21, max } })
      expect(sent).toContainEqual(expect.objectContaining({ type: 'phone.catalog', projects: [
        { id: 'test', name: 'Test', ...(max >= 23 && { conflictPolicy: 'parallel' }) },
        { id: 'queued', name: 'Queued', conflictPolicy: 'queue' },
      ] }))
      expect(sent[0]).toMatchObject({ type: 'welcome', versions: { min: 21, max: PROTOCOL_VERSION }, version: max })
      if(max<39)expect(JSON.stringify(sent)).not.toContain('"modelServices"')
      else expect(sent).toContainEqual(expect.objectContaining({type:'phone.catalog',modelServices:[]}))
      const access=PhoneFrame.parse(sent[1])
      if(access.type!=='phone.access')throw Error('missing access')
      expect(access.hostVersion).toEqual(max>=36 ? {version:productVersion,build:buildNumber} : undefined)
      const summaries = sent.filter(frame => frame && typeof frame === 'object' && 'type' in frame && frame.type === 'phone.summary')
      for (const frame of summaries) {
        const summary = PhoneFrame.parse(frame)
        if (summary.type !== 'phone.summary') throw Error(summary.type)
        if (!summary.more) expect(summary.decisions[0].decision.stepId).toBe(max >= 31 ? 'tool' : undefined)
        for (const row of summary.sessions) {
          if(row.session==='master' && max===30) expect(row.state).toBeUndefined()
          if(row.session==='child')expect(row.activity).toBe(max>=28?'commandExecution':undefined)
          expect(row).not.toHaveProperty('stoppedBy')
          expect(row).not.toHaveProperty('repeatedCommand')
          expect(row).not.toHaveProperty('quotaPause')
        }
      }
      expect(summaries).toContainEqual(expect.objectContaining({ sessions: [
        expect.objectContaining({ session: 'child', parentSessionId: 'master' }),
      ] }))
      if(max>=28){
        const at=sent.length
        await peer({type:'phone.organize',request:'refresh',seed:false,patch:{},refresh:true})
        expect(sent.slice(at)).toContainEqual(expect.objectContaining({type:'phone.summary'}))
        expect(sent.at(-1)).toMatchObject({type:'phone.preferences',ack:'refresh'})
      }
      await peer({ type: 'phone.history', session: 'master', request: 'r' })
      expect(PhoneFrame.parse(sent.at(-1))).toEqual(max >= 22 ? history : {
        type: 'phone.external', request: 'r', session: 'master', state: 'readonly', messages: [], next: null,
      })
      closed.resolve()
    }
  } finally {
    vi.restoreAllMocks()
    await ledger.close()
  }
})

it('keeps a Claude call without a result readable on installed phones', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-phone-claude-'))
  const root = join(dir.path, '.claude')
  vi.stubEnv('HOME', dir.path)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  const project = join(root, 'projects/sample')
  mkdirSync(project, { recursive: true })
  const prompt = { type:'user', sessionId:'main', cwd:dir.path, message:{role:'user',content:'go'} }
  writeFileSync(join(project,'main.jsonl'), [prompt,
    {type:'assistant', message:{role:'assistant',content:[{type:'tool_use',name:'Read',id:'a'}]}},
    {type:'system',subtype:'turn_duration',durationMs:1200}
  ].map(r=>JSON.stringify(r)).join('\n'))
  const ledger = await openLedger(dir.path)
  try {
    const send = vi.fn()
    await external.externalReader(ledger, ()=>'Claude Code', ()=>false, send)({type:'phone.history',request:'r',session:'main'})
    expect(PhoneFrame.parse(send.mock.lastCall![0])).toMatchObject({messages:[{text:'go'},{meta:{tools:[{status:'failed'}]}}]})
  } finally {
    await ledger.close()
    vi.unstubAllEnvs()
  }
})

it('pages intact v30 turns from newest with separate earlier process reads and real live totals',async()=>{
  const session={driver:'codex',nativeId:'s',cwd:'/tmp',updatedAt:1}
  const detail={kind:'detail',session}
  const prompts=Array.from({length:12},(_,i)=>({role:'user',text:'q'+i}))
  const tools=Array.from({length:95},(_,i)=>({name:'Bash',summary:'ls '+i,status:i===94?'running':'done'}))
  const files=tools.map(t=>({path:t.summary,additions:1,deletions:0}))
  const admin={
    request:async({command}:{command:{driver:string}})=>({result:command.driver==='codex'?detail:{kind:'error',code:'unknown-native-session'}}),
    turnHistory:async()=>({...detail,live:{active:true},messages:[...prompts,{role:'assistant',text:'',meta:{tools,files,thinking:'a'.repeat(5000)}}]})
  }
  const send=vi.fn()
  const read=external.externalReader({admin} as never,()=>'Codex',()=>false,send,()=>true,undefined,()=>true)
  const request={type:'phone.history',session:'s',request:'r'} as const
  await read(request)
  const frame=PhoneFrame.parse(send.mock.lastCall![0])
  if (frame.type!=='phone.external') throw Error(frame.type)
  expect(frame.turns).toHaveLength(10)
  expect(frame.turns?.at(-1)).toMatchObject({number:11,status:'running',operations:95,omittedOperations:15,fileCount:95,omittedFiles:15,omittedProcess:16})
  await read({...request,turnOffset:frame.next!})
  expect(send.mock.lastCall![0]).toMatchObject({next:null,turns:[{user:'q0'},{user:'q1'}]})
  await read({...request,processTurn:11,before:16})
  const page=send.mock.lastCall![0]
  expect(page).toMatchObject({next:null,turns:[{number:11}]})
  expect(page.turns[0].process).toHaveLength(16)
  expect(page.turns[0].process[0]).toMatchObject({kind:'thinking',length:5000,text:'a'.repeat(4096)})
})

it('sends steers in v30 process order while preserving installed phone messages',async()=>{
  const session={driver:'codex',nativeId:'s',cwd:'/tmp',updatedAt:1}
  const image={name:'photo.png',file:'photo.png'}
  const messages=[{role:'user',text:'first'},{role:'user',steer:true,text:'more',meta:{images:[image]}},{role:'assistant',text:'done'}]
  const detail={kind:'detail',session,messages,next:null}
  const admin={
    request:async({command}:{command:{driver:string}})=>({result:command.driver==='codex'?detail:{kind:'error',code:'unknown-native-session'}}),
    recentHistory:async()=>detail,turnHistory:async()=>detail
  }
  const send=vi.fn(),remember=vi.fn()
  const reader=(v:number)=>external.externalReader({admin} as never,()=>'Codex',()=>false,send,()=>v>=28,remember,()=>v>=30)
  const request={type:'phone.history',session:'s',request:'r',recent:true} as const
  await reader(30)(request)
  expect(PhoneFrame.parse(send.mock.lastCall![0])).toMatchObject({turns:[{user:'first',answer:'done',process:[{kind:'steer',text:'more',images:[image]}]}]})
  expect(remember).toHaveBeenCalledWith('s','/tmp',[image],'codex')
  for (const version of [21,29,30]) {
    await reader(version)({...request,offset:0})
    const frame=send.mock.lastCall![0]
    expect(frame.messages.map((m:{text:string})=>m.text)).toEqual(['first','more','done'])
    expect(frame.messages[1].steer).toBe(version===30?true:undefined)
  }
})

it('returns read-only Gemini history without a takeover ticket when session loading is unavailable',async()=>{
  const session={driver:'gemini',nativeId:'s',cwd:'/repo',loadSession:false}
  const admin={request:async({command}:{command:{driver:string}})=>({result:command.driver==='gemini'
    ?{kind:'detail',session,messages:[],next:null}:{kind:'error',code:'unknown-native-session'}})}
  const send=vi.fn()
  const read=external.externalReader({admin} as never,()=>'Gemini CLI',()=>true,send)
  await read({type:'phone.history',session:'s',request:'r'})
  expect(send.mock.lastCall![0]).toMatchObject({state:'readonly'})
  expect(send.mock.lastCall![0]).not.toHaveProperty('ticket')
})

it('drops the client and completes shutdown when upload cleanup fails',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-close-'))
  const device={deviceId:'test',status:'active',access:'control',generation:1}
  writeFileSync(join(dir.path,'phones.json'),JSON.stringify({host:'fixture',address:'127.0.0.1',port:0,devices:[device]}))
  const ledger=await openLedger(dir.path)
  const server=await phoneServer(dir.path,ledger,()=>false,undefined,{get:async()=>Buffer.alloc(32).toString('base64'),set:vi.fn()})
  const photos=transfers.uploads(dir.path,device)
  const close=vi.spyOn(photos,'close').mockRejectedValue(Error('cleanup'))
  using mock=vi.spyOn(transfers,'uploads').mockReturnValue(photos)
  const link=Promise.withResolvers<void>()
  try{
    server.listener.onSession({phoneId:device.deviceId,closed:link.promise} as WireSession)
    expect(server.connected()).toBe(1)
    link.resolve()
    await server.close()
    expect(mock).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(server.connected()).toBe(0)
  }finally{await ledger.close()}
})

it('only returns enabled quota windows for the published binding selected by a v34 phone',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-quota-'))
  const save=(name:string,value:unknown)=>writeFileSync(join(dir.path,name+'.json'),JSON.stringify(value))
  const modelServices=['one','two'].map(id=>({id,baseUrl:'https://'+id+'.invalid/v1',protocol:'openai-responses',models:['same']}))
  const bindings=modelServices.map(s=>({serviceId:s.id,routeId:'custom--'+s.id,models:['same']}))
  save('settings',{settingsVersion:2,modelServices,customProviders:[{id:'custom',baseUrl:modelServices[0].baseUrl,
    protocol:'openai-responses',driver:'codex',bindings}]})
  save('extensions',{enabled:{usage:true}})
  const updatedAt=Date.now()
  save('quota-windows',bindings.map((b,i)=>({routeId:b.routeId,family:'codex',window:'weekly',
    resetsAt:null,updatedAt,usedPercent:i?99:0})))
  const ledger=await openLedger(dir.path)
  const device={deviceId:'phone',generation:1,host:'host',status:'active',name:'Phone',access:'control'} as const
  const closed=Promise.withResolvers<void>()
  const replies=new Map<string,unknown>()
  try{
    const peer=mobilePeer(dir.path,ledger,{closed:closed.promise,close:closed.resolve,send:frame=>{
      if(frame && typeof frame==='object' && 'type' in frame && frame.type==='phone.result')
        replies.set(String(frame.request),JSON.parse(String(frame.data)))
    }},device,()=>({...device,role:'phone',deploymentId:'host',roomId:'host',ticket:'t',deviceKey:'k',expiresAt:1}),
      closed.resolve,{projects:[],profiles:[{routeId:'custom',serviceId:'one',model:'same'}]})
    await peer({type:'hello',client:'mobile',versions:{min:21,max:34}})
    const query=async(request:string,serviceId:string,routeId='custom')=>{
      await peer({type:'phone.action',request,action:{kind:'quota',routeId,serviceId,model:'same'}})
      await vi.waitFor(()=>expect(replies.has(request)).toBe(true))
      return replies.get(request)
    }
    expect(await query('first','one')).toEqual([{window:'weekly',remaining:100,resetsAt:null,validUntil:updatedAt+86400000}])
    expect(await query('second','two')).toMatchObject([{remaining:1}])
    expect(await query('hidden','one','custom--one')).toEqual([])
    expect(await query('missing','other')).toEqual([])
    save('extensions',{enabled:{usage:false}})
    expect(await query('disabled','one')).toEqual([])
  }finally{closed.resolve();await ledger.close()}
})

it('syncs v39 service changes and confines credentials to explicit control actions',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-services-'))
  const ledger=await openLedger(dir.path)
  const device:import('@clef/contracts').PairedDevice={deviceId:'phone',generation:1,host:'host',status:'active',name:'Phone',access:'control'}
  const closed=Promise.withResolvers<void>()
  const replies=new Map<string,unknown>()
  const catalogs:Json[]=[]
  const keys=new Map<string,string>()
  const catalog={projects:[],profiles:[]}
  try{
    const peer:ReturnType<typeof mobilePeer>=mobilePeer(dir.path,ledger,{closed:closed.promise,close:closed.resolve,send:frame=>{
      if(frame && typeof frame==='object' && 'type' in frame){
        if(frame.type==='phone.result')replies.set(String(frame.request),JSON.parse(String(frame.data)))
        if(frame.type==='phone.catalog')catalogs.push(frame)
      }
    }},device,()=>({...device,role:'phone',deploymentId:'host',roomId:'host',ticket:'t',deviceKey:'k',expiresAt:1}),
      closed.resolve,catalog,undefined,undefined,undefined,{keys:{
        set:async(ref,value)=>{keys.set(ref.account,value)},
        get:async ref=>keys.get(ref.account)!,
        delete:async ref=>{keys.delete(ref.account)},
      },changed:()=>peer.updateCatalog(catalog)})
    await peer({type:'hello',client:'mobile',versions:{min:21,max:39}})
    const query=async(request:string,action:Json)=>{
      await peer({type:'phone.action',request,action})
      await vi.waitFor(()=>expect(replies.has(request)).toBe(true))
      return replies.get(request)
    }
    const id='svc-00000000-0000-4000-8000-000000000001',baseUrl='https://example.invalid'
    const service={id,baseUrl,name:'Test',models:['one','two'],protocol:'anthropic-messages',credentialType:'bearer'}
    const pull={kind:'pullServiceKey',id,baseUrl}
    const push={kind:'pushServiceKey',service,key:'secret'}
    expect(await query('create',{kind:'saveService',service})).toEqual({id})
    expect(catalogs.at(-1)).toMatchObject({modelServices:[{...service,hasKey:false}]})
    expect(await query('push',push)).toEqual({id})
    expect(catalogs.at(-1)).toMatchObject({modelServices:[{...service,hasKey:true}]})
    expect(JSON.stringify(catalogs)).not.toContain('secret')
    expect(readFileSync(join(dir.path,'settings.json'),'utf8')).not.toContain('secret')
    expect(await query('pull',pull)).toEqual({key:'secret'})
    expect(await query('edit',{kind:'saveService',service:{...service,name:'New',models:['two']}})).toEqual({id})
    expect(catalogs.at(-1)).toMatchObject({modelServices:[{name:'New',models:['two'],hasKey:true}]})
    expect(await query('wrong',{...pull,baseUrl:'https://other.invalid'})).toHaveProperty('error')
    expect(await query('move',{kind:'saveService',service:{...service,baseUrl:'https://other.invalid'}})).toHaveProperty('error')
    device.access='readOnly'
    for(const action of [pull,push,{kind:'deleteService',id}])
      expect(await query(action.kind,action)).toEqual({error:'当前设备仅可查看'})
    device.access='control'
    expect(await query('delete',{kind:'deleteService',id})).toEqual({id})
    expect(keys.size).toBe(0)
    expect(catalogs.at(-1)).toMatchObject({modelServices:[]})
  }finally{closed.resolve();await ledger.close()}
})

it('retains inline images across discovered history registrations and grants only exact successful deliveries',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-phone-images-'))
  const ledger=await openLedger(dir.path)
  const closed=Promise.withResolvers<void>()
  try {
    const cwd=join(dir.path,'project')
    const worktree=join(dir.path,'.clef','worktrees','task')
    mkdirSync(cwd)
    mkdirSync(worktree,{recursive:true})
    const path=join(worktree,'output.png')
    const data=readFileSync(new URL('../../../../../apps/mobile/icon.png',import.meta.url))
    writeFileSync(path,data)
    writeFileSync(join(cwd,'.gitignore'),'ignored.txt')
    writeFileSync(join(cwd,'ignored.txt'),'delivered')
    writeFileSync(join(cwd,'ordinary.txt'),'private')
    writeFileSync(join(cwd,'credentials.json'),'secret')
    const image={name:'0.image.png',file:'inline'}
    photoSource.set(image,{size:data.length,read:async(offset,length)=>data.subarray(offset,offset+length)})
    const session={nativeId:'root',driver:'claude',origin:'tui',cwd,title:'Images',updatedAt:1,writer:null} as const
    const detail:Parameters<typeof import('./turns.ts').turnPage>[0]={kind:'detail',session,next:null,messages:[
      {role:'user',text:'show'},
      {role:'assistant',text:'',meta:{images:[image],tools:[
        {name:'Read',summary:'image',status:'done'},
        {name:'SendUserFile',summary:'file',status:'done'},
        {name:'SendUserFile',summary:'file',status:'failed'},
      ]},deliveries:[{slot:1,files:[path,'ignored.txt','credentials.json']},{slot:2,files:['ordinary.txt']}]},
    ]}
    vi.spyOn(ledger.admin.feed,'snapshot').mockReturnValue({type:'desktop.external',changed:[],
      rows:[{session:'root',driver:'claude',title:'Images',updatedAt:1,running:true}]})
    vi.spyOn(ledger.admin.feed,'isDiscovered').mockReturnValue(true)
    vi.spyOn(ledger.admin,'request').mockImplementation(async({command})=>({result:'driver' in command && command.driver==='claude'
      ? detail : {kind:'error',code:'unknown-native-session'}} as never))
    vi.spyOn(ledger.admin,'turnHistory').mockResolvedValue(detail)
    const frames:PhoneFrame[]=[]
    const peer=mobilePeer(dir.path,ledger,{closed:closed.promise,close:closed.resolve,send:frame=>frames.push(frame as PhoneFrame)},
      {deviceId:'d',generation:1,host:'h',status:'active',name:'Phone',access:'control'},
      ()=>({deviceId:'d',generation:1,role:'phone',deploymentId:'h',roomId:'h',ticket:'t',deviceKey:'k',expiresAt:1}),closed.resolve)
    await peer({type:'hello',client:'mobile',versions})
    await peer({type:'phone.history',request:'process/read',session:'root'})
    const result=async(request:string)=>{
      const find=()=>frames.find(f=>f.type==='phone.result' && f.request===request)
      await vi.waitFor(()=>expect(find()).toBeDefined())
      const frame=find()!
      if(frame.type==='phone.result')return JSON.parse(frame.data)
    }
    const file=(await result('process/read')).pictures[0][0][0]
    async function preview(path:string,session='root',uploaded=false){
      const request='read/'+frames.length
      await peer({type:'phone.action',request,action:{kind:'preview',path,session,uploaded}})
      return result(request)
    }
    expect(await preview(file,'root',true)).toHaveProperty('asset')
    expect(await preview(path)).toHaveProperty('asset.name','output.png')
    expect(await preview('ignored.txt')).toMatchObject({text:'delivered'})
    expect(await preview('ordinary.txt')).toHaveProperty('error')
    expect(await preview('credentials.json')).toHaveProperty('error')
    expect(await preview(path,'other')).toHaveProperty('error')
  } finally {
    closed.resolve()
    vi.restoreAllMocks()
    await ledger.close()
  }
})
