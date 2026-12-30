import { randomUUID } from 'node:crypto'
import { appendFileSync, utimesSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ProviderAdminResult } from '@clef/contracts'
import { expect, it } from 'vitest'
import { recordedTurns } from '../src/turns.ts'
import { desktopContent, withContent } from '../src/history.ts'
import { claudeMasters, photoSource, nativeHistory, subagentHistory } from '../src/index.ts'

const owner = () => ({ writer: null })
const stamp = (n: number) => new Date(n * 1000).toISOString()
function write(file: string, ...lines: object[]) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
}
const message = (role: string, content: unknown) => ({ role, content })
const user = (text: string) => message('user', text)
const answer = (text: string) => message('assistant', text)
const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })
const response = (payload: object, at: number) => ({ type: 'response_item', payload, timestamp: stamp(at) })
const event = (type: string, at: number) => ({ type: 'event_msg', payload: { type }, timestamp: stamp(at) })

it('orders Claude discovery by the last main conversation record before limiting results', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-activity-'))
  const file = (id: string) => join(dir.path, 'projects/p', id + '.jsonl')
  const line = (text: string, at: number) => ({ type: 'user', cwd: dir.path, message: user(text), timestamp: stamp(at) })
  write(file('active'), line('newer', 30))
  write(file('old'), line('older', 10), { type:'assistant', cwd:dir.path, message:answer('done'), timestamp:stamp(20) },
    { type:'custom-title', customTitle:'renamed', timestamp:stamp(40) },
    { ...line('child', 41), isSidechain:true }, { ...line('summary', 42), isCompactSummary:true },
    { ...line('metadata', 43), isMeta:true }, { type:'last-prompt', lastPrompt:'x'.repeat(70000) },
    { type:'api-request-route' }, { type:'cost-state', timestamp:stamp(50) })
  utimesSync(file('active'), 1, 1)
  const history = nativeHistory(dir.path, 'claude', owner)
  expect(await history.recent(1)).toMatchObject([{nativeId:'active',updatedAt:30000}])
  expect((await history.list()).sessions).toMatchObject([
    {nativeId:'active',updatedAt:30000}, {nativeId:'old',title:'renamed',updatedAt:20000}])
  const before = await history.detail('old',0,0)
  appendFileSync(file('old'), JSON.stringify({type:'cost-state', timestamp:stamp(60)})+'\n')
  const after = await history.detail('old',0,0)
  expect(after.session.updatedAt).toBe(20000)
  expect(after.revision).not.toBe(before.revision)
  appendFileSync(file('old'), JSON.stringify(line('continue', 70)))
  expect(await history.recent(1)).toMatchObject([{nativeId:'old',updatedAt:70000}])
  expect(await history.locate('old')).toBe(70000)
})

it('ignores untimed Claude file touches and incomplete records until a message arrives', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-activity-'))
  const file = join(dir.path, 'projects/p/s.jsonl')
  write(file, {type:'user',cwd:dir.path,message:user('legacy')})
  const history = nativeHistory(dir.path,'claude',owner)
  expect(await history.locate('s')).toBe(0)
  const reply = JSON.stringify({type:'assistant',cwd:dir.path,message:answer('ok'),timestamp:stamp(30)})
  appendFileSync(file,reply.slice(0,-1))
  expect(await history.locate('s')).toBe(0)
  appendFileSync(file,'}')
  expect(await history.locate('s')).toBe(30000)
})

it('keeps Gemini conversation times across metadata updates in JSON and JSONL histories', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-activity-'))
  const path = join(dir.path, 'tmp/demo/chats/session-')
  const messages = [{type:'user',content:'hello',timestamp:stamp(1)},
    {type:'gemini',content:'ok',timestamp:stamp(2)}, {type:'info',timestamp:stamp(3)}]
  write(path+'one.json', {sessionId:'one',messages})
  write(path+'two.jsonl', {sessionId:'two'}, ...messages)
  const history = nativeHistory(dir.path,'gemini',owner)
  expect(await history.locate('one')).toBe(2000)
  expect(await history.locate('two')).toBe(2000)
})

it('reads local and current desktop IDs across clear boundaries without following forks or guessing collisions', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-segments-'))
  const root = join(dir.path, '.claude')
  const desktop = join(dir.path, 'Library/Application Support/Claude/claude-code-sessions')
  const history = nativeHistory(root, 'claude', owner)
  const local = 'local_' + randomUUID()
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  for (const [i, sessionId] of ids.entries()) write(join(root, 'projects', 'one', sessionId + '.jsonl'),
    { type: 'user', sessionId, cwd: dir.path, message: user(String(i)) })
  await expect(history.detail(local)).rejects.toThrow('unknown-native-session')
  const info = { sessionId: local, cliSessionId: ids[2], forkedFromSessionId: randomUUID() }
  const file = join(desktop, 'one', local + '.json')
  write(file, { sessionId: local })
  await expect(history.detail(local, 0, 0)).rejects.toThrow('empty-native-session')
  write(file, info)
  expect((await history.detail(local)).messages).toEqual([{ role: 'user', text: '2' }])
  write(file, { ...info, priorCliSessionIds: ids.slice(0, 2) })
  for (const id of [local, ...ids]) {
    const page = await history.detail(id, 1, 1)
    expect(await history.detail(id,0,1)).toMatchObject({priorIds:ids.slice(0,2),clearedAt:[1,2]})
    expect([page.priorIds,page.clearedAt]).toEqual([undefined,undefined])
    expect(page).toMatchObject({ session: { nativeId: id }, messages: [{ text: '1' }], next: 2 })
    expect((await history.detail(id)).messages.map(m => m.text)).toEqual(['0', '1', '2'])
  }
  expect(await claudeMasters(root,new Set([ids[0],ids[2],local]))).toEqual(new Map([[ids[2],ids[0]],[local,ids[0]]]))
  for (const id of [ids[0],ids[2]]) write(join(root,'projects/one',id,'subagents','agent-child-'+id+'.meta.json'),{finished:true})
  const tree = await subagentHistory()('claude',[root],ids[0])
  expect(tree.agents.map(a=>[a.parentId,a.nativeId])).toEqual([[ids[0],'child-'+ids[0]],[ids[0],'child-'+ids[2]]])
  write(join(desktop, 'two', local + '.json'), info)
  for (const id of [local, ids[2]]) await expect(history.detail(id)).rejects.toThrow('ambiguous-native-session')
})

