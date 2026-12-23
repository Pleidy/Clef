import { expect, it } from 'vitest'
import { initialState, transition } from '@clef/orchestrator'
import { upstream } from '../effects.ts'

it('labels upstream results, changed files and skipped failures and links to the original', () => {
  const start = {type:'dispatch',runId:'r',workspaceId:'w',name:'排序',input:'更新排序'} as const
  const first = transition(initialState(),{...start,operationId:'1',taskId:'sort',sessionId:'s',attemptId:'a',turnId:'t'},1)
  const { state } = transition(first.state,{...start,operationId:'2',taskId:'check',sessionId:'s2',attemptId:'a2',turnId:'t2',dependsOn:['sort']},2)
  state.turns.t.outcome = {work:'succeeded',checks:'passed',summary:'排序已更新'}
  state.attempts.a.artifacts.push({kind:'file',ref:'src/sort.ts',attemptId:'a',turnId:'t'})
  expect(upstream(state,'t2')).toBe('上游任务 · 排序 · sort\n排序已更新\n改动文件：src/sort.ts')
  state.turns.t.outcome = {work:'failed',checks:'failed',summary:'报错'.repeat(3000)}
  state.turns.t2.skippedDependencies = ['sort']
  const text = upstream(state,'t2')
  expect(text).toContain('失败 · 已跳过')
  expect(text).toContain('agent_view detail=item ref=outcome/t')
  expect(text.length).toBeLessThan(4200)
  state.turns.t2.includeUpstream = false
  expect(upstream(state,'t2')).toBe('')
})
