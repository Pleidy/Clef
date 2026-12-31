import { expect, it } from 'vitest'
import type { PhoneSummary } from '@clef/contracts'
import { pollAgents, runningChildren, turnChildren, dispatches, elapsed, filterTasks, openList, toggleCompleted } from '../src/dispatch'
import { Timeline } from '../src/timeline'

it('scopes children to a parent, separates pending and history, filters by route or model and freezes timers', () => {
  const parent = { session: 'main', title: 'Main', attempt: 'a', state: 'running', provider: 'custom', run: 'r' }
  const summary: PhoneSummary = { type: 'phone.summary', more: false, decisions: [], sessions: [parent,
    { ...parent, parentSessionId: 'main', session: 'pending', title:'pending', state: 'waiting' },
    { ...parent, parentSessionId: 'other', session: 'other-child' },
    { ...parent, parentSessionId: 'main', session: 'past', state: 'succeeded', startedAt: 0, endedAt: 66000 },
  ] }
  const timeline = new Timeline('host', 'main')
  const first = { type: 'phone.child', subscriptionId: 'sub', turnId: 'one', childId: 'child', title: 'Weather',
    model: 'deepseek', state: 'running', startedAt: 1000 } as const
  timeline.child(first)
  timeline.child({ ...first, line: { id: 'prompt', text: 'query', kind: 'prompt' } })
  const tasks = dispatches(parent, summary, { projects: [], profiles: [], routes: [{ id: 'custom', name: 'my-relay' }] }, timeline)
  expect(tasks.map(x => x.state)).toEqual(['待处理', '进行中', '已完成'])
  const list = openList('main', tasks)
  expect(filterTasks(tasks, list)).toHaveLength(3)
  expect(filterTasks(tasks, { ...list, query: 'DEEP' })[0].route).toBe('my-relay')
  expect(filterTasks(tasks, { ...list, query: 'pending' })).toHaveLength(1)
  expect(elapsed(tasks[1], 3662000)).toBe('01:01:01')
  expect(elapsed(tasks[2], 3662000)).toBe('01:06')
  expect(list.expanded).toBe(false)
  const done=openList('main',[tasks[2]])
  expect(done.expanded).toBe(true)
  expect(toggleCompleted(done).expanded).toBe(false)
})

it('anchors root agents to the dispatch turn and leaves grandchildren for their parent',()=>{
  const child={nativeId:'a',name:'查看',status:'completed' as const,operations:1,parentId:'root',startedAt:10}
  const tree={rootId:'root',agents:[child,{...child,nativeId:'b',parentId:'a'}]}
  const running={...child,nativeId:'c',status:'running' as const}
  const failed={...child,nativeId:'d',status:'failed' as const}
  const pending={key:'pending',title:'待确认',state:'待处理' as const,route:'',model:'',startedAt:10}
  const grouped=turnChildren([pending],{...tree,agents:[...tree.agents,failed,running]},[{id:'one',startedAt:1},{id:'two',startedAt:20}])
  expect(runningChildren([...grouped.values()].flat()).label).toBe('1 个子代理、1 个子会话进行中')
  expect(pollAgents(true,false,{agents:[running]})).toBe(true)
  expect(pollAgents(false,true,{agents:[running]})).toBe(false)
  expect(pollAgents(true,false,tree)).toBe(false)
  expect([...grouped]).toEqual([['one',[{agent:running},{task:pending},{agent:failed},{agent:child}]]])
})
