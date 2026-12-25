import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { cleanSummary, usageSummary } from '../src/renderer/home/usage-summary'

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
it('strips Markdown from delivery summaries', () => {
  expect(cleanSummary('## **完成**\n- [修改](file:///src) `app_view.ts`')).toBe('完成 修改 app_view.ts')
})

it('keeps engine status, counts, settings and Clef usage visible without local statistics',async()=>{
  vi.stubGlobal('window',{clef:{}})
  vi.stubGlobal('__PRODUCT_NAME__','Clef')
  try {
    const {TrayMenu}=await import('../src/renderer/onboarding')
    const {default:HomePanel}=await import('../src/renderer/home-panel')
    const tray=renderToStaticMarkup(createElement(TrayMenu,{online:true,counts:{running:3,needsYou:1}}))
    for(const label of ['本机引擎已连接','进行中','需要你','设置'])expect(tray).toContain(label)
    expect(tray).not.toContain('tok/s')
    const home=renderToStaticMarkup(createElement(HomePanel,{
      visible:true,records:[],notices:[],navigate:vi.fn(),needs:undefined!,tree:undefined!,
    }))
    expect(home).toContain('Clef 用量')
    expect(home).toContain('执行统计')
    expect(home).not.toMatch(/配额窗口|含本机记录|<small>Clef<\/small>/)
  } finally {vi.unstubAllGlobals()}
})
