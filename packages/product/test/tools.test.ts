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
