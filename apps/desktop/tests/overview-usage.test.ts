import { expect, it } from 'vitest'
import { quotaPercent } from '../src/metric-sources'
import { cleanSummary, quotaSummary, resetLabel, usageSummary, windowLabel } from '../src/renderer/home/usage-summary'

const now = new Date(2026, 11, 15, 18)
const yesterday = new Date(2026, 11, 14).getTime()
const rows = [
  { turnId: '0', updatedAt: now.getTime(), state: 'completed' as const },
  { turnId: '1', updatedAt: yesterday, state: 'completed' as const },
  { turnId: '2', updatedAt: now.getTime(), state: 'failed' as const }
]
const codex = {
  turnId: '0', routeId: 'codex', updatedAt: null, durationMs: 42000, input: 100, output: 12,
  cacheRead: 85, reasoning: 7, estimatedUsd: null, billedUsd: null
}
const turns = [
  codex,
  { ...codex, turnId: '1', routeId: 'claude', updatedAt: yesterday, input: 280, output: 20, durationMs: 60000, billedUsd: 1, estimatedUsd: 2 },
  { ...codex, turnId: '2', input: 80, output: 8, cacheRead: null, reasoning: null, durationMs: null, estimatedUsd: 0.5 }
]

it('uses row timestamps for today and counts cache reads only within input', () => {
  expect(usageSummary(rows, turns, true, now)).toEqual({
    completed: 1, failed: 1, successRate: 50, durationMs: 42000, avgDurationMs: 42000,
    tokens: 200, todayTokens: 200, totalTokens: 500, count: 2, coverage: 2, cost: 0.5,
    input: 180, output: 20, cacheRead: 85, cacheCoverage: 1, freshInput: 95, cacheHitRate: 47, reasoning: 7,
    providers: [{ id: 'codex', tokens: 200, share: 100 }]
  })
})
it('ranks routes by all-time consumption and uses billed cost before estimates', () => {
  expect(usageSummary(rows, turns, false, now)).toMatchObject({
    completed: 2, failed: 1, successRate: 67, durationMs: 102000, avgDurationMs: 51000, reasoning: 14,
    tokens: 500, todayTokens: 200, totalTokens: 500, cost: 1.5,
    providers: [{ id: 'claude', tokens: 300, share: 60 }, { id: 'codex', tokens: 200, share: 40 }]
  })
})
it('keeps unreported telemetry distinct from zero', () => {
  expect(usageSummary([], [{ ...codex, input: null, output: null, cacheRead: null, reasoning: null, durationMs: null }], false, now))
    .toMatchObject({ successRate: null, cacheHitRate: null, reasoning: null, avgDurationMs: null, coverage: 0, cost: null, providers: [] })
})
it('keeps unknown quota and reset values distinct from full availability', () => {
  expect(quotaSummary({ usedPercent: null, resetsAt: null }, 0)).toEqual({ remaining: null, minutes: null })
  expect(quotaSummary({ usedPercent: 76, resetsAt: 90000 }, 0)).toEqual({ remaining: 24, minutes: 2 })
})
it('shows complementary quota values with at most one decimal place',()=>{
  for(const [raw,used,remaining] of [[64.89164233,64.9,35.1],[99.62648333,99.6,0.4],[28,28,72],[0,0,100],[100,100,0],[1.25,1.3,98.7]]){
    expect(quotaPercent(raw,'used')).toBe(used)
    expect(quotaSummary({usedPercent:raw,resetsAt:null},0).remaining).toBe(remaining)
  }
})
it('labels quota windows and reset times in both languages', () => {
  const zh = (cn: string) => cn
  const en = (_: string, english: string) => english
  expect(windowLabel('weekly', zh)).toBe('周额度')
  expect(windowLabel('5h', zh)).toBe('5h 窗口')
  expect(windowLabel('daily', zh)).toBe('daily')
  expect(windowLabel('weekly', en)).toBe('Weekly')
  expect(windowLabel('5h', en)).toBe('5h window')
  expect(resetLabel(null, zh)).toBeNull()
  expect(resetLabel(45, zh)).toBe('45m 后重置')
  expect(resetLabel(120, zh)).toBe('2h 后重置')
  expect(resetLabel(125, en)).toBe('2h 5m reset')
  expect(resetLabel(159 * 60, zh)).toBe('6天15时后重置')
  expect(resetLabel(159 * 60, en)).toBe('6d 15h reset')
})
it('strips Markdown from delivery summaries', () => {
  expect(cleanSummary('## **完成**\n- [修改](file:///src) `app_view.ts`')).toBe('完成 修改 app_view.ts')
})
