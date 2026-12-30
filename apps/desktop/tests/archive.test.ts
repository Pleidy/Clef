import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { dataVariable } from '@clef/product'
import { expect, it, vi } from 'vitest'
import { nativeImage } from 'electron'
import { replyImageLinks, type TurnActivity } from '../src/ports'
import { dialogueCache, desktopContent } from '@clef/provider-admin'
import { recordedTurns, toolImages } from '@clef/provider-admin/turns'
import { previewExternalImage, registerToolImage } from '../src/main/attachment-preview'
import { checkoutRoot } from '../src/main/task-ipc'
import { fileResolver, turnFile } from '../src/renderer/turn-files'
import { activity, activityImage, archiveMetrics } from '../src/main/task-activity'

vi.mock('electron', () => ({ nativeImage: { createFromBuffer: vi.fn(() => ({
  isEmpty: () => false,
  getSize: () => ({ width: 900, height: 600 }),
  resize: ({ width }: { width: number }) => ({ toDataURL: () => 'thumbnail-' + width }),
})) } }))

it('opens a Claude history image by tool slot without putting its bytes or location into the page', async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(), 'clef-pictures-'))
  const file=join(home.path,'sample.jsonl')
  const data=Buffer.from('89504e470d0a1a0a','hex').toString('base64')
  const session={nativeId:'record',driver:'claude',title:'',cwd:home.path,writer:null,updatedAt:1,origin:'tui'} as const
  const rows=[
    {type:'user',message:{role:'user',content:'Look'}},
    {type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:'img',name:'Read',input:{file_path:'shot.png'}}]}},
    {type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'img',content:[
      {type:'image',source:{type:'base64',media_type:'image/png',data}}
    ]}]}}
  ]
  writeFileSync(file,rows.map(row=>JSON.stringify(row)+'\n').join(''))
  const {detail}=await dialogueCache()(file,session)
  const messages=detail.messages.map(desktopContent)
  const image=messages.find(m=>m.role==='assistant')!.meta!.images![0]
  registerToolImage(session.nativeId,image)
  expect(JSON.stringify(messages)).not.toContain(data)
  expect(JSON.stringify(messages)).not.toContain(file)
  const item=recordedTurns(messages,[],false,'claude')[0].process.find(i=>i.kind==='tool')!
  expect(toolImages.get(item.tool)).toEqual([image])
  expect(await previewExternalImage(home.path,session.nativeId,image.file,false)).toBe('thumbnail-260')
  expect(await previewExternalImage(home.path,session.nativeId,image.file,true)).toBe('data:image/png;base64,'+data)
})