it.each([true, false])('joins a rotated Claude transcript on refresh (rewind: %s)', async rewind => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-chain-'))
  const root = join(dir.path, '.claude')
  const local = 'local_' + randomUUID(), old = randomUUID(), current = randomUUID()
  const file = (id:string) => join(root, 'projects/p', id + '.jsonl')
  const info = join(dir.path, 'Library/Application Support/Claude/claude-code-sessions', local + '.json')
  const row = <T extends {role:string}>(uuid:string, message:T) => ({ type:message.role, uuid, message, cwd:dir.path })
  const shared = [row('q',user('change')), row('edit',message('assistant',[tool('write','Write',{file_path:'x',content:'a'})])),
    row('result',message('user',[{type:'tool_result',tool_use_id:'write'}]))]
  write(file(old),row('start',user('first')), ...shared, ...(rewind ? [row('drop',user('discarded'))] : []))
  write(info,{sessionId:local,cliSessionId:old})
  const history = nativeHistory(root,'claude',owner)
  const initial = await history.detail(old)
  write(file(current),...shared,row('done',{...answer('latest'),usage:{output_tokens:7},stop_reason:'end_turn'}))
  write(info,{sessionId:local,cliSessionId:current,priorCliSessionIds:[old],
    rewindEdges:rewind ? [{parent:old,child:current,forkPoint:'result'}] : []})
  const page = await history.detail(old,0,100,false,initial.revision)
  expect(page.revision).toBeTruthy()
  expect(page.revision).not.toBe(initial.revision)
  expect(page.messages.map(m=>m.text)).toEqual(['first','change','','latest'])
  expect(page.clearedAt).toBeUndefined()
  expect(page).toMatchObject({tokens:7,live:{active:false},files:[{path:'x',additions:1}]})
  expect(recordedTurns(page.messages,page.clearedAt,false,'claude')).toHaveLength(2)
  for (const id of [current,local]) {
    const same = await history.detail(id)
    expect(same.messages).toEqual(page.messages)
    expect(same.session.loadSession).not.toBe(false)
  }
  expect((await history.list()).sessions.map(s=>s.nativeId)).toEqual([current])
  appendFileSync(file(current),JSON.stringify(row('next',user('next'))) + '\n')
  const delta = await history.detail(old,0,100,false,page.revision)
  expect(delta).toMatchObject({replaceFrom:4,messages:[{text:'next'}],live:{active:true}})
})

it('prefers the current Claude ID over a prior match and rejects two prior matches', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-match-'))
  const root = join(dir.path,'.claude'), old = randomUUID()
  const history = nativeHistory(root,'claude',owner)
  write(join(root,'projects/p',old+'.jsonl'),{type:'user',cwd:dir.path,message:user('original')})
  for (const id of ['a','b']) write(join(dir.path,'Library/Application Support/Claude/claude-code-sessions/local_'+id+'.json'),
    {sessionId:'local_'+id,cliSessionId:randomUUID(),priorCliSessionIds:[old]})
  await expect(history.detail(old)).rejects.toThrow('ambiguous-native-session')
  write(join(dir.path,'Library/Application Support/Claude/claude-code-sessions/local_c.json'),{sessionId:'local_c',cliSessionId:old})
  expect((await history.detail(old)).messages[0].text).toBe('original')
})

it('keeps the Claude logical chain and pairs reverse results with tool, plan, thinking and turn times', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-dialogue-'))
  const path = join(dir.path, 'projects/p/s.jsonl')
  const row = <T extends { role: string }>(n: number, msg: T, parent = n - 1) => ({ type: msg.role, uuid: n, parentUuid: parent,
    sessionId: 's', cwd: dir.path, message: msg, timestamp: stamp(n) })
  write(path, row(1, user('before')), row(2, user('discarded')), row(20, answer('old'), 2), row(21, user('replacement'), 1),
    { type: 'system', subtype: 'compact_boundary', uuid: 3, parentUuid: null, logicalParentUuid: 1 },
    row(4, user('after')), row(5, message('assistant', [
      { type: 'thinking', thinking: 'plan' }, tool('a', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
      tool('b', 'Bash', { command: 'ls' }), tool('c', 'TodoWrite', { todos: [{ content: 'edit', status: 'completed' }] }),
    ])), row(6, message('user', [{ type: 'tool_result', tool_use_id: 'b', is_error: true }])),
    row(7, message('user', ['a', 'c'].map(tool_use_id => ({ type: 'tool_result', tool_use_id })))),
    row(8, { ...answer('done'), stop_reason: 'end_turn' }), { ...row(9, user('hidden')), isSidechain: true })
  const page = await nativeHistory(dir.path, 'claude', owner).detail('s')
  expect(page.messages.map(m => m.text)).toEqual(['before', 'replacement', 'after', '', 'done'])
  expect(page.messages[3].meta).toMatchObject({ thinking: 'plan', steps: [{ title: 'edit', status: 'done' }],
    tools: [{ summary: 'a.ts', status: 'done', durationMs: 2000 }, { summary: 'ls', status: 'failed', durationMs: 1000 }, { status: 'done' }],
    files: [{ path: 'a.ts', additions: 1, deletions: 1 }] })
  expect(page.messages[4].meta?.durationMs).toBe(4000)
  expect(page.live?.active).toBe(false)
})

