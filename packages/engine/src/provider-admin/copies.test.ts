import { appendFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeHistory } from '@clef/provider-admin'
import { gunzipSync, zstdCompressSync } from 'node:zlib'
import { initialState, transition } from '@clef/orchestrator'
import { openStore } from '@clef/store'
import { taskLabel } from '@clef/wire'
import { expect, it, vi } from 'vitest'
import { clean, deletion, targets } from '../delete.ts'
import { preferences } from '../preferences.ts'
import { copyPath, masterCopies } from './copies.ts'
import { providerAdmin } from './index.ts'

it('records only display history at finish and at most once per minute while viewing, keeps disabled copies until master deletion', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-copy-'))
  vi.stubEnv('HOME', home.path)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home.path, '.claude'))
  const directory = join(home.path, 'data')
  const store = await openStore(directory)
  const before = initialState()
  const next = transition(before, { type: 'dispatch', operationId: 'start', taskId: 'task', runId: 'run',
    attemptId: 'a', sessionId: 'child', turnId: 'turn', input: 'test', workspaceId: home.path, execution: { routeId: 'claude' },
    name: taskLabel({ title: 'Child', master_session_id: 'master', master_source: 'Claude Code' })! }, 1)
  const state = next.state
  const admin = providerAdmin(directory, () => state, work => work(), vi.fn())
  try {
    const project = join(home.path, '.claude/projects/p')
    mkdirSync(project, { recursive: true })
    const file = join(project, 'master.jsonl')
    const write = (text: string) => {
      rmSync(file, { force: true })
      writeFileSync(file, JSON.stringify({ type: 'assistant', sessionId: 'master', cwd: home.path, timestamp: new Date(42000).toISOString(),
      raw: 'private-record', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text }] } }))
    }
    const read = async () => (await admin.request({ type: 'provider.admin', requestId: 'r',
      command: { kind: 'detail', driver: 'claude', nativeId: 'master' } })).result
    const path = copyPath(directory, 'master')
    const saved = () => gunzipSync(readFileSync(path)).toString()
    write('start')
    for(const [role,part] of [
      ['assistant',{type:'tool_use',id:'call',name:'Bash',input:{command:'pwd'}}],
      ['user',{type:'tool_result',tool_use_id:'call',content:'phone-only-output'}],
    ])appendFileSync(file,'\n'+JSON.stringify({type:role,sessionId:'master',cwd:home.path,message:{role,content:[part]}}))
    admin.copies.changed(before, next)
    await admin.copies.drain()
    expect(existsSync(path)).toBe(false)
    const desktop=await read()
    if(desktop.kind!=='detail')throw Error(desktop.kind)
    expect(existsSync(path)).toBe(false)
    await admin.copies.drain()
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(JSON.parse(saved()).messages).toEqual(desktop.messages)
    expect(saved()).not.toContain('phone-only-output')
    expect(JSON.stringify(await admin.recentHistory(desktop.session,0,true))).toContain('phone-only-output')
    expect(saved()).not.toContain('private-record')
    expect(saved()).toContain('"text":"start"')
    expect(await store.usage()).toMatchObject({ masterCopies: statSync(path).size })
    write('finish')
    admin.copies.changed(state, { ...next, events: [{ type: 'turnChanged', operationId: 'finish', at: 10, turn: { ...state.turns.turn, endedAt: 10 } }] })
    await admin.copies.drain()
    expect(saved()).toContain('"text":"finish"')
    write('opened')
    await read()
    await admin.copies.drain()
    expect(saved()).toContain('"text":"finish"')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000)
    await read()
    await admin.copies.drain()
    expect(saved()).toContain('"text":"opened"')
    utimesSync(path, 1, 1)
    vi.mocked(Date.now).mockReturnValue(Date.now() + 61000)
    await read()
    await admin.copies.drain()
    expect(statSync(path).mtimeMs).toBe(1000)
    admin.saveSettings({ masterCopies: false })
    write('latest')
    expect(await read()).toMatchObject({ messages: [{ text: 'latest' }] })
    rmSync(file)
    expect(await read()).toMatchObject({ copyAt: 1000, session: { loadSession: false, updatedAt:42000 },
      messages: [{ text: 'opened', meta: { thinking: 'plan' } }] })
    const purge = deletion(state, targets(state, 'master', true), directory, 'master')!
    await store.commit({ operationId: 'remove', target: 'deleteSession', content: {}, events: [], purge }, 'control')
    await clean(directory, store, initialState(), preferences({}, directory), () => {})
    expect(existsSync(path)).toBe(false)
    write('off')
    await read()
    expect(existsSync(path)).toBe(false)
  } finally {
    await admin.close()
    await store.close()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})