it('keeps Claude timestamps, file reads, inline images and completed background jobs tied to tool IDs', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-steps-'))
  vi.stubEnv(dataVariable, home.path)
  try {
    const start = '2026-01-01T00:00:00.000Z', end = '2026-01-01T00:00:02.200Z'
    const data = Buffer.from('large image').toString('base64')
    const item = (item: object) => ({ method: 'item/completed', params: { item } })
    const read = { type: 'read', path: 'notes.md' }, search = { type: 'search', query: 'version' }
    const frames = [
      { type: 'assistant', timestamp: start, message: { id: 'm', content: [
        { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/outside/shot.png' } },
        { type: 'tool_use', id: 'bg', name: 'Bash', input: { command: 'build', run_in_background: true } },
        { type: 'tool_use', id: 'live', name: 'Bash', input: { command: 'serve', run_in_background: true } },
        { type: 'tool_use', id: 'hidden', name: 'ToolSearch' },
      ] } },
      { type: 'user', timestamp: end, message: { content: [
        { type: 'tool_result', tool_use_id: 'read', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] },
        { type: 'tool_result', tool_use_id: 'bg' }, { type: 'tool_result', tool_use_id: 'live' },
      ] } },
      { type: 'system', subtype: 'task_notification', tool_use_id: 'bg', status: 'completed', timestamp: end },
      item({ type: 'commandExecution', id: 'one', commandActions: [read, { ...read, path: 'doc.md' }] }),
      item({ type: 'commandExecution', id: 'two', commandActions: [search, { type: 'listFiles' }] }),
      item({ type: 'commandExecution', id: 'mixed', commandActions: [read, search] }),
      item({ type: 'plan', id: 'plan-text', text: 'Plan' }),
      item({ type: 'mcpToolCall', id: 'screen', result: { content: [{ type: 'image', data, mimeType: 'image/png' }] } }),
      item({ type: 'imageGeneration', id: 'created', result: data }),
      { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'acp', kind: 'read', locations: [{ path: 'lib.ts' }] } } },
      { method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'acp', status: 'completed' } } },
      { type: 'tool_execution_start', toolCallId: 'pi', toolName: 'read', args: { path: 'main.ts' } },
      { type: 'tool_execution_end', toolCallId: 'pi' },
    ].map(frame => JSON.stringify(frame) + '\n').join('')
    mkdirSync(join(home.path, 'outputs'))
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames))
    header.writeUInt32BE(content.length, 4)
    writeFileSync(join(home.path, 'outputs', createHash('sha256').update('steps').digest('hex') + '.blocks'), Buffer.concat([header, content]))
    const before = archiveMetrics.completed
    const value = await new Promise<TurnActivity>(resolve => activity(home.path, 'steps', false, resolve))
    expect(value.steps).toMatchObject([
      { category: 'read', paths: ['/outside/shot.png'], startedAt: Date.parse(start), endedAt: Date.parse(end) },
      { category: 'background', status: 'success', endedAt: Date.parse(end) }, { category: 'background', status: 'running' },
      { category: 'internal' }, { category: 'read', paths: ['notes.md','doc.md'] }, { category: 'search' },
      { id: 'mixed' }, { category: 'planText' }, { id: 'screen' }, { category: 'image' },
      { category: 'read', paths: ['lib.ts'] }, { category: 'read', paths: ['main.ts'] },
    ])
    expect(value.steps[6].category).toBeUndefined()
    expect(value.images.map(i => i.stepId)).toEqual(['read', 'screen', undefined])
    expect(value.images.every(i=>!('src' in i))).toBe(true)
    expect(await activityImage(home.path,'steps','created',false)).toBe('thumbnail-420')
    expect(JSON.stringify(value)).not.toContain(data)
    expect(await activityImage(home.path, 'steps', value.images[0].artifactId,true)).toBe('data:image/png;base64,' + data)
    await vi.waitFor(() => expect(archiveMetrics.completed).toBe(before + 1))
  } finally { vi.unstubAllEnvs() }
})

it('indexes 200 viewed images without decoding and seeks straight to the requested multi-block image', async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(), 'clef-many-images-'))
  vi.stubEnv(dataVariable,home.path)
  try {
    vi.mocked(nativeImage.createFromBuffer).mockClear()
    const frames = [{event:'step_update',step_update:{step_type:'tool',step_index:1,state:'DONE',tool_name:'update_steps'}} as object]
    const data = (n:number)=>Buffer.from('x'.repeat(n===199 ? 140000 : 9000)+n).toString('base64')
    for (let n=0;n<200;n++) {
      const id='read-'+n
      frames.push({type:'assistant',message:{content:[{type:'tool_use',id,name:'Read',input:{file_path:'截图'+n+'.png'}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content:[{type:'image',source:{type:'base64',data:data(n)}}]}]}})
    }
    const bytes=Buffer.from(frames.map(f=>JSON.stringify(f)+'\n').join(''))
    const blocks:Buffer[]=[]
    for (let i=0;i<bytes.length;i+=65536) {
      const raw=bytes.subarray(i,i+65536)
      const compressed=gzipSync(raw)
      const header=Buffer.alloc(8)
      header.writeUInt32BE(raw.length)
      header.writeUInt32BE(compressed.length,4)
      blocks.push(header,compressed)
    }
    mkdirSync(join(home.path,'outputs'))
    writeFileSync(join(home.path,'outputs',createHash('sha256').update('many').digest('hex')+'.blocks'),Buffer.concat(blocks))
    const read=()=>new Promise<TurnActivity>(resolve=>activity(home.path,'many',false,resolve))
    const value=await read()
    expect(value.steps[0].category).toBe('internal')
    expect(value.images).toHaveLength(200)
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled()
    const id=value.images[199].artifactId
    expect(await activityImage(home.path,'many',id,false)).toBe('thumbnail-260')
    const indexed={...archiveMetrics}
    expect(await read()).toBe(value)
    expect(await activityImage(home.path,'many',id,false)).toBe('thumbnail-260')
    expect(await activityImage(home.path,'many',id,true)).toBe('data:image/png;base64,'+data(199))
    expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(1)
    expect(archiveMetrics).toEqual(indexed)
  } finally {vi.unstubAllEnvs()}
})