it('reads Codex reasoning, patch and calls through compaction and removes rolled back turns', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-rollout-'))
  const file = join(dir.path, 'sessions/test.jsonl')
  write(file, { type: 'session_meta', payload: { id: 's', cwd: dir.path, source: 'cli' } },
    response(user('first'), 1), { type: 'compacted' }, response(user('discarded'), 2),
    { type: 'event_msg', payload: { type: 'thread_rolled_back', num_turns: 1 } },
    { ...response(user('hidden'), 3), isSidechain: true }, event('task_started', 4), response(user('next'), 4),
    response({ type: 'reasoning', summary: [{ text: 'think' }] }, 5),
    response({ type: 'function_call', call_id: 'a', name: 'exec_command', arguments: '{"cmd":"pwd"}' }, 6),
    response({ type: 'custom_tool_call', call_id: 'b', name: 'apply_patch',
      input: '*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch' }, 7),
    response({ type: 'custom_tool_call_output', call_id: 'b', output: 'ok' }, 8),
    response({ type: 'function_call_output', call_id: 'a', output: 'Process exited with code 1' }, 9),
    response(answer('done'), 10), event('task_complete', 11))
  const history = nativeHistory(dir.path, 'codex', owner)
  const page = await history.detail('s')
  expect(page.messages.map(m => m.text)).toEqual(['first', 'next', '', '', '', 'done'])
  expect(page.messages[2].meta?.thinking).toBe('think')
  expect(page.messages[3].meta?.tools).toMatchObject([{ summary: 'pwd', status: 'failed', durationMs: 3000 }])
  expect(page.messages[4].meta?.tools).toMatchObject([{ status: 'done', durationMs: 1000 }])
  expect(page.files).toMatchObject([{ path: 'a.ts', additions: 1, deletions: 1 }])
  expect(page.messages[5].meta?.durationMs).toBe(7000)
  const desktop=structuredClone(page.messages)
  expect(desktop[4]).not.toHaveProperty('outputs')
  const phone=await history.detail('s',0,12,'content')
  expect((await history.detail('s',0,Infinity)).messages).toEqual(desktop)
  expect((await history.detail('s')).messages).toEqual(desktop)
  expect(phone.messages[4].outputs?.[0]).toBe('ok')
  expect(phone.messages[3].outputs?.[0]).toContain('code 1')
  appendFileSync(file, JSON.stringify(event('task_started', 12)))
  expect((await history.detail('s')).live).toMatchObject({ active: true, startedAt: 12000 })
})

it('keeps Antigravity answers separate from earlier tool calls and hides live answers', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-agy-'))
  const id = randomUUID()
  const file = join(dir.path, id, '.system_generated/logs/transcript_full.jsonl')
  const user = { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'count' }
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  const call = { ...planner, tool_calls: [{ name: 'run_command' }] }
  const done = { type: 'GENERIC', source: 'MODEL', status: 'DONE', content: '12' }
  const reply = { ...planner, content: '12 seats' }
  write(file, ...[user, call, done, reply, user, { ...call, content: 'checking' }, done, call, done, reply]
    .map((row, i) => ({ ...row, created_at: stamp(i) })))
  const history = nativeHistory(dir.path, 'agy', owner)
  expect(await history.locate(id)).toBe(9000)
  const { messages } = await history.detail(id)
  expect(messages.map(m => m.commentary)).toEqual([undefined, false, undefined, true, false])
  expect(recordedTurns(messages.map(withContent))).toMatchObject([
    { answer: '12 seats', operations: 1, durationMs: 3000, process: [{ kind: 'tool', output: '12' }] },
    { answer: '12 seats', operations: 2, durationMs: 5000, process: [
      { kind: 'tool' }, { kind: 'commentary', text: 'checking' }, { kind: 'tool' }] },
  ])
  const live = recordedTurns(messages, [], true).at(-1)!
  expect(live.status).toBe('running')
  expect(live.answer).toBeUndefined()
})

it('keeps trailing Antigravity edits and interrupted tools at prompt boundaries and EOF', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-agy-'))
  const id = randomUUID()
  const file = join(dir.path, id, '.system_generated/logs/transcript_full.jsonl')
  const user = { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'go' }
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  const edit = { ...planner, tool_calls: [{ name: 'write_file', args: { Path: '/work/a', Content: 'line' } }] }
  const done = { type: 'GENERIC', source: 'MODEL', status: 'DONE' }
  const call = { ...planner, tool_calls: [{ name: 'run_command' }] }
  write(file, ...[user, { ...planner, content: 'answer' }, edit, done, user, call, user, edit, done]
    .map((row, i) => ({ ...row, created_at: stamp(i) })))
  const history = nativeHistory(dir.path, 'agy', owner)
  const page = await history.detail(id)
  expect(page.messages.map(m => m.text)).toEqual(['go', 'answer', 'go', 'go', ''])
  expect((await history.detail(id, 2, 1)).next).toBe(3)
  const files = [{ path: '/work/a', additions: 1, deletions: 0 }]
  const turns = recordedTurns(page.messages, [], page.live?.active)
  expect(turns).toMatchObject([
    { number: 0, answer: 'answer', operations: 1, durationMs: 3000, files },
    { number: 2, operations: 1, durationMs: 1000, process: [{ tool: { status: 'stopped' } }] },
    { number: 3, operations: 1, durationMs: 2000, files },
  ])
  expect(turns[1].answer).toBeUndefined()
  expect(turns[2].answer).toBeUndefined()
  expect(page.files).toMatchObject([{ additions: 2 }])
})

