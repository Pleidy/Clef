import { expect, it } from 'vitest'
import { isHiddenUserEnvelope, parseSystemNotification } from '../src/index.ts'

it('hides instruction and local command prefixes only at the start', () => {
  for (const prefix of [
    '<environment_context>', '# AGENTS.md instructions', '# AGENTS.md', '<permissions instructions>',
    '<system-reminder>', '<local-command-caveat>', '<command-message>', '<command-name>', '<command-args>',
    '<local-command-stdout>', '<local-command-stderr>', '<user_instructions>', '<developer_instructions>',
    '<collaboration_mode>', '<turn_aborted>',
  ]) expect(isHiddenUserEnvelope(' \n' + prefix + ' body')).toBe(true)
  expect(isHiddenUserEnvelope('Explain <command-name>')).toBe(false)
  expect(isHiddenUserEnvelope('<task-notification>')).toBe(false)
})

it('extracts task fields and preserves the original message', () => {
  const raw = ' \n<task-notification>\n<output-file>/tmp/log</output-file><status>completed</status>\n<summary>Built</summary></task-notification> '
  expect(parseSystemNotification(raw)).toEqual({ kind: 'task', status: 'completed', summary: 'Built', outputFile: '/tmp/log', raw })
  expect(parseSystemNotification('Quote ' + raw)).toBeUndefined()
})

it('reads subagent results in JSON and XML', () => {
  const raw = '<subagent_notification>{"agent_id":"a","status":{"completed":"Done"}}</subagent_notification>'
  expect(parseSystemNotification(raw)).toMatchObject({ kind: 'subagent', status: 'completed', summary: 'Done', raw })
  expect(parseSystemNotification('<subagent_notification><status>failed</status><summary>Error</summary></subagent_notification>'))
    .toMatchObject({ kind: 'subagent', status: 'failed', summary: 'Error' })
})
