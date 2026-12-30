import { expect, it } from 'vitest'
import { reminderId, type Decision, type PhoneSummary } from '@clef/contracts'
import { phoneNeeds } from '../src/attention'
import { dispatches } from '../src/dispatch'
import { activityLabel, sessionList } from '../src/session-list'
import { empty, type Session } from '../src/tasks'

const parent:Session={session:'main',attempt:'a',run:'r',provider:'codex',state:'succeeded',title:'Main',currentTurn:'t'}
const child:Session={...parent,session:'child',attempt:'b',taskId:'worker',parentSessionId:'main',currentTurn:'c'}
const summary:PhoneSummary={type:'phone.summary',sessions:[parent],decisions:[],more:false}
const approval:Decision={requestId:'q',revision:1,attemptId:'a',turnId:'t',requestedAt:1,state:{status:'pending'},
  prompt:{kind:'approval',text:'pwd',sessionApproval:false},impact:'',risk:'normal'}

it('shows the actual state in history and does not propagate a failed check to the parent',()=>{
  const data={...summary,sessions:[{...parent,checksFailed:true},{...child,checksFailed:true}]}
  const local=empty()
  expect(phoneNeeds(data).sessions.size).toBe(0)
  const list=sessionList(local,data,'',false,new Date())
  const row=list.groups[0].rows[0]
  expect(row.waiting).toBe(false)
  expect(activityLabel(row)).toBe('已完成')
  expect(dispatches(parent,data,local.catalog)[0]).toMatchObject({state:'已完成',noteId:undefined})
  data.sessions[0].state='running'
  expect(sessionList(local,data,'',false,new Date()).groups[0].rows[0].running).toBe(true)
})

it('only promotes a failed child if a queued task needs it',()=>{
  const failed={...child,state:'failed'}
  const data={...summary,sessions:[parent,failed]}
  expect(phoneNeeds(data).sessions.size).toBe(0)
  expect(dispatches(parent,data,empty().catalog)[0]).toMatchObject({state:'失败',noteId:undefined})
  const dependent={...child,session:'next',state:'queued',dependencies:['worker']}
  expect([...phoneNeeds({...data,sessions:[...data.sessions,dependent]}).sessions]).toEqual(['child'])
})

it('keeps approval actions, suppresses dismissed, expired, passive and read-only reminders',()=>{
  const blocked={...parent,state:'waiting',checksFailed:true,pendingKeys:[reminderId(approval)]}
  const item={sessionId:'main',decision:approval}
  const data={...summary,sessions:[blocked],decisions:[item]}
  expect(phoneNeeds(data).requests).toEqual([item])
  expect(phoneNeeds(data,[reminderId(approval)]).sessions.size).toBe(0)
  expect(phoneNeeds(data,[],true).sessions.size).toBe(0)
  expect(phoneNeeds({...data,decisions:[{...item,decision:{...approval,state:{status:'void',reason:'expired'}}}]}).sessions.size).toBe(0)
  const review:Decision={...approval,prompt:{kind:'worktree',text:'',preview:{artifactId:'t',targetBranch:'main',head:'a',targetHead:'b',branch:'topic'}}}
  expect(phoneNeeds({...summary,decisions:[{...item,decision:review}]}).sessions.size).toBe(0)
  expect(phoneNeeds({...data,decisions:[{...item,decision:review}]}).sessions.size).toBe(1)
})
