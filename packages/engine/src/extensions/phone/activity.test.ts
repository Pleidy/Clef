import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PhoneFrame } from '@clef/contracts'
import { OutputStore } from '@clef/output'
import type { Turn } from '@clef/orchestrator'
import { openStore } from '@clef/store'
import { evidence } from '../../commands/provider.ts'
import { toolSteps } from '../../files/tools.ts'
import { ProviderOutput } from '../../projections/provider.ts'
import { operationDetails } from '../../projections/operation.ts'
import { activity } from './activity.ts'
import { task } from './tasks.ts'

it('serves only scoped attachments and public summaries, including chunked generated images', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-mobile-artifacts-'))
  using outside = mkdtempDisposableSync(join(tmpdir(), 'clef-private-'))
  writeFileSync(join(dir.path, 'report.pdf'), 'project file')
  writeFileSync(join(dir.path, 'index.html'), '<html></html>')
  writeFileSync(join(dir.path, 'plot.svg'), '<svg/>')
  writeFileSync(join(outside.path, 'private.pdf'), 'private bytes')
  symlinkSync(join(outside.path, 'private.pdf'), join(dir.path, 'linked.pdf'))
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  const original = Buffer.alloc(52000, 37)
  await store.open('turn')
  for (const item of [
    { type: 'reasoning', id: 'thought', summary: ['Public'], content: ['private bytes'] },
    { type: 'imageGeneration', id: 'picture', result: original.toString('base64') },
  ]) await store.append('turn', Buffer.from(JSON.stringify({ method: 'item/completed', params: { item } }) + '\n'))
  await store.close('turn')
  const frames: PhoneFrame[] = []
  const view = activity(dir.path, 'sub', f => frames.push(PhoneFrame.parse(f)))
  const t = { turnId: 'turn', input: '', workspaceId: dir.path, endedAt: 10 } as Turn
  const folder = 'eca04fa4-f82f-4813-80ee-823730eadaa2'
  mkdirSync(join(dir.path, 'attachments', folder), { recursive: true })
  writeFileSync(join(dir.path, 'attachments', folder, '原稿.txt'), 'draft')
  await view.history(t, ['linked.pdf', 'report.pdf', 'index.html', 'plot.svg'], () => true, [folder + '/原稿.txt'])
  expect(frames[0]).toMatchObject({assets:[{name:'原稿.txt',input:true}]})
  const frame = frames.at(-1)!
  if (frame.type !== 'phone.activity') throw Error('expected activity')
  expect(JSON.stringify(frame)).not.toContain('private bytes')
  expect(frame.steps[0].detail).toBe('Public')
  expect(frame.assets.map(a => a.name)).toEqual(['原稿.txt', '生成图片.png', 'report.pdf', 'index.html', 'plot.svg'])
  const id = frame.assets[1].id
  await view.download(id, 0)
  await view.download(id, 49152)
  const data = frames.flatMap(f => f.type === 'phone.chunk' ? [Buffer.from(f.data, 'base64')] : [])
  expect(Buffer.concat(data).equals(original)).toBe(true)
  await activity(dir.path, 'other', f => frames.push(f)).download(id, 0)
  expect(frames.at(-1)).toMatchObject({ failed: true, data: '' })
})

it('retains a published configuration while validating overrides against actual model capabilities', () => {
  const config = { routeId: 'custom', profile: '63A', model: 'base', effort: 'high' }
  const catalog = { projects: [], profiles: [config], routes: [{ id: 'custom', name: 'my-relay',
    models: [{ id: 'sol', label: 'Sol', efforts: ['max', 'ultra'] }] }] }
  const choose = (model: string, effort: string) => task({ kind: 'resume', attemptId: 'a', sessionId: 's',
    prompt: 'next', execution: { ...config, model, effort } }, [], catalog, 'phone', 'operation')
  expect(choose('sol', 'ultra')?.body).toMatchObject({ execution: { profile: '63A', model: 'sol', effort: 'ultra' } })
  expect(choose('sol', 'high')).toBeUndefined()
  expect(choose('unknown', 'ultra')).toBeUndefined()
})