it('serves another history request while sharing a large compressed read and saves a joined Codex master copy',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-master-'))
  const folder=join(dir.path,'sessions')
  mkdirSync(folder)
  mkdirSync(join(dir.path,'master-copies'))
  const {state}=transition(initialState(),{type:'dispatch',operationId:'start',taskId:'t',runId:'r',attemptId:'a',
    sessionId:'child',turnId:'turn',input:'go',workspaceId:dir.path,execution:{routeId:'codex'},
    name:taskLabel({title:'Child',master_session_id:'master',master_source:'Codex'})!},1)
  const history=nativeHistory(dir.path,'codex',()=>({writer:null}))
  const copies=masterCopies(dir.path,()=>state,()=>true,()=>history)
  const line=(type:string,payload:object)=>JSON.stringify({type,payload})+'\n'
  const meta=(id:string,fields={})=>line('session_meta',{id,cwd:dir.path,source:'cli',...fields})
  const prompt=line('response_item',{role:'user',content:'start'})
  const data=meta('base')+prompt+line('event_msg',{type:'other',data:'x'.repeat(4096)}).repeat(4096)
  const history_base={thread_id:'base',end_byte_offset:Buffer.byteLength(data),end_ordinal_exclusive:4098}
  writeFileSync(join(folder,'base.jsonl.zst'),zstdCompressSync(data))
  const file=join(folder,'master.jsonl.zst')
  writeFileSync(file,zstdCompressSync(meta('master',{history_base})+line('response_item',{role:'assistant',content:'end'})))
  writeFileSync(join(folder,'small.jsonl'),meta('small')+prompt)
  let done=false
  const open=()=>copies.detail('codex','master',0,Infinity)
  const large=Promise.all([open(),open()]).then(pages=>{done=true;return pages})
  await new Promise(resolve=>setTimeout(resolve,5))
  expect((await copies.detail('codex','small')).messages[0].text).toBe('start')
  expect(done).toBe(false)
  const [desktop,phone]=await large
  expect(desktop.messages).toBe(phone.messages)
  expect(desktop.messages.map(m=>m.text)).toEqual(['start','end'])
  await copies.drain()
  rmSync(file)
  expect(await open()).toMatchObject({messages:[{text:'start'},{text:'end'}],session:{loadSession:false},copyAt:expect.any(Number)})
})

it('opens only the Codex suffix and captures the complete master separately',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-suffix-'))
  const folder=join(dir.path,'sessions')
  mkdirSync(folder)
  mkdirSync(join(dir.path,'master-copies'))
  const {state}=transition(initialState(),{type:'dispatch',operationId:'start',taskId:'t',runId:'r',attemptId:'a',
    sessionId:'child',turnId:'turn',input:'go',workspaceId:dir.path,execution:{routeId:'codex'},
    name:taskLabel({title:'Child',master_session_id:'master',master_source:'Codex'})!},1)
  const history=nativeHistory(dir.path,'codex',()=>({writer:null}))
  const copies=masterCopies(dir.path,()=>state,()=>true,()=>history)
  const line=(type:string,payload:object)=>JSON.stringify({type,payload})+'\n'
  writeFileSync(join(folder,'master.jsonl'),line('session_meta',{id:'master',source:'cli',cwd:dir.path})+
    Array.from({length:16},(_,i)=>line('event_msg',{type:'task_started'})+line('response_item',{role:'user',content:String(i)})).join(''))
  const page=await copies.detail('codex','master',0,4,'tail')
  expect(page.messages).toHaveLength(4)
  const path=copyPath(dir.path,'master')
  expect(existsSync(path)).toBe(false)
  await copies.drain()
  expect(JSON.parse(gunzipSync(readFileSync(path)).toString()).messages).toHaveLength(16)
})
