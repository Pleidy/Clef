import { expect, it } from 'vitest'
import { clampRight, clampSide } from '../src/renderer/layout'
import { looksLikeMarkdown } from '../src/renderer/prompt'

it('recognizes structured prompts without formatting everyday messages', () => {
  for (const text of ['# Title', '## 计划', '```ts\nrun()\n```', '- a\n- b', '1. a\n2. b', 'A\n**B**', 'Use\n`file`'])
    expect(looksLikeMarkdown(text)).toBe(true)
  for (const text of ['#123', 'a\nb', '- one', '1. one', 'hi **there**', 'use `file`', 'a\n**b'])
    expect(looksLikeMarkdown(text)).toBe(false)
})

it('bounds the rail and reserves the center when sizing the inspector', () => {
  expect([100, 255, 500].map(clampSide)).toEqual([200, 255, 420])
  expect(clampRight(200, 1440, 255)).toBe(260)
  expect(clampRight(900, 1600, 255)).toBe(760)
  expect(clampRight(900, 1151, 0)).toBe(690)
  expect(clampRight(760, 1100, 420)).toBe(300)
  expect(clampRight(304, 1440, 255)).toBe(304)
})
