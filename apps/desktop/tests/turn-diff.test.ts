import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionTurn, TurnChanges } from '@clef/contracts'
import { TurnDiff } from '../src/renderer/turn-cards'

afterEach(() => vi.unstubAllGlobals())

function render(files: TurnChanges['files'], expanded = false) {
  vi.stubGlobal('document', { documentElement: { lang: 'zh-CN' } })
  return renderToStaticMarkup(createElement(TurnDiff, {
    turn: { turnId: 't', sessionId: 's' } as SessionTurn, onLink: vi.fn(), undo: vi.fn(), review: vi.fn(),
    workspace: '/workspace', files, visible: true, expanded,
  }))
}
const file = (index: number, possible?: true) => ({ path: 'src/name-' + index + '.ts', additions: 2, deletions: 1, possible })

it.each([true, undefined] as const)('shows three files and full totals even when all files are uncertain (%s)', possible => {
  const files = Array.from({ length: 42 }, (_, i) => file(i, possible))
  const html = render(files)
  expect(html.match(/class="cf-name"/g)).toHaveLength(3)
  expect(html).toContain('42 个文件')
  expect(html).toContain('+84')
  expect(html).toContain('−42')
  expect(html).toContain('再显示 39 个')
  expect(html).toContain('查看更改')
  expect(html).toContain('撤销')
  expect(html.includes('默认不撤销')).toBe(!!possible)
  expect(html).not.toContain('name-3.ts')
})

it('groups confirmed files first, shares the three slots and leaves the full panel unrestricted', () => {
  const files = [file(1,true), file(2), file(3,true), file(4), file(5,true)]
  const html = render(files)
  expect(html).toMatch(/确定属于本轮.*name-2\.ts.*name-4\.ts.*可能混入.*name-1\.ts.*再显示 2 个/s)
  expect(html).not.toContain('name-3.ts')
  expect(render(files, true).match(/class="cf-name"/g)).toHaveLength(5)
  expect(render(files.slice(0, 3))).not.toContain('再显示')
})
