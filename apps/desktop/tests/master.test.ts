import { expect, it } from 'vitest'
import type { UsageReport } from '@clef/contracts'
import type { SessionRow } from '../src/ports'
import type { TreeRun } from '../src/renderer/model'
import { dependencies, runNeeds, runUsage } from '../src/renderer/master-run'

const docs: SessionRow = {
  run: 'export', session: 'docs', taskId: 'write', title: '更新文档', provider: 'codex', state: 'completed',
  attempt: 'a', turnId: 't', origin: 'delegated', projectId: '/atlas', pending: 1, checkpoint: 'committed', merge: 'ready'
}
const check: SessionRow = { ...docs, session: 'date', taskId: 'check', turnId: 'd', state: 'waiting', merge: 'unavailable' }
const run: TreeRun = { run: 'export', number: '03', masterSessionId: 'atlas', rows: [docs, check], total: 2, completed: 1 }

it('resolves prerequisites by task ID independently of roster order and counts completed parents', () => {
  const regression: SessionRow = { ...check, session: 'e2e', taskId: 'test', state: 'queued', dependsOn: ['write', 'check'] }
  const graph = dependencies([regression, check, docs])
  expect(graph[0]).toMatchObject({ level: 1, done: 1, before: [docs, check] })
  expect(graph.slice(1).map(node => node.level)).toEqual([0, 0])
})

it('keeps requests separate from pending merges and excludes a reused worktree in history', () => {
  const { requests, merges } = runNeeds(run, [])
  expect(requests.map(n => n.row)).toEqual([check])
  expect(merges.map(n => n.row)).toEqual([docs])
  expect(runNeeds({ ...run, rows: [{ ...docs, reused: true }] }, []).merges).toEqual([])
})

it('only charges turns belonging to the selected Run and its child sessions', () => {
  const turn: UsageReport['turns'][number] = {
    runId: run.run, sessionId: docs.session, attemptId: 'a', turnId: 't', routeId: 'codex', taskId: 'write',
    source: 'codex', archived: false, input: 300, output: 40, cacheRead: null, cacheWrite: null, reasoning: null,
    durationMs: null, estimatedUsd: null, billedUsd: null, updatedAt: null, contextUsed: null, contextLimit: null, stopCause: null
  }
  const usage = runUsage(run, [turn, { ...turn, sessionId: 'atlas' }, { ...turn, runId: 'older' }, { ...turn, sessionId: 'date' }])
  expect(usage.bySession.get('docs')).toBe(340)
  expect(usage.byProvider.get('codex')).toBe(680)
  expect(usage.total).toBe('680 tokens')
})
