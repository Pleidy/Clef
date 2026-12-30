import { expect, it } from 'vitest'
import { attentionFor, failureId } from '../src/attention.ts'

it('keeps diagnostic results independent of the lifecycle on both clients',()=>{
  for(const check of [{checks:'failed'},{checksFailed:true}]) {
    for(const state of ['completed','succeeded','stopped','archived'])
      expect(attentionFor({state,...check})).toEqual({phase:'completed',key:undefined})
    for(const state of ['running','starting','queued','responding'])
      expect(attentionFor({state,...check})).toEqual({phase:'running',key:undefined})
    expect(attentionFor({state:'failed',currentTurn:'t',...check})).toEqual({phase:'failed',key:failureId('t')})
    expect(attentionFor({state:'waiting',pendingKeys:['a','b'],...check},['a'])).toEqual({phase:'waiting',key:'b'})
  }
})

it('does not turn an optional merge, stale flag or reused session into a blocker',()=>{
  expect(attentionFor({state:'completed',merge:'ready',pending:1,pendingKeys:['review']})).toEqual({phase:'completed',key:undefined})
  expect(attentionFor({state:'succeeded',mergeState:'ready',attention:true,checksFailed:true}).phase).toBe('completed')
  expect(attentionFor({state:'succeeded',attention:true}).phase).toBe('completed')
  expect(attentionFor({state:'failed',reused:true}).phase).toBe('completed')
  expect(attentionFor({state:'waiting',merge:'ready',pendingKeys:['request']}).key).toBe('request')
  expect(attentionFor({state:'completed',merge:'conflict'}).phase).toBe('waiting')
  for(const state of ['interrupted','unknown'])
    expect(attentionFor({state,turnId:'t'})).toEqual({phase:'waiting',key:failureId('t')})
})
