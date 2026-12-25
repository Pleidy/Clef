import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempDisposableSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Command } from '@clef/contracts'
import { exportSession } from '@clef/export'
import { initialState, transition } from '@clef/orchestrator'
import { openStore } from '@clef/store'
import { planCommand } from '../../commands/index.ts'
import { gitWorkspace } from '../../commands/workspace.ts'
import { uploads } from './uploads.ts'
import { task } from './tasks.ts'

it('uses only computer-owned project settings and never forwards phone worktree or permission flags', () => {
  const request = { kind: 'dispatch', runId: 'r', taskId: 't', sessionId: 'existing', prompt: 'check',
    projectId: 'demo', isolation: 'worktree', execution: { routeId: 'codex', permissionMode: 'full' } } as const
  expect(task(request, [], {profiles:[],projects:[]}, 'phone','op')).toBeUndefined()
  const plain = task({...request,projectId:'clef:temporary'}, [], { profiles: [], projects: [] }, 'phone', 'op')!
  expect(plain.by.source).toBe('phone')
  expect(plain.body).toMatchObject({ isolation: undefined, execution: { routeId: 'codex' } })
  expect(plain.body).not.toHaveProperty('sessionId')
  const profile = { routeId: 'codex', model: 'model', profile: '63A', effort: 'high' }
  const catalog = { profiles: [profile], projects: [{ id: 'demo', name: 'Demo', path: '/demo', isolation: 'worktree' as const }] }
  const engine = task({ ...request, execution: profile }, ['photo.jpg'], catalog, 'device', 'op')!
  expect(engine.body).toMatchObject({ projectId: '/demo', execution: profile, isolation: 'worktree' })
  expect(engine.body.prompt).toContain('photo.jpg')
  expect(task({ ...request, projectId: 'other' }, [], catalog, 'device', 'op')).toBeUndefined()
  const resume: Command['body'] = { kind: 'resume', sessionId: 'session', attemptId: 'current', prompt: 'go' }
  expect(task(resume, [], catalog, 'device', 'op')!.by.source).toBe('phone')
  expect(task({...resume,prompt:undefined}, [], catalog, 'device', 'op')!.body.prompt).toBeUndefined()
})

it('uses the published conflict policy for two writes to the same project', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-project-'))
  execFileSync('git', ['init', '-q', dir.path])
  const store = await openStore(dir.path)
  const projectPath = realpathSync(dir.path)
  const existing = transition(initialState(), { type: 'dispatch', taskId: 't', runId: 'r', operationId: 'start',
    attemptId: 'a', sessionId: 's', turnId: 'turn', name: 'first', input: 'write', workspaceId: projectPath }, 1)
  try {
    for (const conflictPolicy of ['parallel', 'worktree', 'queue'] as const) {
      const project = { id: 'demo', name: 'Demo', path: projectPath, isolation: 'auto' as const, conflictPolicy }
      const request = task({ kind: 'dispatch', taskId: 'ignored', runId: 'ignored', projectId: project.id,
        execution: { routeId: 'codex' }, isolation: 'shared', prompt: 'write' }, [],
        { projects: [project], profiles: [] }, 'phone', 'second')!
      const plan = await planCommand(existing.state, store, gitWorkspace(dir.path), request.body, request.by,
        'second', 2, cmd => ({ operationId: cmd.operationId, target: 'second', content: cmd, events: [] }),
        (_, body) => body.kind === 'dispatch' ? { type: 'dispatch', runId: body.runId, taskId: body.taskId,
          workspaceId: body.projectId!, sessionId: 'second', attemptId: 'b', turnId: 'next', name: 'second',
          input: body.prompt } : undefined, {})
      expect(plan.result).toMatchObject({ status: 'accepted', state: conflictPolicy === 'queue' ? 'queued' : 'started' })
      if (conflictPolicy === 'worktree') {
        const state = plan.next!.state
        expect(state.tasks[state.attempts.b.taskId].worktree?.project).toBe(projectPath)
      }
    }
  } finally {
    await store.close()
  }
})

