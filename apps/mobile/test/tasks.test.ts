import { it, expect } from 'vitest'
import type { Decision } from '@clef/contracts'
import { approval, questions } from '../src/approval'
import { chatGroups, command, empty, groups, heads, policy, replies, settle, type Message } from '../src/tasks'

const text = (tool: string, input: object) => JSON.stringify({ tool, input })
it('presents command, directory and reason separately without exposing a JSON card', () => {
  const card = approval(text('commandExecution', { command: 'pwd', cwd: '/project', reason: '确认目录' }))
  expect(card.lines.map(l => l.value)).toEqual(['pwd', '/project', '确认目录'])
})
it('summarizes file changes and makes missing provider detail explicit', () => {
  const card = approval(text('fileChange', { changes: { 'a.ts': { diff: '--- a\n+++ b\n-old\n+new\n+more' } } }))
  expect(card.lines[0]).toMatchObject({ label: 'a.ts', value: '+2  −1' })
  expect(approval(text('fileChange', { grantRoot: '/project' })).lines[0].value).toContain('未提供')
})
it('shows the tool and named MCP arguments', () => {
  const card = approval(text('lookup', { path: 'src', options: { depth: 2 } }))
  expect(card.lines.map(l => l.value)).toEqual(['lookup', 'src', 'depth · 2'])
})
it('keeps form field ids and restores the choices from recorded multi-question prompts', () => {
  const result = questions({ kind: 'form', text: JSON.stringify([{ id: 'a', options: [{ label: '蓝' }] }]),
    fields: [{ fieldId: 'a', label: '颜色', required: true, type: 'text' }] })
  expect(result.fields[0]).toMatchObject({ label: '颜色', options: ['蓝'] })
  expect(result.title).not.toContain('{')
})
const session = { session: 's', attempt: 'a', run: 'r', title: '任务', provider: 'codex', state: 'running' }
const summary = { type: 'phone.summary' as const, more: false, sessions: [session], decisions: [] }
it('groups sessions from the latest pending snapshot and removes processed reminders on foreground refresh', () => {
  const pending = { ...summary, decisions: [{ sessionId: 's', decision: {} as Decision }] }
  expect(groups(pending).等你决定).toEqual([session])
  expect(groups(summary).进行中).toEqual([session])
  expect(groups(summary).等你决定).toHaveLength(0)
  expect(groups({ ...summary, sessions: [{ ...session, state: 'succeeded' }] }).已结束).toHaveLength(1)
})
const draft = { text: '检查', project: 'project', execution: { routeId: 'codex', profile: '63A' } }
const first = { key: 'new', draft, id: 'first', sent: false }
const next = { key: 's', attempt: 'a', draft: { text: replies[0] }, id: 'next', sent: false }
it('dispatches the selected profile and resumes the original attempt for quick replies', () => {
  expect(command(first).body).toMatchObject({ kind: 'dispatch', execution: draft.execution, projectId: 'project' })
  expect(command(next).body).toMatchObject({ kind: 'resume', sessionId: 's', attemptId: 'a', prompt: '继续' })
})
it('holds queued text while running and resends only after an unknown operation receipt', () => {
  const state = empty()
  state.messages = [{ ...next, sent: true }, { ...next, id: 'later' }, first]
  const idle = { ...summary, sessions: [{ ...session, state: 'succeeded' }] }
  expect(heads(state.messages, idle)).toEqual([first])
  settle(state, { type: 'receipt.error', code: 'unknown', operationId: next.id })
  expect(heads(state.messages, summary)).toEqual([first])
  expect(heads(state.messages, idle).map(m => m.id)).toEqual(['next', 'first'])
  const receipt = { type: 'receipt' as const, operationId: next.id, recordedAt: 1, digest: 'a',
    result: { status: 'accepted' as const, sessionId: 's', turnId: 'turn' } }
  settle(state, receipt)
  settle(state, receipt)
  expect(heads(state.messages, idle).map(m => m.id)).toEqual(['later', 'first'])
  expect(state.prompts).toEqual({ turn: replies[0] })
})
it('keeps unconfirmed photos available without blocking the next text', () => {
  const state = empty()
  const photo: Message = { ...first, sent: true, attachments: ['photo'] }
  const later = { ...first, id: 'later' }
  state.messages.push(photo, later)
  settle(state, { type: 'receipt.error', code: 'unknown', operationId: first.id })
  expect(state.messages[0].failure).toBeTruthy()
  expect(heads(state.messages, summary)).toEqual([later])
})
it('filters sessions and explains the published project conflict policy', () => {
  expect(groups(summary, 'CODEX').进行中).toEqual([session])
  expect(groups(summary, 'other').进行中).toHaveLength(0)
  const project = { id: 'project', name: '发布' }
  expect(policy({ ...project, isolation: 'shared' })).toContain('共享')
  expect(policy({ ...project, isolation: 'auto', conflictPolicy: 'queue' })).toContain('排队')
  expect(policy({ ...project, conflictPolicy: 'worktree' })).toContain('独立工作树')
})

it('sends a continuation override only when the user explicitly changed the model', () => {
  const pending = { ...next, draft }
  expect(command(pending).body).not.toHaveProperty('execution')
  expect(command({ ...next, draft: { ...draft, override: true } }).body).toEqual(expect.objectContaining({
    kind: 'resume', attemptId: 'a', sessionId: 's', execution: draft.execution,
  }))
})

it('groups chats by published project and falls back to status for legacy peers', () => {
  const projects = [{ id: 'project', name: 'Clef' }]
  const rows = { ...summary, sessions: [{ ...session, projectId: 'project' }] }
  expect(chatGroups(rows, projects, 'clef').Clef).toEqual(rows.sessions)
  expect(chatGroups(summary, projects, '')).toEqual(groups(summary))
})

it('shows the full Claude plan for approval', () => {
  const plan = '## 搜索\n' + '按名称排序。'.repeat(500)
  expect(approval(text('ExitPlanMode',{plan})).lines[0].value).toBe(plan)
})