it('keeps cache revisions across subscriptions without reusing capabilities or stale files', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-cache-'))
  const path = join(dir.path, 'example.txt')
  writeFileSync(path, 'first')
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  await store.open('turn')
  await store.close('turn')
  const t = { turnId: 'turn', workspaceId: dir.path, endedAt: 10 } as Turn
  async function load(sub: string, modern: boolean, old?: string) {
    const sent: PhoneFrame[] = []
    const view = activity(dir.path, sub, f => sent.push(PhoneFrame.parse(f)), true, modern)
    await view.history(t, ['example.txt'], () => true)
    if (old) {
      await view.download(old, 0)
      expect(sent.at(-1)).toMatchObject({ failed: true })
    }
    if (sent[0].type !== 'phone.activity') throw Error('expected activity')
    return sent[0].assets[0]
  }
  const first = await load('a', true)
  const second = await load('b', true, first.id)
  expect(first.revision).toHaveLength(64)
  expect(first.revision).toBe(second.revision)
  expect(first.id).not.toBe(second.id)
  expect((await load('legacy', false)).revision).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 10))
  writeFileSync(path, 'other')
  expect((await load('changed', true)).revision).not.toBe(first.revision)
})

it.runIf(process.platform === 'darwin')('generates a smaller preview with its own scoped download handle', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-preview-test-'))
  const { copyFileSync, statSync } = await import('node:fs')
  const target = join(dir.path, 'art.png')
  copyFileSync(new URL('../../../../../apps/mobile/icon.png', import.meta.url), target)
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  await store.open('t')
  await store.close('t')
  const sent: PhoneFrame[] = []
  const view = activity(dir.path, 'sub', f => sent.push(PhoneFrame.parse(f)), true, true)
  await view.history({ turnId: 't', workspaceId: dir.path, endedAt: 1 } as Turn, ['art.png'], () => true)
  if (sent[0].type !== 'phone.activity') throw Error('expected activity')
  const asset = sent[0].assets[0]
  expect(asset.image?.width).toBeGreaterThan(0)
  const preview = asset.image!.preview!
  expect(preview.id).not.toBe(asset.id)
  expect(preview.size).toBeLessThan(statSync(target).size)
  await view.download(preview.id, 0)
  expect(sent.at(-1)).toMatchObject({ type: 'phone.chunk', failed: false, id: preview.id })
}, 15000)