it('exports verified photos after handle release and removes cancelled or disconnected transfers', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'clef-upload-'))
  const files = uploads(temp.path)
  const data = Buffer.from('photo')
  const send = (id: string, part: Parameters<typeof files.receive>[0]['part']) =>
    files.receive({ type: 'phone.upload', id, part })
  const begin = { kind: 'begin', extension: 'jpg', name:'../../目录\\...原\u0000图.jpg', size: data.length } as const
  expect((await send('big',{...begin,size:33*1024*1024})).status).toBe('failed')
  for (const id of ['save', 'cancel', 'partial', 'bad']) await send(id, begin)
  expect((await send('cancel', { kind: 'cancel' })).status).toBe('cancelled')
  expect((await send('bad', { kind: 'chunk', offset: 1, data: data.toString('base64') })).status).toBe('failed')
  expect((await send('save', { kind: 'chunk', offset: 0, data: data.toString('base64') })).received).toBe(5)
  expect(files.paths(['save'])).toBeUndefined()
  expect((await send('save', { kind: 'finish', sha256: createHash('sha256').update(data).digest('base64') })).status).toBe('ready')
  const [path] = files.paths(['save'])!
  const catalog = { projects: [], profiles: [] }
  const { body } = task({ kind: 'dispatch', taskId: 't', runId: 'r', execution: { routeId: 'codex' },
    projectId:'clef:temporary', prompt: 'photo', attachments: ['save'] }, [path], catalog, 'phone', 'new')!
  const resume = task({ kind: 'resume', sessionId: 's', attemptId: 'a', attachments: ['save'] },
    [path], catalog, 'phone', 'more')!
  expect(resume.body.attachments).toEqual(body.attachments)
  expect(body.attachments?.[0]).toMatch(/^[a-f0-9-]{36}\/原图.jpg$/)
  files.retain(['save'])
  await files.close()
  expect(readdirSync(join(temp.path, 'attachments'))).toHaveLength(1)
  const exported = await exportSession({ sessionId: 's', title: 'Demo', turns: [
    { turnId: 't', prompt: 'photo', status: 'completed', exchanges: [], attachments: body.attachments },
  ] }, join(temp.path, 'attachments'), join(temp.path, 'photo.json'), 'json')
  expect(JSON.parse(readFileSync(exported, 'utf8')).turns[0].attachments[0].data).toBe(data.toString('base64'))
})

