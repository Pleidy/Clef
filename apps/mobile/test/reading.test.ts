import { expect, it } from 'vitest'
import type { Tokens } from 'marked'
import { duration, fileLabels, groupFiles, parseMessage, tableWidths } from '../src/reading'

it('collects each turn separately even with interleaved checks, duplicate files and paging', () => {
  const paths = groupFiles([
    { id: 'old', kind: 'file', path: 'earlier' },
    { id: 'turn1', kind: 'state' },
    { id: '1', kind: 'file', path: 'a.ts' },
    { id: '2', kind: 'check' },
    { id: '3', kind: 'file', path: 'a.ts' },
    { id: '4', kind: 'file', path: 'b.ts' },
    { id: 'turn2', kind: 'state' },
    { id: '5', kind: 'file', path: 'a.ts' },
  ])
  expect([...paths.get('')!]).toEqual(['earlier'])
  expect([...paths.get('turn1')!]).toEqual(['a.ts', 'b.ts'])
  expect([...paths.get('turn2')!]).toEqual(['a.ts'])
})

it('binds late checkpoints to their own turns and drops reverted tool evidence', () => {
  const groups = groupFiles([
    { id: 'file/a/0', kind: 'file', path: 'temporary' },
    { id: 'b', kind: 'state' },
    { id: 'file/b/0', kind: 'file', path: 'reverted' },
    { id: 'change/a/0', kind: 'file', path: 'final' },
    { id: 'change/b/empty', kind: 'file' },
    { id: 'file/a/1', kind: 'file', path: 'late' },
  ])
  expect(groups).toEqual(new Map([['a', new Set(['final'])]]))
})

it('keeps the original path for copy and enough context to distinguish identical filenames', () => {
  const root = '/Users/test/Library/Application Support/Clef/worktrees/sample/packages/engine/src/'
  const files = ['ledger.ts', 'projections/index.ts', 'projections/provider.ts', 'projects/index.ts',
    'session-features/index.ts', 'direct/index.ts', 'test/output.test.ts'].map(s => root + s)
  const labels = fileLabels(new Set(files))
  expect(labels.map(r => r.path)).toEqual(files)
  expect(labels.filter(r => r.name === 'index.ts').map(r => r.directory)).toEqual(['projections', 'projects', 'session-features', 'direct'])
  expect(fileLabels(new Set(['src/a.ts']))[0].directory).toBe('src')
  expect(fileLabels(new Set(['a.ts']))[0].directory).toBe('')
})

it('shows duration in readable units', () => {
  expect([0, 60, 1335, 3600, 3661].map(duration)).toEqual(['0 秒', '1 分', '22 分 15 秒', '1 小时', '1 小时 1 分 1 秒'])
})

it('recognizes GFM tables with escaped dividers and preserves table alignment', () => {
  const table = parseMessage('| 文件 | 状态 |\n| --- | ---: |\n| A \\| B | 通过 |')[0] as Tokens.Table
  expect(table.type).toBe('table')
  expect(table.rows[0][0].text).toBe('A | B')
  expect(table.rows[0][1].align).toBe('right')
  expect(tableWidths(table, 340)).toEqual([170, 170])
  table.rows[0][1].text = '很长的文字'.repeat(30)
  expect(tableWidths(table, 280)).toEqual([72, 208])
  expect(tableWidths(table, 160)).toEqual([72, 144])
})

it('keeps code, list nesting, quotations and headings distinct in streamed text', () => {
  const text = '## 标题\n- 列表\n  - 子项\n\n> 引用\n\n```ts\n  const x = 1'
  const tokens = parseMessage(text).filter(t => t.type !== 'space')
  expect(tokens.map(t => t.type)).toEqual(['heading', 'list', 'blockquote', 'code'])
  expect((tokens[1] as Tokens.List).items[0].tokens[1].type).toBe('list')
  expect(tokens.at(-1)).toMatchObject({ lang: 'ts', text: '  const x = 1' })
  expect(parseMessage('正文 | 测试')[0].type).toBe('paragraph')
})