it('indexes one completed archive once for simultaneous readers and reads zero bytes on reopen', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-index-'))
  vi.stubEnv(dataVariable, home.path)
  try {
    mkdirSync(join(home.path, 'outputs'))
    const message = { type: 'agentMessage', id: 'msg', delivery: 'async' }
    const start = JSON.stringify({ method: 'item/started', params: { item: { ...message, startedAtMs: 42 } } })
    const end = JSON.stringify({ method: 'item/completed', params: { item: {
      ...message, text: 'A：成立。' + '核对记录'.repeat(100), questions: [{ options: ['yes', 'no'], private: 'secret' }] } } })
    const commands = Array.from({ length: 152 }, (_, i) => JSON.stringify({ method: 'item/completed', params: {
      item: { type: 'commandExecution', id: String(i), status: 'completed', command: 'test ' + i, aggregatedOutput: 'a'.repeat(1024) }
    } })).join('\n') + '\n'
    const frames = start + '\n' + commands + end + '\n'
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames), 0)
    header.writeUInt32BE(content.length, 4)
    const file = join(home.path, 'outputs', createHash('sha256').update('test-turn').digest('hex') + '.blocks')
    writeFileSync(file, Buffer.concat([header, content]))
    const count = () => new Promise<number>(resolve => activity(home.path, 'test-turn', false, v => resolve(v.steps.length)))
    const before = { ...archiveMetrics }
    expect(await Promise.all([count(), count()])).toEqual([152, 152])
    await vi.waitFor(() => expect(archiveMetrics.completed).toBe(before.completed + 1))
    expect(archiveMetrics.compressedBytes - before.compressedBytes).toBe(content.length + 8)
    expect(archiveMetrics.decodedBytes - before.decodedBytes).toBe(Buffer.byteLength(frames))
    const indexed = { ...archiveMetrics }
    expect(await count()).toBe(152)
    const messages = await new Promise(resolve => activity(home.path, 'test-turn', false, v => resolve(v.messages)))
    expect(messages).toEqual([{ id: 'msg', at: 42, index: 0, questions: [{ options: ['yes', 'no'] }] }])
    expect(archiveMetrics).toEqual(indexed)
    const image = join(home.path, 'shell.png')
    writeFileSync(image, 'shell')
    const refreshed = await new Promise<TurnActivity>(resolve => activity(home.path, 'test-turn', false, resolve, [image]))
    expect(refreshed.progress).toHaveLength(301)
    expect(refreshed.images.map(i => i.localPath)).toEqual(['shell.png'])
  } finally { vi.unstubAllEnvs() }
})

it('watches a live Pi turn before the first block exists', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-live-'))
  vi.stubEnv(dataVariable, home.path)
  const publish = vi.fn()
  const close = activity(home.path, 'pi', true, publish)
  try {
    mkdirSync(join(home.path, 'outputs'))
    const frames = [
      { type: 'tool_execution_start', toolCallId: 'one', toolName: 'write', args: { path: 'result.md' } },
      { type: 'tool_execution_end', toolCallId: 'one', isError: false },
    ].map(row => JSON.stringify(row) + '\n').join('')
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames))
    header.writeUInt32BE(content.length, 4)
    writeFileSync(join(home.path, 'outputs', createHash('sha256').update('pi').digest('hex') + '.blocks'), Buffer.concat([header, content]))
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      steps: [expect.objectContaining({ status: 'success', changes: [{ path: 'result.md' }] })],
    })))
  } finally { close(); vi.unstubAllEnvs() }
})

