import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempDisposableSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { initialState, transition } from '@clef/orchestrator'
import { attentionFor, failureId, reminderId } from '@clef/contracts'
import { openStore } from '@clef/store'
import { taskLabel } from '@clef/wire'
import { clean, deletion, targets, nativeParents } from './delete.ts'
import { preferences } from './preferences.ts'
import { checkpointTurns } from './checkpoints/index.ts'

it('normalizes interrupted reminders without hiding a new decision',()=>{
  const decision = reminderId({requestId:'request',attemptId:'a',revision:1})
  for (const state of ['interrupted','unknown']) {
    const row = {state,turnId:'t'}
    for (const key of [failureId('t'),'["waiting","t","unknown"]','["waiting","t","interrupted"]']) {
      expect(attentionFor(row,[key])).toEqual({phase:'quiet',key:failureId('t')})
      expect(attentionFor({...row,pendingKeys:[decision]},[key]).key).toBe(decision)
    }
  }
})

it('strips legacy flags without deleting history and resets removed folders after merging',()=>{
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-list-'))
  const path = join(dir.path,'session-list.json')
  writeFileSync(path,JSON.stringify({chats:{a:{deleted:true,pinned:true,folder:'x'}}}))
  const list = preferences({},dir.path)
  expect(list.read().chats?.a).toEqual({pinned:true,folder:'x'})
  expect(readFileSync(path,'utf8')).not.toContain('deleted')
  list.apply({folders:{x:{removed:true}},chats:{b:{folder:'x'}}},false)
  expect(Object.values(list.read().chats!).map(c=>c.folder)).toEqual(['clef:original','clef:original'])
})

it('keeps a rewound Claude owner when an empty fork borrows its native thread', () => {
  let state = initialState()
  for (const id of ['source', 'fork']) {
    state = transition(state, { type:'dispatch', operationId:id, sessionId:id, attemptId:id, turnId:id, taskId:id,
      runId:'run', name:id, input:id, workspaceId:id, execution:{routeId:'claude'} }, 1).state
    Object.assign(state.sessions[id], { providerSessionId:'native', forkAt:'point',
      ...(id === 'fork' && { forkedFrom:{ sessionId:'source', turnId:'point' } }) })
    expect(nativeParents(state).get('native')).toBe('source')
  }
})

it('resolves encoded masters, descendants and dependent tasks across runs',()=>{
  let state = initialState()
  const master = 'agent/x'
  function add(id:string,runId:string,parent?:string,dependsOn?:string[]) {
    const next = transition(state,{type:'dispatch',operationId:id,sessionId:id,attemptId:id,turnId:id,taskId:id,runId,
      name:taskLabel({title:id,master_session_id:parent})!,input:id,workspaceId:id,dependsOn,execution:{routeId:'codex'}},1)
    expect(next.receipt.status).not.toBe('rejected')
    state=next.state
  }
  add('child','r',master)
  add('grandchild','r','child')
  add('reply','clef-external/agent%2Fx/'+randomUUID())
  add('other','clef-external/agent%2Fx/partial')
  const ids = targets(state,master,true)
  expect(ids).toEqual(new Set(['child','grandchild','reply']))
  expect(targets(state,'child')).toEqual(new Set(['child','grandchild']))
  expect(targets(state,'child',true).size).toBe(0)
  add('dependent','r',undefined,['child'])
  expect(deletion(state,ids,'/tmp',master)).toBeUndefined()
})

it('purges by payload, retains FK anchors and shared attachments, resumes cleanup after reopen',async()=>{
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-purge-'))
  const store = await openStore(dir.path)
  const attachment = randomUUID()+'.png', shared = randomUUID()+'.jpg'
  for (const ref of [attachment,shared]) writeFileSync(join(dir.path,'attachments',ref),'image')
  const events = ['keep','gone'].map(id=>({sessionId:'gone',parentId:null,runId:'shared',type:'turnChanged',
    payload:{type:'turnChanged',turn:{turnId:id,sessionId:id,hidden:true,input:id+' text'}}}))
  await store.commit({operationId:'old',target:'gone',content:{},events,
    wire:{type:'receipt',operationId:'old',recordedAt:0,digest:'same',result:{status:'accepted',sessionId:'gone'}},
    projections:events.flatMap(e=>[{key:'turn/'+e.payload.turn.turnId,state:e.payload},
      {key:'attachments/'+e.payload.turn.turnId,state:e.payload.turn.turnId==='keep'?[shared]:[shared,attachment]}])},'control')
  await store.commit({operationId:'remove',target:'deleteSession',content:{},events:[],purge:{
    sessions:['gone'],turns:['gone'],attempts:[],tasks:[],runs:[],effects:[],decisions:[],deliveries:[],batches:{},
    cleanup:'cleanup/delete-test',files:{sessions:['gone'],turns:['gone'],attempts:[],trees:[],scratch:[]},
  }},'control')
  await store.close()
  const reopened = await openStore(dir.path)
  try {
    expect(await reopened.events({})).toMatchObject([events[0],{seq:2,type:'noop',sessionId:'',payload:{type:'noop'}}])
    expect(await reopened.receipt('old')).toMatchObject({wire:{digest:'same',result:{status:'rejected',reason:'session-deleted'}}})
    expect(await reopened.projection('turn/gone')).toBeNull()
    expect(await reopened.projection('turn/keep')).toMatchObject({seq:2})
    await clean(dir.path,reopened,initialState(),preferences({},dir.path), () => {})
    expect(existsSync(join(dir.path,'attachments',shared))).toBe(true)
    expect(existsSync(join(dir.path,'attachments',attachment))).toBe(false)
    expect(await reopened.cleanup()).toEqual([])
  } finally { await reopened.close() }
})

it('protects active turns, pending decisions and unresolved worktree baselines', () => {
  const state = transition(initialState(), { type: 'dispatch', operationId: 'op', sessionId: 's', attemptId: 'a',
    turnId: 't', taskId: 'task', runId: 'run', workspaceId: 'cwd', name: 'task', input: 'go', execution: { routeId: 'codex' } }, 1).state
  const turn = state.turns.t
  const ended = () => checkpointTurns(state).get('t')
  expect(ended()).toBeUndefined()
  turn.endedAt = 2
  turn.status = 'ended'
  turn.checkpoint = 'pending'
  expect(ended()).toBeUndefined()
  turn.checkpoint = 'committed'
  state.decisions.d = { turnId: 't', status: 'pending', requestedAt: 1,
    request: { attemptId: 'a', requestId: 'r', revision: 1, prompt: 'approve', kind: 'approval' } }
  expect(ended()).toBeUndefined()
  state.decisions.d.status = 'delivered'
  expect(ended()).toBe(2)
  state.tasks.task.worktree = { project: 'repo', path: 'cwd', branch: 'task' }
  for (const merge of ['unavailable', 'ready', 'conflict', 'merged', 'discarded'] as const) {
    turn.merge = merge
    expect(ended()).toBe(merge === 'merged' || merge === 'discarded' ? 2 : undefined)
  }
})
