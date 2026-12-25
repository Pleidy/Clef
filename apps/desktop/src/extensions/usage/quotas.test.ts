import { expect, it } from 'vitest'
import { quotaPercent } from './metric-sources'
import { quotaSummary, resetLabel, windowLabel } from './quotas'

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