it('switches a published model on the original session without changing its permissions or old turn', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-phone-model-'))
  const store = await openStore(dir.path)
  try {
    const execution = { routeId: 'codex', model: 'model-a', permissionMode: 'read-only' }
    const start = transition(initialState(), { type: 'dispatch', taskId: 't', runId: 'r', operationId: 'start',
      attemptId: 'a', sessionId: 's', turnId: 'turn', name: 'first', input: 'ask', workspaceId: dir.path, execution }, 1)
    const effectId = start.effects[0].effectId
    const sent = transition(start.state, { type: 'sent', operationId: 'sent', effectId }, 2)
    const ready = transition(sent.state, { type: 'confirmed', operationId: 'ok', effectId }, 3)
    const state = transition(ready.state, { type: 'finish', operationId: 'end', turnId: 'turn', attemptId: 'a',
      completed: true, checks: 'passed', summary: 'ok' }, 4).state
    const catalog = { projects: [], profiles: [{ routeId: 'codex', model: 'model-b' }] }
    const resume = { kind: 'resume', attemptId: 'a', sessionId: 's', prompt: 'next',
      execution: { ...catalog.profiles[0], permissionMode: 'full-access', effort: 'high' } } as const
    expect(task(resume, [], { projects: [], profiles: [] }, 'phone', 'x')).toBeUndefined()
    const request = task(resume, [], catalog, 'phone', 'next')!
    const run = (body: Command['body']) => planCommand(state, store, gitWorkspace(dir.path), body, request.by,
      'next', 5, cmd => ({ operationId: cmd.operationId, target: 's', content: cmd, events: [] }), () => undefined, {})
    const plan = await run(request.body)
    expect(plan.result).toMatchObject({ status: 'accepted', sessionId: 's', attemptId: 'a' })
    expect(plan.next!.state.sessions.s.execution).toMatchObject({ ...execution, model: 'model-b', effort: 'high' })
    expect(state.sessions.s.execution).toEqual(execution)
    const allowed = await run({ ...resume, requestedPermission: 'ask' })
    expect(allowed.next!.state.sessions.s).toMatchObject({ access: 'full', execution: { permissionMode: 'ask' } })
    const limited = await run({ ...resume, requestedPermission: 'read-only' })
    expect(limited.next!.state.sessions.s).toMatchObject({ access: 'read-only', execution: { permissionMode: 'read-only' } })
    const desktop = (name: string) => planCommand(state, store, gitWorkspace(dir.path),
      { kind: 'resume', sessionId: 's', attemptId: 'a', requestedPermission: 'assisted', prompt: 'next' },
      { source: 'mac', name }, 'next', 5, cmd => ({ operationId: cmd.operationId, target: 's', content: cmd, events: [] }), () => undefined, {})
    expect((await desktop('desktop')).next!.state.sessions.s.execution).toEqual({ ...execution, permissionMode: 'assisted' })
    expect((await desktop('cli')).result).toMatchObject({ reason: 'permission-restricted' })
    state.sessions.s.analysis = true
    expect((await desktop('desktop')).result).toMatchObject({ reason: 'permission-restricted' })
    expect((await run({ ...resume, requestedPermission: 'full-access' })).result).toMatchObject({ reason: 'permission-restricted' })
    expect((await run({ ...resume, execution: { routeId: 'claude' } })).result).toMatchObject({ reason: 'different-provider' })
  } finally { await store.close() }
})

it('preserves the Clef session across approved services without passing native thread IDs or default rules', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-phone-bindings-'))
  const store = await openStore(dir.path)
  try {
    const modelServices = ['one','two'].map(id => ({ id, baseUrl: 'https://' + id + '.invalid/v1',
      protocol: 'openai-responses' as const, models: ['same', 'other'] }))
    const bindings = modelServices.map(s => ({ serviceId: s.id, routeId: 'clef-verify--' + s.id, models: ['same'] }))
    const config = { modelServices, customProviders: [{ id: 'clef-verify', baseUrl: modelServices[0].baseUrl,
      protocol: modelServices[0].protocol, driver: 'codex' as const, bindings,
      modelProfiles: [{ id: 'default', alias: '默认', serviceId: 'one', model: 'same',
        guardrails: { enabled: true, text: 'must opt in' } }] }] }
    const execution = { routeId: 'clef-verify--one', model: 'same', permissionMode: 'ask' }
    const start = transition(initialState(), { type: 'dispatch', taskId: 't', runId: 'r', operationId: 'start',
      attemptId: 'a', sessionId: 's', turnId: 'turn', name: 'first', input: 'ask', workspaceId: dir.path, execution }, 1)
    const effectId = start.effects[0].effectId
    const sent = transition(start.state, { type: 'sent', operationId: 'sent', effectId }, 2)
    const ready = transition(sent.state, { type: 'confirmed', operationId: 'ok', effectId }, 3)
    const state = transition(ready.state, { type: 'finish', operationId: 'end', turnId: 'turn', attemptId: 'a',
      completed: true, checks: 'passed', summary: 'ok' }, 4).state
    Object.assign(state.sessions.s, { providerSessionId: 'private-thread' })
    const plain = { routeId: 'clef-verify', serviceId: 'one', model: 'same' }
    const catalog = { projects: [], profiles: [plain], routes: [{ id: 'clef-verify', name: 'clef-verify',
      models: bindings.map(b => ({ id: 'same', label: b.serviceId, serviceId: b.serviceId, efforts: [] })) }] }
    const change = { kind: 'resume', attemptId: 'a', sessionId: 's', prompt: 'next', execution: plain } as const
    const run = async (serviceId: string, requestedPermission?: 'assisted') => {
      const request = task({ ...change, requestedPermission, execution: { ...plain, serviceId } }, [], catalog, 'phone', 'next')!
      return planCommand(state, store, gitWorkspace(dir.path), request.body, request.by, 'next', 5,
        cmd => ({ operationId: cmd.operationId, target: 's', content: cmd, events: [] }), () => undefined, config)
    }
    const active = { ...plain, effort: 'high' }
    const permissionOnly = { ...change, execution: active, requestedPermission: 'assisted' } as const
    expect(task(permissionOnly, [], catalog, 'phone', 'change', active)?.body.execution?.effort).toBe('high')
    expect(task(permissionOnly, [], catalog, 'phone', 'change', { ...active, serviceId: 'two' })).toBeUndefined()
    expect(task(permissionOnly, [], catalog, 'phone', 'change', { ...active, effort: 'low' })).toBeUndefined()
    const same = (await run('one', 'assisted')).next!.state.sessions.s
    expect(same).toMatchObject({ providerSessionId: 'private-thread', execution: { permissionMode: 'assisted' } })
    expect(same.execution?.profile).toBeUndefined()
    const next = (await run('two')).next!.state.sessions.s
    expect(next).toMatchObject({ sessionId: 's', execution: { routeId: 'clef-verify--two', model: 'same', permissionMode: 'ask' } })
    expect(next).not.toHaveProperty('providerSessionId')
    expect(next.execution?.profile).toBeUndefined()
    for (const override of [{ serviceId: 'unknown' }, { model: 'other' }]) {
      expect(task({ ...change, execution: { ...plain, ...override } }, [], catalog, 'phone', 'next')).toBeUndefined()
    }
  } finally { await store.close() }
})