it('collects changed workspace images once across Codex, Claude and checkpoint paths', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-images-'))
  vi.stubEnv(dataVariable, home.path)
  try {
    const root = join(home.path, 'app')
    mkdirSync(root)
    mkdirSync(join(home.path, 'outputs'))
    for (const file of ['view.png', 'claude.webp']) writeFileSync(join(root, file), file)
    writeFileSync(join(root, 'edit.jpg'), Buffer.from('ffd8ff', 'hex'))
    writeFileSync(join(home.path, 'outside.gif'), 'private')
    symlinkSync(join(home.path, 'outside.gif'), join(root, 'link.gif'))
    const frames = [
      { method: 'item/completed', params: { item: { type: 'imageView', id: 'a', path: join(root, 'view.png') } } },
      { method: 'item/completed', params: { item: { type: 'fileChange', id: 'b',
        changes: ['view.png', 'edit.jpg', 'link.gif'].map(path => ({ path })) } } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'Write', input: { file_path: 'claude.webp' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c' }] } },
    ].map(frame => JSON.stringify(frame) + '\n').join('')
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames))
    header.writeUInt32BE(content.length, 4)
    writeFileSync(join(home.path, 'outputs', createHash('sha256').update('images').digest('hex') + '.blocks'), Buffer.concat([header, content]))
    const value = await new Promise<TurnActivity>(resolve => activity(root, 'images', false, resolve, [join(root, 'view.png')]))
    expect(value.images.filter(i => !i.stepId).map(image => image.localPath).sort()).toEqual(['claude.webp', 'edit.jpg', 'view.png'])
    const result=value.images.find(i=>!i.stepId && i.localPath==='edit.jpg')!
    expect(await activityImage(root,'images',result.artifactId,false)).toBe('thumbnail-840')
    expect(value.images.filter(i => i.stepId)).toMatchObject([{ stepId: 'a', localPath: 'view.png' }])
  } finally { vi.unstubAllEnvs() }
})

it('resolves checkout paths and live paths against a nested worktree workspace', () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-checkout-'))
  const workspace = join(home.path, 'app')
  mkdirSync(workspace)
  expect(checkoutRoot(workspace)).toBe(workspace)
  writeFileSync(join(home.path, '.git'), 'gitdir: elsewhere')
  const root = checkoutRoot(workspace)
  expect(root).toBe(home.path)
  const path = '图 #%.png'
  expect(turnFile(workspace, 'app/' + path, root)).toEqual({
    absolute: join(workspace, path), relative: path, href: 'file://' + workspace + '/%E5%9B%BE%20%23%25.png',
  })
  expect(turnFile(workspace, path)).toEqual(turnFile(workspace, 'app/' + path, root))
  expect(turnFile(workspace, 'app2/index.html', root).relative).toBeUndefined()
  const lookup = fileResolver(workspace, root, [{ path: 'app/out/index.html' }, { path: 'app/a.png' },
    { path: 'app/other/a.png' }], [{ localPath: 'out/index.html' }])
  for (const token of ['index.html', './out/index.html', 'app/out/index.html']) {
    expect(lookup(token)).toBe('file://' + workspace + '/out/index.html')
  }
  expect(lookup('a.png')).toBeUndefined()
})