it('joins both agy roots, rejects duplicate masters and coalesces WAL descendants, idle, killed and reawakened activity', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-agy-'))
  const roots = ['antigravity', 'antigravity-cli'].map(n => join(dir.path, n, 'brain'))
  const root = randomUUID(), other = randomUUID()
  const file = (i: number, id: string) => join(roots[i], id, '.system_generated/logs/transcript_full.jsonl')
  const start = { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'go', created_at: stamp(1) }
  const end = { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'done', created_at: stamp(2) }
  write(file(0, other), start)
  write(file(1, root), start)
  const history = nativeHistory(roots[0], 'agy', owner, [roots[1]])
  expect((await history.list()).sessions).toHaveLength(2)
  expect((await history.detail(root)).messages[0].text).toBe('go')
  using db = new DatabaseSync(join(dirname(roots[1]), 'conversation_summaries.db'))
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE conversation_summaries(conversation_id,parent_conversation_id,agent_name,status,not_fully_idle,killed,step_count)')
  const add = db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?)')
  add.run('a', root, 'one', 'CASCADE_RUN_STATUS_RUNNING', 1, 0, 3)
  add.run('b', 'a', 'two', '', 0, 1, 2)
  add.run('c', root, 'three', 'CASCADE_RUN_STATUS_IDLE', 0, 0, 1)
  add.run('d', 'b', 'four', '', 0, 0, 1)
  write(file(1, 'a'), start)
  write(file(1, 'b'), start, { ...end, content: '', tool_calls: [{ name: 'run_command' }] }, end)
  write(file(1, 'c'), start)
  using registry = new DatabaseSync(join(dirname(roots[0]), 'conversation_summaries.db'))
  registry.exec('CREATE TABLE conversation_summaries(conversation_id,parent_conversation_id,agent_name,status,not_fully_idle,killed,step_count)')
  registry.prepare('INSERT INTO conversation_summaries(conversation_id) VALUES(?)').run(root)
  const query = subagentHistory()
  const watch = [{ nativeId: 'a' }, { nativeId: 'b' }]
  const page = await query('agy', roots, root, undefined, watch)
  expect(page.agents).toMatchObject([{ status: 'running', operations: 3 }, { status: 'completed' },
    { parentId: 'a', status: 'stopped' }, { parentId: 'b', status: 'missing' }])
  expect(page.updates).toHaveLength(2)
  expect(recordedTurns(page.updates[1].detail.messages)).toMatchObject([{ answer: 'done', operations: 1 }])
  const same = watch.map((w, i) => ({ ...w, revision: page.updates[i].revision }))
  expect((await query('agy', roots, root, undefined, same)).updates).toEqual([])
  expect((await query('agy', roots, root, 3000)).agents[0].status).toBe('stopped')
  write(file(1, 'a'), start, end)
  const update = await query('agy', roots, root, 3000, same)
  expect(update.updates).toMatchObject([{ replaceFrom: 1, detail: { messages: [{ text: 'done' }] } }])
  expect(update.agents[0].status).toBe('completed')
  write(file(1, 'a'), start, end, { ...start, created_at: stamp(4) })
  expect((await query('agy', roots, root, 3000)).agents[0].status).toBe('running')
  write(file(0, root), start)
  await expect(history.detail(root)).rejects.toThrow('ambiguous-native-session')
})

it('retains missing Codex edges and reads grandchildren past a missing rollout', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-agents-'))
  using db = new DatabaseSync(join(dir.path, 'state_5.sqlite'))
  db.exec(`CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id,status);
    CREATE TABLE threads(id,rollout_path,agent_nickname,agent_role,tokens_used);
    INSERT INTO thread_spawn_edges VALUES('root','a','active'),('a','b','failed'),('b','c','active')`)
  for (const id of ['b', 'c']) {
    const path = join(dir.path, id + '.jsonl')
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run(id, path, 'name', 'role', 17)
    write(path, response(user('go'), 1), event(id === 'c' ? 'task_complete' : 'task_failed', 2))
  }
  const tree = await subagentHistory()('codex', [dir.path], 'root', 3000, [{ nativeId: 'c' }])
  expect(tree.agents).toMatchObject([{ status: 'missing' }, { status: 'failed', parentId: 'a', tokens: 17 }, { status: 'completed', parentId: 'b' }])
  expect(tree.updates[0].detail.messages[0].text).toBe('go')
  ProviderAdminResult.parse({ type: 'provider.admin.result', requestId: 'r', result: tree })
})

