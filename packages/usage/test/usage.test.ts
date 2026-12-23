import { UsageReport } from '@clef/contracts'
import { expect, it } from 'vitest'
import { agyQuota, displayUsage, stopCause, turnUsage, usageReport, type UsageTurn } from '../src/index.ts'

it('subtracts replayed totals, counts cache and retries once, and keeps missing costs unknown', () => {
  const meter = turnUsage(() => 300)
  const tokens = (n: number) => ({ inputTokens: n, outputTokens: n / 10, cachedInputTokens: n / 2 })
  const observe = (n: number) => meter.observe({ method: 'thread/tokenUsage/updated',
    params: { tokenUsage: { total: tokens(n), last: tokens(20), modelContextWindow: 1000 } } })
  observe(80)
  meter.observe({ method: 'turn/started', params: { turn: { id: 't2' } } })
  observe(100)
  observe(120)
  observe(120)
  meter.observe({ method: 'account/rateLimits/updated', params: { rateLimits: {
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 2 },
  } } })
  meter.observe({ method: 'error', params: { error: { codexErrorInfo: 'usageLimitExceeded' } } })
  const first: UsageTurn = { taskId: 'task', runId: 'run', sessionId: 's', routeId: 'codex', attemptId: 'a',
    turnId: '1', startedAt: 10, endedAt: 20, archived: true, usage: meter.read() }
  const retry = { ...first, attemptId: 'b', archived: false, turnId: '2' }
  const claude = turnUsage(() => 500)
  claude.observe({ type: 'assistant', message: { usage: { input_tokens: 3, cache_read_input_tokens: 8 } } })
  claude.observe({ type: 'result', usage: {
    input_tokens: 4, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, output_tokens: 1,
  }, modelUsage: { x: { contextWindow: 400 } }, total_cost_usd: 0.03 })
  claude.observe({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.25, resetsAt: 3 } } } })
  const child = { ...retry, routeId: 'claude', sessionId: 'child', parentSessionId: 's', attemptId: 'c', turnId: '3', usage: claude.read() }
  const report = UsageReport.parse(usageReport([first, retry, child, retry], 2200))
  expect(report.totals).toEqual({ input: 91, output: 9, cacheRead: 45, cacheWrite: 2, reasoning: null,
    durationMs: 30, estimatedUsd: 0.03, billedUsd: null })
  expect(report.coverage).toEqual({ input: 3, output: 3, cacheRead: 3, cacheWrite: 1, reasoning: 0,
    durationMs: 3, estimatedUsd: 1, billedUsd: 0 })
  expect(report.turns[0]).toMatchObject({ stopCause: 'quota', source: 'codex.tokenUsage', updatedAt: 300, contextUsed: 20, contextLimit: 1000 })
  expect(report.turns[2]).toMatchObject({ estimatedUsd: 0.03, billedUsd: null, source: 'claude.result', contextUsed: 11, contextLimit: 400 })
  expect(report.quotas).toMatchObject([{ window: '5h', stale: true, remainingMs: 0 }, { window: 'weekly', usedPercent: 25, remainingMs: 800 }])
  expect(displayUsage(report.totals.billedUsd)).toBe('未知')
  expect(displayUsage(0)).toBe('0')
  expect(stopCause('token_expired')).toBe('auth')
  expect(stopCause(undefined, 429)).toBe('rateLimit')
  expect(agyQuota('model\tweekly\t90%\t2027-01-01T00:00:00Z', 300)).toMatchObject([{ usedPercent: 10, updatedAt: 300 }])
})

it('reports a bill independently and keeps an unreported turn visible', () => {
  const meter = turnUsage(() => 12)
  meter.observe({ usage: { prompt_tokens: 100, completion_tokens: 33, prompt_tokens_details: { cached_tokens: 40 } }, billed_usd: 0.4 })
  expect(meter.read()).toMatchObject({ billedUsd: 0.4, cacheRead: 40, input: 100 })
  const row = { taskId: 't', runId: 'r', sessionId: 's', routeId: 'api', attemptId: 'a', turnId: '1', archived: false }
  const report = usageReport([row, { ...row, turnId: '2', usage: meter.read() }], 13)
  expect(report.totals).toMatchObject({ input: 100, output: 33, cacheRead: 40, billedUsd: 0.4, estimatedUsd: null })
  expect(report.coverage).toMatchObject({ input: 1, output: 1, cacheRead: 1, billedUsd: 1, estimatedUsd: 0 })
  expect(report.turns[0]).toMatchObject({ input: null, output: null, source: 'unknown', updatedAt: null })
})

it('forecasts only a rising window that will run out before reset', () => {
  const sample = (usedPercent: number, updatedAt: number, resetsAt: number | null) =>
    ({routeId:'code',family:'codex',window:'5h',source:'codex.rateLimits',usedPercent,updatedAt,resetsAt})
  const first = sample(50, 1000, 6000)
  const later = sample(70, 2000, 6000)
  expect(usageReport([],2000,[first,later]).quotas[0].exhaustsAt).toBe(3500)
  for (const series of [[first],[first,sample(55,2000,6000)],[first,sample(80,2000,null)]])
    expect(usageReport([],2000,series).quotas[0].exhaustsAt).toBeUndefined()
  const claude = turnUsage(() => 1000)
  claude.observe({type:'rate_limit_event',rate_limit_info:{status:'rejected',rateLimitType:'five_hour',resetsAt:5}})
  expect(claude.read()).toMatchObject({stopCause:'quota',quotas:[{usedPercent:100,resetsAt:5000}]})
})
