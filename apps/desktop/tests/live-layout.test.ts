import { expect, it } from 'vitest'
import { liveCapacity, liveGrid, liveText } from '../src/renderer/home/live-layout'

it('fills the page with one to eight sessions, giving the leading panes the spare cells', () => {
  const { columns, capacity } = liveCapacity(1185, 814)
  expect(capacity).toBe(8)
  expect(Array.from({ length: capacity }, (_, i) => liveGrid(i + 1, columns))).toEqual([
    ...[1, 2, 3, 4].map(n => ({ columns: n, rows: 1, tall: 0, span: 1 })),
    { columns: 4, rows: 2, tall: 1, span: 2 },
    { columns: 4, rows: 2, tall: 2, span: 1 },
    { columns: 4, rows: 2, tall: 1, span: 1 },
    { columns: 4, rows: 2, tall: 0, span: 1 }
  ])
})

it('repacks narrow, short and partial pages without leaving holes or exceeding eight panes', () => {
  for (const width of [440, 560, 840, 1120, 1900]) for (const height of [524, 814]) {
    const { columns, capacity } = liveCapacity(width, height)
    expect(width / columns).toBeGreaterThanOrEqual(280)
    expect(capacity).toBeLessThanOrEqual(8)
    for (let count = 1; count <= capacity; count++) {
      const grid = liveGrid(count, columns)
      expect(height / grid.rows).toBeGreaterThanOrEqual(300)
      expect(grid.tall * 2 * grid.span + count - grid.tall).toBe(grid.columns * grid.rows)
    }
  }
})

it('uses the visible column count and compact column width for text size', () => {
  expect([1,2,3,4].map(n => liveText(n,400))).toEqual([14,13,12,11])
  expect(liveText(4,280)).toBe(10.5)
})