it('allows only announced native children to load their own photos and files', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-child-files-'))
  writeFileSync(join(dir.path, 'child.txt'), 'task')
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  await store.open('turn')
  const push = (threadId: string, item: object) => store.append('turn', Buffer.from(JSON.stringify({
    method: 'item/completed', params: { threadId, item } }) + '\n'))
  await push('parent', { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', receiverThreadIds: ['a', 'b'], prompt: 'run' })
  for (const id of ['a', 'b']) await push(id, { type: 'imageGeneration', id: 'same', result: Buffer.from(id).toString('base64') })
  await push('a', { type: 'agentMessage', id: 'text', text: '[report](child.txt) [outside](../private.txt)' })
  await store.close('turn')
  const t = { turnId: 'turn', workspaceId: dir.path, endedAt: 10 } as Turn
  const sent: PhoneFrame[] = []
  const view = activity(dir.path, 'sub', f => sent.push(PhoneFrame.parse(f)), true, true)
  await view.history(t, [], () => true)
  expect(sent.at(-1)).toMatchObject({ type: 'phone.activity', assets: [] })
  sent.length = 0
  await view.childAssets(t, 'parent', () => true)
  expect(sent).toHaveLength(0)
  for (const id of ['a', 'b', 'a']) {
    await view.childAssets(t, id, () => true)
    const frame = sent.at(-1)
    if (frame?.type !== 'phone.activity' || frame.childId !== id) throw Error('missing child')
    expect(frame.assets.map(a => a.name)).toEqual(id === 'a' ? ['生成图片.png', 'child.txt'] : ['生成图片.png'])
    await view.download(frame.assets[0].id, 0)
    expect(sent.at(-1)).toMatchObject({ type: 'phone.chunk', data: Buffer.from(id).toString('base64') })
  }
})

it('publishes completed questions once per message in live and archived activity', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-mobile-questions-'))
  const t = { turnId: 'turn', input: '', workspaceId: dir.path } as Turn
  const item = { type: 'agentMessage', id: 'm1', delivery: 'async', questions: [
    { title: 'Choice', options: ['A', 'B'], private: 'secret' }, { options: [] }] }
  const frames: PhoneFrame[] = []
  const watch = () => activity(dir.path, 'sub', f => frames.push(PhoneFrame.parse(f)))
  const live = watch()
  const database = await openStore(dir.path)
  try {
    const output = new ProviderOutput(dir.path, database, () => undefined, async () => {}, () => {}, async () => {})
    const effect = { sessionId: 's', turnId: t.turnId, attemptId: 'a' } as Parameters<typeof output.command>[0]
    const stop = output.follow('s', t.turnId, () => {}, (operation, done) => {
      expect(JSON.stringify(operation)).not.toContain('secret')
      live.live(t, operation, done)
    })
    await output.command(effect, { method: 'item/started', params: { item } })
    expect(frames).toHaveLength(0)
    await output.command(effect, { method: 'item/completed', params: { item } })
    stop()
    output.follow('s', t.turnId, () => {}, (operation, done) => live.live(t, operation, done))()
  } finally { await database.close() }
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  await store.open('turn')
  for (let i = 0; i < 2; ++i) {
    await store.append('turn', Buffer.from(JSON.stringify({ method: 'item/completed', params: { item } }) + '\n'))
  }
  await store.close('turn')
  await watch().history(t, [], () => true)
  expect(frames).toHaveLength(3)
  for (const f of frames) {
    if (f.type !== 'phone.activity') throw Error('expected activity')
    expect(f.questions).toEqual([{ id: 'm1', items: [{ title: 'Choice', options: ['A', 'B'] }] }])
  }
})

it('keeps file evidence and completed tool steps across Claude, ACP, Pi and exec archives', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-tools-'))
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  const report = evidence()
  await store.open('turn')
  for (const frame of [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'Write', input: { file_path: 'c.md' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'done' }] } },
    { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'edit', locations: [{ path: 'a.md' }] } } },
    { method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' } } },
    { type: 'tool_execution_start', toolCallId: 'p', toolName: 'edit', args: { path: 'p.md' } },
    { type: 'tool_execution_end', toolCallId: 'p', isError: false },
    { type: 'item.completed', item: { type: 'file_change', id: 'e', changes: [{ path: 'e.md' }] } },
  ]) {
    report.observe(frame)
    await store.append('turn', Buffer.from(JSON.stringify(frame) + '\n'))
  }
  await store.close('turn')
  expect(report.result(true, '').artifacts.map(a => a.ref)).toEqual(['c.md', 'a.md', 'p.md', 'e.md'])
  expect((await toolSteps(dir.path, 'turn')).map(s => s.status)).toEqual(Array(4).fill('completed'))
  const sent: PhoneFrame[] = []
  await activity(dir.path, 'sub', f => sent.push(PhoneFrame.parse(f)))
    .history({ turnId: 'turn', endedAt: 1, workspaceId: dir.path } as Turn, [], () => true)
  expect(sent[0]).toMatchObject({ steps: ['c', 'a', 'p', 'e'].map(id => ({ id, state: 'done' })) })
})

it('keeps legacy ACP diff paths separate until each edit succeeds', () => {
  const report = evidence()
  const update = (toolCallId: string, data: object) => report.observe({ method: 'session/update', params: {
    update: { sessionUpdate: 'tool_call_update', toolCallId, ...data },
  } })
  for (const dir of ['src', 'test', 'failed']) {
    update(dir, { sessionUpdate: 'tool_call', kind: 'edit', locations: [{ path: dir + '/index.ts' }] })
    update(dir, { content: [{ type: 'diff', path: 'index.ts', newText: 'changed' }] })
  }
  expect(report.result(true, '').artifacts).toEqual([])
  update('test', { status: 'completed' })
  update('failed', { status: 'failed' })
  update('src', { status: 'completed' })
  expect(report.result(true, '').artifacts.map(a => a.ref)).toEqual(['test/index.ts', 'src/index.ts'])
})

