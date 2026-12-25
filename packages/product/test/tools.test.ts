import { expect, it } from 'vitest'
import { toolUpdates } from '../src/tools.ts'

it('ignores agy subagent frames without a conversation ID', () => {
  const update = toolUpdates()
  const step = (state: string, conversation_id?: string) => update({ event: 'step_update', step_update: {
    step_type: 'subagent', state, subagent_info: { subagents: [{ role: 'worker', conversation_id }] },
  } })
  expect(step('ACTIVE')).toEqual([])
  expect(step('DONE')).toEqual([])
  expect(step('DONE', 'child')).toMatchObject([{ id: 'agy:child' }])
})

it('does not project CCD plan bookkeeping as live operations',()=>{
  const update=toolUpdates()
  const content=['update_plan','wrap_up','review'].map(id=>({id,type:'tool_use',name:'mcp__ccd_turn__'+id}))
  expect(update({message:{content}}).map(op=>op.id)).toEqual(['review'])
  expect(update({message:{content:content.map(({id})=>({type:'tool_result',tool_use_id:id}))}}).map(op=>op.id)).toEqual(['review'])
})