it('reopens agy archives with a single tool per index and no invented subagent completions', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-archive-'))
  vi.stubEnv(dataVariable, home.path)
  try {
    mkdirSync(join(home.path, 'outputs'))
    const frames = [
      { step_type: 'tool', state: 'ACTIVE', step_index: 1, tool_info: { tool_name: 'run_command', parameters: { CommandLine: 'pnpm test' } } },
      { step_type: 'tool', state: 'DONE', step_index: 1, tool_info: { output: 'OK' }, duration_seconds: 1.5 },
      { step_type: 'tool', state: 'DONE', step_index: 2, tool_name: 'read_file', parameters: { Path: 'app.ts', StartLine: 1, EndLine: 9 } },
      { step_type: 'tool', state: 'DONE', step_index: 3, tool_name: 'write_file', parameters: { Path: 'app.ts' } },
      { step_type: 'tool', state: 'DONE', step_index: 4, tool_name: 'search_web', parameters: { query: 'array' } },
      { step_type: 'subagent', state: 'DONE', subagent_info: { subagents: ['A','B'].map(role => ({
        role, conversation_id: role, initial_prompt: '查找调用点', log_uri: 'file:///sample/log' })) } },
      { step_type: 'system_message' },
    ].map(step_update => JSON.stringify({ event: 'step_update', step_update }) + '\n').join('')
    const bash = JSON.stringify({ message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash',
      input: { command: 'git commit', description: '记录变更' } }] } }) + '\n'
    const content = gzipSync(frames + bash)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames + bash))
    header.writeUInt32BE(content.length, 4)
    writeFileSync(join(home.path, 'outputs', createHash('sha256').update('agy').digest('hex') + '.blocks'), Buffer.concat([header, content]))
    const value = await new Promise<TurnActivity>(resolve => activity(home.path, 'agy', false, resolve))
    expect(value.steps).toMatchObject([
      { title: 'pnpm test', output: 'OK', durationMs: 1500, status: 'success' },
      { title: 'read_file · app.ts:1-9', category: 'read', paths: ['app.ts'] }, { changes: [{ path: 'app.ts' }] }, { title: 'search_web · array', category: 'search' },
      ...['A','B'].map(title => ({ title, prompt: '查找调用点', launched: true, status: 'running' })),
      { title: '记录变更', command: 'git commit' },
    ])
    expect(JSON.stringify(value)).not.toContain('file:///sample')
  } finally { vi.unstubAllEnvs() }
})

it.each(['git commit -m change', 'git push'])('keeps the full multiline title and command for a late %s', async action => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-command-'))
  vi.stubEnv(dataVariable, home.path)
  try {
    mkdirSync(join(home.path, 'outputs'))
    const body = 'echo checking\n'.repeat(18) + action
    const command = "/bin/bash -lc '" + body + "'"
    const frames = [
      { method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c', command } } },
      { message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command, description: '记录变更' } }] } },
    ].map(frame => JSON.stringify(frame) + '\n').join('')
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames))
    header.writeUInt32BE(content.length, 4)
    writeFileSync(join(home.path, 'outputs', createHash('sha256').update(action).digest('hex') + '.blocks'), Buffer.concat([header, content]))
    const value = await new Promise<TurnActivity>(resolve => activity(home.path, action, false, resolve))
    expect(value.steps).toMatchObject([{ title: body, command: body }, { title: '记录变更', command: body }])
  } finally { vi.unstubAllEnvs() }
})

it('previews a Claude user image through the registered desktop range', async()=>{
  using home=mkdtempDisposableSync(join(tmpdir(), 'clef-image-'))
  const file=join(home.path,'sample.jsonl')
  const data=Buffer.from('89504e470d0a1a0a','hex').toString('base64')
  const session={nativeId:'record',driver:'claude',title:'',cwd:home.path,writer:null,updatedAt:1,origin:'desktop'} as const
  writeFileSync(file,JSON.stringify({type:'user',message:{role:'user',content:[
    {type:'image',source:{type:'base64',media_type:'image/png',data}}
  ]}}))
  const {detail}=await dialogueCache()(file,session)
  const {management}=await import('../src/main/management')
  const link={query:async()=>({...detail,messages:detail.messages.map(desktopContent)})}
  const api=management(null!,null!,link as unknown as Parameters<typeof management>[2],null!)
  const page=await api.dispatch({method:'providerAdmin',command:{kind:'detail',driver:'claude',nativeId:session.nativeId,dialogue:true}}) as typeof detail
  const image=page.messages[0].meta!.images![0]
  expect(image.file).not.toContain(file)
  expect(await previewExternalImage(home.path,session.nativeId,image.file,true)).toBe('data:image/png;base64,'+data)
})