it('publishes live source files and old flat uploads using content revisions', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-live-input-'))
  const folder = 'eca04fa4-f82f-4813-80ee-823730eadaa2'
  mkdirSync(join(dir.path,'attachments',folder),{recursive:true})
  const refs = [folder+'/code.ts',folder+'/a.yaml',folder+'.log']
  for (const ref of refs) writeFileSync(join(dir.path,'attachments',ref),'abc')
  const sent:PhoneFrame[]=[]
  const view = activity(dir.path,'sub',v=>sent.push(v),true,true,29)
  await view.inputs('t',refs,()=>true)
  expect(sent[0]).toMatchObject({assets:['code.ts','a.yaml',folder+'.log'].map(name=>({name,input:true,purpose:'process',
    revision:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}))})
})

it('sends the current operation, a bounded failure tail and per-edit counts only to v28',()=>{
  const turn={turnId:'t'} as Turn
  const frames:PhoneFrame[]=[]
  const push=(value:PhoneFrame)=>frames.push(PhoneFrame.parse(value))
  const live=activity('','s',push,true,true,28)
  const command={id:'1',type:'commandExecution',command:'pnpm test'}
  live.live(turn,command,false)
  expect(frames.at(-1)).toMatchObject({steps:[{command:'pnpm test',state:'running'}]})
  live.live(turn,{...command,status:'failed',exitCode:2,durationMs:73,aggregatedOutput:'字'.repeat(4000)+'\n末行'},true)
  live.live(turn,{id:'2',type:'fileChange',changes:[{path:'a.ts',diff:'--- a\n+++ b\n-a\n+b\n+c'}]},true)
  live.live(turn,{id:'3',type:'dynamicToolCall',tool:'Read',arguments:{file_path:'b.ts'}},true)
  const frame=frames.at(-1)!
  if(frame.type!=='phone.activity')throw Error()
  expect(frame.steps).toMatchObject([{error:'退出码 2',durationMs:73,output:expect.stringMatching(/末行$/)},
    {detail:'a.ts',additions:2,deletions:1},{tool:'Read',detail:'b.ts'}])
  expect(Buffer.byteLength(JSON.stringify(frame.steps[0]))).toBeLessThanOrEqual(2048)
  activity('','s',push,true,true).live(turn,command,true)
  expect(frames.at(-1)).not.toHaveProperty('steps.0.command')
})

it('keeps the duration captured at completion when subscribing mid-turn',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-step-time-'))
  const db=await openStore(dir.path)
  const clock=vi.spyOn(Date,'now').mockReturnValue(1000)
  try{
    const output=new ProviderOutput(dir.path,db,()=>undefined,async()=>{},()=>{},async()=>{})
    const effect={sessionId:'s',turnId:'t',attemptId:'a'} as Parameters<typeof output.command>[0]
    const item={id:'step',type:'commandExecution',command:'pwd'}
    await output.command(effect,{method:'item/started',params:{item}})
    clock.mockReturnValue(1450)
    await output.command(effect,{method:'item/completed',params:{item}})
    clock.mockReturnValue(50000)
    const frames:PhoneFrame[]=[]
    const view=activity(dir.path,'watch',f=>frames.push(f),true,true,28)
    output.follow('s','t',()=>{},(op,done)=>view.live({turnId:'t'} as Turn,op,done))()
    expect(frames.at(-1)).toMatchObject({steps:[{durationMs:450}]})
  }finally{clock.mockRestore();await db.close()}
})
it('ignores malformed operation fields and normalizes elapsed milliseconds',()=>{
  const bad={arguments:{old_string:1,new_string:['x'],query:{},path:false},durationMs:-1.5}
  expect(operationDetails(bad as never)).toEqual({durationMs:0})
})

