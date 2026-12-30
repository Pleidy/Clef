import { expect, it } from 'vitest'
import { liveCapacity, liveGrid, liveText } from '../src/renderer/home/live-layout'

it('shares one row equally and scrolls beyond the fourth column regardless of height', () => {
  for (const height of [524, 814]) {
    for (const [width, columns] of [[440,1],[560,2],[840,3],[1120,4],[1900,4]]) {
      expect(liveCapacity(width,height)).toEqual({columns,capacity:columns})
      for (let n=1;n<=6;n++) expect(liveGrid(n,columns)).toEqual({columns:Math.min(n,columns),rows:1,tall:0,span:1})
    }
  }
})

it('uses the visible column count and compact column width for text size', () => {
  expect([1,2,3,4].map(n => liveText(n,400))).toEqual([14,13,12,11])
  expect(liveText(4,280)).toBe(10.5)
})