it('links Claude children by spawn tool ID, retains sidechain activity and excludes Warmup and compaction', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-agents-'))
  const agent = (id: string) => join(dir.path, 'projects/p/root/subagents/agent-' + id)
  const start = { type: 'user', isSidechain: true, message: user('go'), timestamp: stamp(1) }
  write(agent('a') + '.jsonl', start, { type: 'assistant', isSidechain: true, timestamp: stamp(2),
    message: message('assistant', [tool('spawn', 'Agent', {})]) })
  write(agent('b') + '.meta.json', { toolUseId: 'spawn', description: 'worker', agentType: 'review', model: 'm' })
  write(agent('b') + '.jsonl', start, { type: 'assistant', message: { ...answer('done'), stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 4 } }, timestamp: stamp(3) })
  write(agent('f') + '.meta.json', { finished: true })
  write(agent('f') + '.jsonl', start, { type: 'user', message: message('user', [{ type: 'tool_result', tool_use_id: 'id' }]) })
  write(agent('c') + '.meta.json', { description: 'missing' })
  write(agent('acompact1') + '.jsonl', start)
  write(agent('w') + '.jsonl', { type: 'user', message: user('Warmup') })
  const read = subagentHistory()
  const page = await read('claude', [dir.path], 'root', undefined, [{ nativeId: 'a' }])
  expect(page.agents).toHaveLength(4)
  expect(page.agents.find(a => a.nativeId === 'f')?.status).toBe('completed')
  expect(page.agents).toContainEqual(expect.objectContaining({ status: 'missing', nativeId: 'c' }))
  expect(page.agents).toContainEqual(expect.objectContaining({ parentId: 'a', status: 'completed', name: 'worker', role: 'review', tokens: 7 }))
  expect(page.updates[0].detail.live).toMatchObject({ active: true, phase: 'working' })
  expect((await read('claude', [dir.path], 'root', 4000)).agents.find(a => a.nativeId === 'a')?.status).toBe('stopped')
})

it('retains parallel Claude calls across cycles, repeated IDs and interim answers and reads only appended bytes', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-parallel-'))
  const file = join(home.path, 'projects/p/s.jsonl')
  const row = <T extends { role: string }>(uuid: string, parentUuid: string, message: T) => ({ type: message.role, uuid, parentUuid, message,
    cwd: home.path, sessionId: 's', timestamp: stamp(1) })
  const ask = row('u', 'missing', user('first'))
  const call = (id: string) => row(id, 'u', message('assistant', [tool(id, 'Read', { file_path: id })]))
  const done = (id: string) => row('out', id, message('user', [{ type: 'tool_result', tool_use_id: id }]))
  write(file, ask, row('a', 'b', answer('a')), row('b', 'a', answer('b')), call('x'), call('y'),
    row('z', 'x', { ...answer('progress'), stop_reason: null }), done('x'))
  const history = nativeHistory(home.path, 'claude', owner)
  const first = await history.detail('s')
  expect(first.live?.active).toBe(true)
  expect(first.messages.at(-1)?.meta?.durationMs).toBeUndefined()
  expect(first.messages.flatMap(m => m.meta?.tools ?? []).map(t => t.status)).toEqual(['done', 'running'])
  appendFileSync(file, JSON.stringify(done('y')) + '\n' + JSON.stringify(row('end', 'out', { ...answer('final'), stop_reason: 'end_turn' })))
  const delta = await history.detail('s', 0, 100, false, first.revision)
  expect(delta.replaceFrom).toBe(4)
  expect(delta.messages[0].meta?.tools?.[0].status).toBe('done')
  expect(delta.live?.active).toBe(false)
  write(file, ask)
  expect((await history.detail('s')).messages).toEqual([{ role: 'user', text: 'first', at:1000 }])
  utimesSync(file, 1, 1)
  expect((await history.detail('s')).live?.active).toBe(false)
})

it('uses the Claude filename and last valid conversation record for inherited files', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-inherited-'))
  const file = join(home.path, 'projects/p/new.jsonl')
  write(file, { type: 'user', sessionId: 'old', cwd: '/old', message: user('previous') },
    { type: 'assistant', sessionId: 'old', cwd: '/old', message: answer('earlier') },
    { type: 'user', sessionId: 'new', cwd: '/new', message: user('current') },
    { type: 'api-request-blob', cwd: '/ignored', message: user('x'.repeat(70000)) },
    { type: 'assistant', isSidechain: true, cwd: '/side', message: answer('side') })
  const history = nativeHistory(home.path, 'claude', owner)
  const page = await history.detail('new')
  expect(page.session).toMatchObject({ nativeId: 'new', cwd: '/new', title: 'current' })
  expect(page.messages.map(m => m.text)).toEqual(['previous', 'earlier', 'current'])
})

it('counts only user and assistant rows for Claude questions, tools, results and usage in both histories', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-blobs-'))
  const ask = { type: 'user', uuid: 'q', parentUuid: null, cwd: home.path, sessionId: 's', message: user('real') }
  const request = { type: 'assistant', uuid: 'a', parentUuid: 'q', message: {
    ...message('assistant', [tool('ok','Read',{}), tool('bad','Read',{}), tool('lost','Read',{})]),
    id: 'm', usage: { input_tokens: 3, output_tokens: 2 } } }
  const result = (id: string, error: boolean) => ({ type: 'user', message: message('user',
    [{ type: 'tool_result', tool_use_id: id, is_error: error, content: 'Exit code: 1' }]) })
  const rows = [ask, request, { ...result('ok',true), type:'api-request-blob' },
    result('ok',false), result('bad',true),
    { ...ask, type: 'api-request-blob', uuid: 'copy', message: user('copy') },
    { ...request, type:'api-request-blob', message:{ ...request.message, id:'copied' } },
    { ...request, type:'new-record-format', message:{ ...request.message, id:'unknown' } },
    { type: 'system', subtype: 'turn_duration', durationMs: 5000, message: answer('ignore') }]
  write(join(home.path, 'projects/p/s.jsonl'), ...rows)
  write(join(home.path, 'projects/p/s/subagents/agent-one.jsonl'), ...rows)
  const main = await nativeHistory(home.path, 'claude', owner).detail('s')
  const tree = await subagentHistory()('claude', [home.path], 's', undefined, [{nativeId:'one'}])
  expect(tree.agents[0]).toMatchObject({ operations:3, tokens:5, status:'completed' })
  for (const page of [main,tree.updates[0].detail]) {
    expect(page.messages.map(m => m.text)).toEqual(['real',''])
    expect(page.tokens).toBe(5)
    expect(page.messages[1].meta?.tools?.map(t => t.status)).toEqual(['done','failed','stopped'])
    expect(page.live?.active).toBe(false)
    ProviderAdminResult.parse({type:'provider.admin.result',requestId:'r',result:page})
  }
})

