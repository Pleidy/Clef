import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { type DesktopNotice } from '@clef/contracts'
import type { SessionRow } from '../src/ports'
import { childPhase } from '../src/renderer/child-model'
import { executionCounts, ExternalOverview } from '../src/renderer/external-overview'
import type { ListItem } from '../src/renderer/ui'

vi.mock('../src/renderer/ui', () => ({
  Virtual: ({ items }: { items: ListItem[] }) => items.map(item => createElement(Fragment, { key: item.key }, item.content)),
}))

const row: SessionRow = {
  session: 'one', run: 'batch', attempt: 'a', turnId: 't', title: '构建', origin: 'delegated', projectId: '/project',
  state: 'failed', provider: 'codex', pending: 0, checkpoint: 'none', merge: 'unavailable',
}

it('counts execution independently of acknowledged failures, failed checks and pending merges', () => {
  expect(childPhase(row)).toBe('failed')
  const reviewed = { ...row, state: 'completed', checks: 'failed', merge: 'ready', pending: 1 } as const
  expect(childPhase(reviewed)).toBe('completed')
  expect(childPhase({ ...reviewed, state: 'waiting' })).toBe('waiting')
  expect(executionCounts([
    row, reviewed,
    { ...row, state: 'waiting', pending: 1 }, { ...row, state: 'queued' }, { ...row, state: 'starting' },
    { ...row, state: 'responding' }, { ...row, state: 'running' }, { ...row, state: 'stopped' }, { ...row, state: 'unknown' },
  ])).toEqual({ running: 4, waiting: 1, completed: 1, failed: 1, stopped: 2 })
})

it('orders cards newest first, shows pending approvals and leaves unread file counts unknown', () => {
  const rows: SessionRow[] = [
    { ...row, startedAt: 1, checkpoint: 'committed', failure: '构建失败' },
    { ...row, session: 'two', turnId: 'next', title: '发布', startedAt: 2, state: 'waiting', pending: 1 },
  ]
  const key = { requestId: 'approval', attemptId: 'a', revision: 1 }
  const notice: DesktopNotice = {
    turnId: 'next', title: '发布', project: '/project',
    delivery: { runId: 'batch', resultId: 'r', seq: 1, summary: '', ref: 'ref', payload: { kind: 'escalation', decision: key } },
    decision: { ...key, turnId: 'next', requestedAt: 2, risk: 'normal', impact: '', state: { status: 'pending' },
      prompt: { kind: 'approval', text: '确认发布', sessionApproval: false } },
  }
  vi.stubGlobal('document', { documentElement: { lang: 'zh-CN' } })
  try {
    const html = renderToStaticMarkup(createElement(ExternalOverview, { rows, notices: [notice], visible: true, navigate: vi.fn() }))
    expect(html).toContain('总计 2')
    expect(html).toContain('待审批 · 确认发布')
    expect(html).toContain('构建失败')
    expect(html.indexOf('发布')).toBeLessThan(html.indexOf('构建'))
    expect(html).toContain('当前轮文件变更 —')
  } finally { vi.unstubAllGlobals() }
})