it('prioritizes generated, linked and mentioned results over process files in the 24 slots', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-results-'))
  const files = Array.from({ length: 25 }, (_, i) => i + '.txt')
  for (const path of [...files, '报告.pdf', '图.png']) writeFileSync(join(dir.path, path), 'output')
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  await store.open('t')
  for (const item of [
    { type: 'imageView', id: 'view', path: '图.png' },
    { type: 'imageGeneration', id: 'gen', result: Buffer.from('image').toString('base64') },
  ]) await store.append('t', Buffer.from(JSON.stringify({ method: 'item/completed', params: { item } }) + '\n'))
  await store.close('t')
  const t = { turnId: 't', workspaceId: dir.path, endedAt: 10,
    outcome: { summary: '见 [结果](24.txt)、报告.pdf 和 23.txt' } } as Turn
  const sent: PhoneFrame[] = []
  for (const version of [28, 29]) {
    const view = activity(dir.path, 'sub', frame => sent.push(PhoneFrame.parse(frame)), true, false, version)
    await view.history(t, ['图.png', ...files], () => true)
    const frame = sent.at(-1)!
    if (frame.type !== 'phone.activity') throw Error()
    expect(frame.assets).toHaveLength(24)
    if (version === 28) expect(frame.assets.every(a => a.purpose === undefined)).toBe(true)
    else {
      expect(frame.assets.filter(a => a.purpose === 'result').map(a => a.name))
        .toEqual(['生成图片.png', '24.txt', '报告.pdf', '23.txt'])
      expect(frame.assets.find(a => a.name === '图.png')?.purpose).toBe('process')
      expect(new Set(frame.assets.map(a => a.name)).size).toBe(24)
    }
  }
})

it('keeps uploaded inputs at capacity and projects only retained message boundaries for v29', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-inputs-'))
  const folder = 'eca04fa4-f82f-4813-80ee-823730eadaa2'
  mkdirSync(join(dir.path, 'attachments', folder), { recursive: true })
  const refs = Array.from({length:24}, (_, i) => folder + '/' + i + '.txt')
  for (const ref of refs) writeFileSync(join(dir.path, 'attachments', ref), 'input')
  writeFileSync(join(dir.path, 'result.txt'), 'result')
  const store = new OutputStore(join(dir.path, 'outputs'), 0)
  await store.open('t')
  for (const text of ['内容', ' result.txt']) {
    const item = { type: 'agentMessage', id: text, text }
    await store.append('t', Buffer.from(JSON.stringify({ method: 'item/completed', params: { item } }) + '\n'))
  }
  await store.close('t')
  const t = { turnId: 't', workspaceId: dir.path, endedAt: 10, outcome: { summary: '内容 result.txt' } } as Turn
  const sent: PhoneFrame[] = []
  await activity(dir.path, 'sub', f => sent.push(PhoneFrame.parse(f)), true, false, 29).history(t, [], () => true, refs)
  const frame = sent.at(-1)!
  if (frame.type !== 'phone.activity') throw Error()
  expect(frame.messageBreaks).toEqual([2])
  expect(frame.assets.map(a => a.name)).toEqual(refs.map(r => r.split('/')[1]))
})

it('keeps earlier v30 steps addressable and counts updates only once',()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-step-'))
  const send=vi.fn()
  const view=activity(dir.path,'sub',send,true,true,30)
  const t={turnId:'turn',workspaceId:dir.path} as Turn
  for (let n=0;n<82;n++) view.live(t,{id:String(n),type:'commandExecution',command:'pwd'},false)
  view.live(t,{id:'0',type:'commandExecution',command:'pwd'},true)
  const value=PhoneFrame.parse(send.mock.lastCall![0])
  expect(value).toMatchObject({stepCount:82,omittedSteps:2})
  expect(JSON.parse(view.earlier(t.turnId))).toMatchObject([{id:'0',state:'done'},{id:'1'}])
})