it('reads an inline user image in chunks without sending its base64 in mobile history',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-history-image-'))
  const data=Buffer.from('会话图片内容')
  const image={type:'input_image',image_url:'data:image/png;base64,'+data.toString('base64')}
  write(join(dir.path,'sessions/test.jsonl'),{type:'session_meta',payload:{id:'s',cwd:dir.path,source:'cli'}},
    response(message('user',[image]),1),response(answer('字'.repeat(30000)),2))
  const history=nativeHistory(dir.path,'codex',owner)
  const page=await history.detail('s',0,12,'content')
  expect(page.messages[1].text).toHaveLength(30000)
  expect(JSON.stringify(page)).not.toContain(data.toString('base64'))
  const photo=photoSource.get(page.messages[0].meta!.images![0])!
  expect(await photo.read(4,7)).toEqual(data.subarray(4,11))
})

it('keeps successful inner output out of raw Codex history and returns it only with content',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-output-'))
  const file=join(dir.path,'sessions/test.jsonl')
  const item={type:'CommandExecution',id:'command',process_id:'12',command:['pwd'],exit_code:0,aggregated_output:'x'.repeat(2200)+'tail'}
  write(file,{type:'session_meta',payload:{id:'s',cwd:dir.path,source:'cli'}},response(user('go'),1),
    response({type:'custom_tool_call',call_id:'start',name:'exec',input:'text(await tools.exec_command({cmd:"pwd"}))'},2),
    response({type:'custom_tool_call_output',call_id:'start',output:'Process running with session ID 12'},3))
  const history=nativeHistory(dir.path,'codex',owner)
  const live=await history.detail('s')
  expect(live.live?.tools).toMatchObject([{status:'running',summary:'pwd'}])
  appendFileSync(file,JSON.stringify({type:'event_msg',payload:{type:'item_completed',item}})+'\n')
  const delta=await history.detail('s',0,100,false,live.revision)
  expect(delta.replaceFrom).toBe(1)
  expect(delta.messages[0]).not.toHaveProperty('outputs')
  const page=await history.detail('s',0,12,'content')
  expect(page.messages[1].outputs?.[0]).toBe(item.aggregated_output.slice(-2048))
  expect((await history.detail('s')).messages[1]).not.toHaveProperty('outputs')
})

it('associates inline images with the steer when its response precedes UserMessage',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-steer-'))
  const image={type:'input_image',image_url:'data:image/png;base64,'+Buffer.from('image').toString('base64')}
  const completed=(text:string)=>({type:'event_msg',payload:{type:'item_completed',turn_id:'t',item:{type:'UserMessage',content:[{text}]}}})
  write(join(dir.path,'sessions/test.jsonl'),{type:'session_meta',payload:{id:'s',cwd:dir.path,source:'cli'}},
    completed('first'),response({...message('user',[{text:'more'},image]),turn_id:'t'},2),completed('more'))
  const history=nativeHistory(dir.path,'codex',owner)
  const page=await history.detail('s',0,12,'content')
  expect(page.messages[0].meta?.images).toBeUndefined()
  expect(page.messages[1]).toMatchObject({role:'user',steer:true,text:'more',meta:{images:[{name:'图片.png'}]}})
})

it('uses the human command for the session title after bash output',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-command-'))
  const row=(text:string)=>({type:'user',cwd:dir.path,origin:{kind:'human'},message:user(text)})
  write(join(dir.path,'projects/p/s.jsonl'),row('<bash-input>pwd</bash-input>'),row('<bash-stdout>out</bash-stdout>'))
  expect((await nativeHistory(dir.path,'claude',owner).list()).sessions[0].title).toBe('! pwd')
})

it('keeps Claude titles stable across tool calls and prefers the latest rename, Desktop, then the first human line', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-titles-'))
  const root = join(home.path, '.claude')
  const file = (id:string) => join(root, 'projects/p', id + '.jsonl')
  const title = (customTitle:string) => ({type:'custom-title',customTitle})
  const ask = {type:'user',cwd:'/repo',message:user('排查桌面端启动失败\n核对日志')}
  const last = {type:'assistant',cwd:'/repo',message:message('assistant',[tool('t','Read',{file_path:'src/index.ts'})])}
  write(file('before'),ask,title('旧标题'),title('新标题'),{type:'progress',text:'x'.repeat(70000)},last)
  write(file('after'),ask,last,title('初稿'),title('修订稿'))
  write(file('desktop'),ask,last)
  const desktop = join(home.path,'Library/Application Support/Claude/claude-code-sessions/a')
  write(join(desktop,'local_1.json'),{sessionId:'local_1',cliSessionId:'desktop',title:'桌面会话标题'})
  writeFileSync(join(desktop,'local_broken.json'),'{"cliSessionId":')
  write(file('first'),{...ask,isMeta:true,message:user('环境')},ask,{...ask,message:user('继续')},last)
  write(file('empty'),last)
  const history=nativeHistory(root,'claude',owner)
  const {sessions}=await history.list()
  expect(Object.fromEntries(sessions.map(s=>[s.nativeId,s.title]))).toEqual({
    before:'新标题',after:'修订稿',desktop:'桌面会话标题',first:'排查桌面端启动失败',empty:'',
  })
  expect((await history.detail('desktop',0,0)).session.title).toBe('桌面会话标题')
  expect((await history.detail('local_1')).messages[0].text).toBe(ask.message.content)
})