it.each([
  ['Claude',{type:'assistant',message:{content:[{type:'tool_use',name:'TodoWrite',input:{todos:[{content:'scan',status:'in_progress'}]}}]}}],
  ['Codex',{method:'turn/plan/updated',params:{plan:[{step:'scan',status:'inProgress'}]}}]
] as const)('keeps structured %s checklist steps separate from operations',async(id,frame)=>{
  using home=mkdtempDisposableSync(join(tmpdir(), 'clef-checklist-'))
  vi.stubEnv(dataVariable,home.path)
  try {
    mkdirSync(join(home.path,'outputs'))
    const raw=JSON.stringify(frame)+'\n'
    const content=gzipSync(raw)
    const header=Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(raw))
    header.writeUInt32BE(content.length,4)
    writeFileSync(join(home.path,'outputs',createHash('sha256').update(id).digest('hex')+'.blocks'),Buffer.concat([header,content]))
    const value=await new Promise<TurnActivity>(send=>activity(home.path,id,false,send))
    expect(value.steps).toEqual([])
    expect(value.plan?.steps).toEqual([{title:'scan',status:'in_progress'}])
  } finally { vi.unstubAllEnvs() }
})

it('loads answer images outside the diff by turn ID and rejects paths outside the workspace', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-reply-images-'))
  vi.stubEnv(dataVariable, home.path)
  try {
    const root = join(home.path, 'work')
    const folder = join(root, 'docs', 'design')
    mkdirSync(folder, { recursive:true })
    writeFileSync(join(root, '.gitignore'), 'docs/design/*\n')
    const png = Buffer.from('89504e470d0a1a0a','hex')
    const first = join(folder, 'one.png')
    for (const name of ['one.png','图 二.png','three.png','.hidden.png']) writeFileSync(join(folder, name), png)
    writeFileSync(join(home.path,'outside.png'),png)
    symlinkSync(join(home.path,'outside.png'), join(folder,'link.png'))
    const text = [
      '![one](' + first + ')', '![two](<docs/design/图 二.png>)', '![three](file://' + folder + '/three.png)',
      '![dup](docs/design/one.png)', '![link](docs/design/link.png)', '![remote](https://example.org/a.png)',
      '![hidden](docs/design/.hidden.png)', '![escape](../outside.png)', '![bad](%xx.png)', '[other](./missing.pdf)',
      '~~~md', '![code](docs/design/sample.png)', '~~~',
    ].join('\n')
    const linked = [...replyImageLinks(text).values()]
    expect(linked).toHaveLength(7)
    expect(replyImageLinks('![encoded](docs/design/%E5%9B%BE%20%E4%BA%8C.png)').values().next().value).toBe('docs/design/图 二.png')
    const value = await new Promise<TurnActivity>(done => activity(root,'design',false,done,linked))
    expect(value.images.map(image => image.localPath)).toEqual(['docs/design/one.png','docs/design/图 二.png','docs/design/three.png'])
    const id = value.images[0].artifactId
    expect(await activityImage(root,'design',id,true)).toBe('data:image/png;base64,' + png.toString('base64'))
    await expect(activityImage(root,'separate',id,true)).rejects.toThrow('image-not-in-turn')
    writeFileSync(first,'different file')
    await expect(activityImage(root,'design',id,true)).rejects.toThrow('image-changed')
  } finally { vi.unstubAllEnvs() }
})

it('rejects backslashes and C0 controls in project links but keeps spaces, Chinese and DEL',()=>{
  const lookup=fileResolver('/project','/project',[])
  for (const ref of ['docs/a\\b.md','docs/a%00b.md','docs/a%1fb.md'])
    expect(lookup(ref,true)).toBeUndefined()
  expect(lookup('docs/中文 文件.md',true)).toBe('file:///project/docs/'+encodeURIComponent('中文 文件.md'))
  expect(lookup('docs/a%7Fb.md',true)).toBe('file:///project/docs/a%7Fb.md')
})

it('resolves explicit chat links within the project even without an edit record',()=>{
  const lookup=fileResolver('/project','/project',[])
  expect(lookup('docs/方案.md',true)).toBe('file:///project/docs/'+encodeURIComponent('方案.md'))
  expect(lookup('design/17-Mac%20首次设置.png',true)).toBe('file:///project/design/17-Mac%20'+encodeURIComponent('首次设置')+'.png')
  expect(lookup('./file.ts#L21',true)).toBe('file:///project/file.ts#L21')
  expect(lookup('docs/方案.md')).toBeUndefined()
  for (const ref of ['//host/file','%2e%2e/a.md','/project-other/a.md','%00','javascript:bad','file://host/a','data:text/plain,test','#section'])
    expect(lookup(ref,true)).toBeUndefined()
})