it('resumes partial uploads only for the same device generation, preserving the digest and cancel semantics', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'clef-resume-'))
  const device = { deviceId: 'a', generation: 2 }
  const start = (id: string) => ({ type: 'phone.upload', id,
    part: { kind: 'begin', resumeId: 'f'.repeat(64), size: 6, extension: 'png' } } as const)
  const chunk = (id: string, offset: number, text: string) => ({ type: 'phone.upload', id,
    part: { kind: 'chunk', offset, data: Buffer.from(text).toString('base64') } } as const)
  const first = uploads(temp.path, device)
  await first.receive(start('first'))
  await first.receive(chunk('first', 0, 'abc'))
  await first.close(true)
  for (const other of [{ ...device, generation: 3 }, { ...device, deviceId: 'b' }]) {
    const denied = uploads(temp.path, other)
    expect((await denied.receive(start('other'))).received).toBe(0)
    await denied.close()
  }
  const next = uploads(temp.path, device)
  expect((await next.receive(start('next'))).received).toBe(3)
  expect((await next.receive(chunk('next', 3, 'def'))).received).toBe(6)
  expect((await next.receive({ ...start('next'), part: { kind: 'finish', sha256: createHash('sha256').update('abcdef').digest('base64') } })).status).toBe('ready')
  await next.close(true)
  const last = uploads(temp.path, device)
  expect((await last.receive(start('final'))).status).toBe('ready')
  expect(readFileSync(last.paths(['final'])![0], 'utf8')).toBe('abcdef')
  await last.receive({ ...start('final'), part: { kind: 'cancel' } })
  await last.close(true)
  expect(readdirSync(join(temp.path, 'attachments'))).toEqual([])
})

it('preserves steer for quick replies without overriding the current execution', () => {
  const body = { kind: 'resume', sessionId: 's', attemptId: 'a', prompt: 'A', mode: 'steer' } as const
  expect(task(body, [], { projects: [], profiles: [] }, 'phone', 'op')?.body).toMatchObject(body)
})

it('allows two simultaneous seven-file messages on the same connection',async()=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),'clef-parallel-files-'))
  const files=uploads(temp.path)
  for(let i=0;i<7;i++)for(const session of ['a','b']){
    expect((await files.receive({type:'phone.upload',id:session+i,part:{kind:'begin',extension:'png',size:1}})).status).toBe('uploading')
  }
  await files.close()
})