it('applies acknowledged checklist edits across turns, a fork and an incremental read', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-plans-'))
  const root = join(dir.path,'.claude')
  const local = 'local_'+randomUUID(), old=randomUUID(), next=randomUUID()
  const file = (id:string)=>join(root,'projects/p',id+'.jsonl')
  const info = join(dir.path,'Library/Application Support/Claude/claude-code-sessions',local+'.json')
  const row = <T extends {role:string}>(uuid:string,message:T)=>({type:message.role,uuid,message,cwd:dir.path})
  const update = (id:string,input:object,fail=false,name='update_plan')=>[
    row(id,message('assistant',[tool(id,'mcp__ccd_turn__'+name,input)])),
    row(id+'r',message('user',[{type:'tool_result',tool_use_id:id,is_error:fail}]))]
  const items = ['one','two','three','four'].map(content=>({content,status:'pending'}))
  const status = (m:{meta?:{steps?:{status:string}[]}})=>m.meta?.steps?.map(s=>s.status)
  const shared = [row('q',user('begin')),...update('none',{advance:true}),...update('a',{items,intro:'scan',scope:'turn'}),
    ...update('b',{advance:true}),...update('c',{start:3}),...update('d',{start:2}),...update('e',{advance:true},true)]
  write(file(old),...shared)
  write(info,{sessionId:local,cliSessionId:old})
  const history=nativeHistory(root,'claude',owner)
  const first=await history.detail(old)
  expect(first.live?.tools).toEqual([])
  expect(first.live?.steps?.map(s=>s.status)).toEqual(['in_progress','in_progress','in_progress','pending'])
  expect(first.messages.at(-1)).toMatchObject({plan:{intro:'scan',current:1}})
  expect(status(first.messages[1])).toEqual(items.map(s=>s.status))
  const more=[...update('f',{done:[1,0,8]}),...update('g',{},true,'wrap_up'),...update('h',{},false,'wrap_up'),row('u',user('continue'))]
  write(file(next),...shared,...more)
  write(info,{sessionId:local,cliSessionId:next,priorCliSessionIds:[old],rewindEdges:[{parent:old,child:next,forkPoint:'er'}]})
  const page=await history.detail(old)
  expect(page.live?.steps).toBeUndefined()
  const turns=recordedTurns(page.messages,page.clearedAt,true,'claude')
  expect(turns.map(t=>t.operations)).toEqual([0,0])
  expect(turns[0].process).toMatchObject([{kind:'steps',steps:[{status:'done'},{status:'done'},{status:'done'},{status:'pending'}]}])
  expect(turns[1].process).toEqual([])
  const append=(rows:object[])=>appendFileSync(file(next),rows.map(r=>JSON.stringify(r)+'\n').join(''))
  append([...update('i',{done:[2],start:4}),...update('j',{start:9}),...update('k',{done:[3]})])
  const delta=await history.detail(old,0,100,false,page.revision)
  expect(delta.replaceFrom).toBe(page.messages.length)
  expect(status(delta.messages[0])).toEqual(['done','done','in_progress','in_progress'])
  expect(delta.messages[0].meta?.steps).not.toBe(delta.messages.at(-1)?.meta?.steps)
  expect(delta.live?.steps?.map(s=>s.status)).toEqual(['done','done','done','in_progress'])
  append([...update('l',{items}),...update('m',{advance:true}),...update('n',{advance:true})])
  const last=await history.detail(old)
  expect(last.messages.at(-1)?.plan?.intro).toBeUndefined()
  expect(last.live?.steps?.map(s=>s.status)).toEqual(['done','in_progress','pending','pending'])
  expect(recordedTurns(last.messages,undefined,true,'claude')[1].process).toHaveLength(1)
})

it('omits only the two CCD bookkeeping tools from recorded operations',()=>{
  const tools=['update_plan','wrap_up','other'].map(name=>({name:'mcp__ccd_turn__'+name,summary:'',status:'done' as const}))
  const [turn]=recordedTurns([{role:'assistant',text:'',meta:{tools}}])
  expect(turn.operations).toBe(1)
  expect(turn.process).toEqual([{kind:'tool',tool:tools[2]}])
})

