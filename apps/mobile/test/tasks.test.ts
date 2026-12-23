import { it, expect } from 'vitest'
import type { Decision } from '@clef/contracts'
import { approval, directAnswer, questions } from '../src/approval'
import { chatGroups, command, empty, groups, heads, selectFiles, policy, replies, settle, type Message } from '../src/tasks'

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
it('only sends a single choice immediately when no further answer is needed',()=>{
  const prompt={kind:'question',text:'请选择',options:['甲','乙']}
  expect(directAnswer({prompt,impact:''} as Decision)).toBe(true)
  expect(directAnswer({prompt,impact:'[{"multiSelect":true}]'} as Decision)).toBe(false)
  expect(directAnswer({prompt,impact:'[{"isOther":true}]'} as Decision)).toBe(false)
  const field={fieldId:'one',type:'choice',label:'第一项',required:true,options:prompt.options}
  expect(directAnswer({prompt:{kind:'form',text:'请选择',fields:[field,{...field,fieldId:'two'}]}} as Decision)).toBe(false)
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
it('retries the same operation while running after an unknown receipt', () => {
  const state = empty()
  state.messages = [{ ...next, sent: true }, { ...next, id: 'later' }, first]
  expect(heads(state.messages)).toEqual([first])
  settle(state, { type: 'receipt.error', code: 'unknown', operationId: next.id })
  expect(heads(state.messages).map(m => m.id)).toEqual(['next', 'first'])
  const receipt = { type: 'receipt' as const, operationId: next.id, recordedAt: 1, digest: 'a',
    result: { status: 'accepted' as const, sessionId: 's', turnId: 'turn' } }
  settle(state, receipt)
  settle(state, receipt)
  expect(heads(state.messages).map(m => m.id)).toEqual(['later', 'first'])
  expect(state.prompts).toEqual({ turn: replies[0] })
})
it('reuploads unconfirmed photos in order with the original operation', () => {
  const state = empty()
  const photo: Message = { ...first, sent: true, attachments: ['photo'] }
  const later = { ...first, id: 'later' }
  state.messages.push(photo, later)
  settle(state, { type: 'receipt.error', code: 'unknown', operationId: first.id })
  expect(photo.attachments).toBeUndefined()
  expect(heads(state.messages)).toEqual([photo])
  expect(command(photo).operationId).toBe(first.id)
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

it('keeps valid files and reports each rejected selection by name', () => {
  const file = {name:'项目.yaml', file:'1', extension:'yaml', size:5}
  const {photos,errors} = selectFiles(Array(11).fill(file), [
    {...file,name:'空',size:0}, {...file,name:'大',size:33554433}, file, {...file,name:'多'},
  ],()=>{})
  expect(photos).toHaveLength(12)
  expect(errors).toEqual(['空 · 文件为空','大 · 超过 32 MB','多 · 最多选择 12 个附件'])
})

it('queues the retry after the active turn no longer accepts steering', () => {
  const state=empty()
  const message:Message={...next,sent:true,mode:'steer'}
  state.messages.push(message)
  settle(state,{type:'receipt',operationId:message.id,digest:'r',recordedAt:1,result:{status:'rejected',reason:'steer-unavailable'}})
  expect(message.failure).toContain('重新发送将排队')
  expect(message.retryQueued).toBe(true)
  expect(command(message).body).toMatchObject({mode:'queue'})
})