it('follows only verified idle Antigravity forks across roots and leaves history individually readable', async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'agy-forks-'))
  const roots=['antigravity','antigravity-cli'].map(name=>join(dir.path,name,'brain'))
  const [old,a,b,agent,x,y,invalid]:string[]=Array.from({length:7},()=>randomUUID())
  const file=(id:string)=>join(roots[id===old?0:1],id,'.system_generated/logs/transcript_full.jsonl')
  const prompt=(content:string,n:number)=>({type:'USER_INPUT',source:'USER_EXPLICIT',content,created_at:stamp(n)})
  for(const [n,id] of [old,a,b,agent,x,y,invalid].entries())write(file(id),prompt(id,n+1))
  utimesSync(file(old),1,1)
  const history=nativeHistory(roots[0],'agy',owner,[roots[1]])
  expect((await history.detail(old)).messages[0].text).toBe(old)
  const path=join(dirname(roots[1]),'conversation_summaries.db')
  using db=new DatabaseSync(path)
  db.exec('CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,parent_conversation_id,raw_summary)')
  for(const [id,from] of [[a,old],[b,old],[x,y],[y,x],[invalid,'z'.repeat(36)],[agent,old]])
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)').run(id,'检索排序','["file:///work/search"]',id===agent?old:'',Buffer.concat([Buffer.from([194,1,36]),Buffer.from(from)]))
  db.exec('BEGIN EXCLUSIVE')
  const followed=await history.detail(old)
  expect(followed).toMatchObject({session:{nativeId:old,title:'检索排序',cwd:'/work/search'},priorIds:[old,b],messages:[{text:b}]})
  db.exec('ROLLBACK')
  db.exec('ALTER TABLE conversation_summaries RENAME TO updating')
  expect(await history.detail(old)).toMatchObject({session:{title:'检索排序'},priorIds:[old,b],messages:[{text:b}]})
  db.exec("ALTER TABLE updating RENAME TO conversation_summaries; UPDATE conversation_summaries SET title='更新后的标题'")
  expect(await history.detail(old)).toMatchObject({session:{title:'更新后的标题'},priorIds:[old,b]})
  expect((await history.detail(old,0,100,false,undefined,undefined,true)).messages[0].text).toBe(old)
  const ids=(await history.list()).sessions.map(r=>r.nativeId)
  expect(ids).not.toContain(agent)
  expect(ids).toEqual(expect.arrayContaining([old,a,b]))
  expect((await history.recent(12)).filter(r=>[old,a,b].includes(r.nativeId)).map(r=>r.nativeId)).toEqual([old])
  for(const id of [x,y,invalid])expect((await history.detail(id)).priorIds).toBeUndefined()
  appendFileSync(file(old),JSON.stringify(prompt('continued',10))+'\n')
  utimesSync(file(old),Date.now()/1000+1,Date.now()/1000+1)
  expect((await history.detail(old)).messages.at(-1)?.text).toBe('continued')
  expect((await history.detail(b)).priorIds).toBeUndefined()
})

it('resumes Antigravity tools on append, replaces provisional rows and invalidates rewritten files',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'agy-append-'))
  const id=randomUUID(),file=join(dir.path,id,'.system_generated/logs/transcript_full.jsonl')
  const first={type:'USER_INPUT',source:'USER_EXPLICIT',content:'go'}
  const planner={type:'PLANNER_RESPONSE',source:'MODEL'}
  write(file,first,{...planner,tool_calls:[{name:'run_command'}]})
  const history=nativeHistory(dir.path,'agy',owner)
  const page=await history.detail(id)
  expect((await history.detail(id,1)).messages[0]).toBe(page.messages[1])
  appendFileSync(file,[{type:'GENERIC',source:'MODEL',status:'DONE',content:'ok'},{...planner,content:'done'}].map(r=>JSON.stringify(r)+'\n').join(''))
  const delta=await history.detail(id,0,100,false,page.revision)
  expect(delta).toMatchObject({replaceFrom:1,messages:[{text:'done',meta:{tools:[{status:'done'}]}}]})
  write(file,{...first,content:'new'.repeat(200)})
  expect((await history.detail(id)).messages[0].text).toBe('new'.repeat(200))
  write(file,first)
  expect((await history.detail(id)).messages[0].text).toBe('go')
})

it('reassembles complete tail pages including an image-only prompt and an image tool result',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-image-pages-'))
  const row=(message:{role:string})=>({type:message.role,message,cwd:dir.path})
  const image={type:'image',source:{type:'base64',media_type:'image/png',data:Buffer.from('photo').toString('base64')}}
  write(join(dir.path,'projects/p/s.jsonl'),row(user('first')),row(answer('one')),
    row(message('user',[image])),row(message('assistant',[tool('read','Read',{file_path:'test.png'})])),
    row(message('user',[{type:'tool_result',tool_use_id:'read',content:[image]}])),row(answer('two')),
    row(user('last')),row(answer('three')))
  const history=nativeHistory(dir.path,'claude',owner)
  const full=(await history.detail('s',0,Infinity)).messages.map(desktopContent)
  expect(full.some(m=>m.role==='user' && !m.text && m.meta?.images?.length)).toBe(true)
  expect(full.some(m=>m.meta?.tools?.length && m.meta.images?.length)).toBe(true)
  const messages:typeof full=[]
  let offset=0
  do {
    const page=await history.detail('s',offset,1,'tail')
    messages.unshift(...page.messages.map(desktopContent))
    offset=page.next ?? 0
  } while(offset)
  expect(messages).toEqual(full)
})

it('sends the tail file list only when changed, including edits to the same path and removal',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-tail-files-'))
  const file=join(dir.path,'projects/p/s.jsonl')
  const row=(message:{role:string})=>({type:message.role,message,cwd:dir.path})
  const edit=(id:string)=>[row(message('assistant',[tool(id,'Write',{file_path:'x',content:id})])),
    row(message('user',[{type:'tool_result',tool_use_id:id}]))]
  const append=(...rows:object[])=>appendFileSync(file,rows.map(v=>JSON.stringify(v)+'\n').join(''))
  write(file,row(user('change')),...edit('first'))
  const history=nativeHistory(dir.path,'claude',owner)
  const read=(revision?:string)=>history.detail('s',0,4,'tail',revision)
  const first=await read()
  expect(first.files).toMatchObject([{path:'x',additions:1}])
  append(row(answer('one')))
  const next=await read(first.revision)
  expect(next.files).toBeUndefined()
  append(...edit('second'))
  const changed=await read(next.revision)
  expect(changed.files).toMatchObject([{path:'x',additions:2}])
  expect((await read(first.revision)).files).toEqual(changed.files)
  write(file,row(user('new')))
  expect((await read(changed.revision)).files).toEqual([])
})
