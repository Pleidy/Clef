import { it, expect } from 'vitest'
import { markedText } from '../src/renderer/approval-marks'
import { matches } from '../src/renderer/reading'
import { reviewPrompt, staleNotes, type Note } from '../src/renderer/review-notes'

it('quotes the original side and marks changed lines without retargeting', () => {
  const note: Note = { turn:'t', path:'a.ts', number:4, side:'before', code:'old', text:'保留' }
  const after: Note = { ...note, side:'after', code:'new', text:'修改' }
  const notes = [note, after]
  const stale = staleNotes(notes, 't', [{path:'a.ts'}], ['@@ -4 +4 @@\n-old\n+other'])
  expect(stale).toEqual([after])
  expect(reviewPrompt(notes, stale)).toBe('1. a.ts:4 · 修改前\n> old\n保留\n\n2. a.ts:4 · 修改后 · 原行已变动\n> new\n修改')
})

it('counts repeated matches across prompts, responses and folded actions', () => {
  const items = ['first','last'].map(key => ({key, content:null, height:100, questions:[key], search:()=>['test TEST']}))
  expect(matches(items, 'test', new Map([['first',['pnpm test']]])).map(hit=>hit.key))
    .toEqual(['first','first','first','last','last'])
  expect(matches(items, 'last')).toEqual([{key:'last',occurrence:0}])
})

it('identifies hidden characters without changing the original command or flagging emoji', () => {
  const command = 'cat pаth/\u200bfile\u00a0\u202e'
  const parts = markedText(command)
  expect(parts.map(p => p.text).join('')).toBe(command)
  expect(parts.filter(p => p.label).map(p => p.label!.slice(-4))).toEqual(['0430','200B','00A0','202E'])
  expect(markedText('打开 日本語/資料 👩🏽‍💻 👨‍👩‍👧‍👦')).toEqual([])
  expect(markedText('文件　目录 あ　カ 한　글')).toEqual([])
  expect(markedText('目录　file').find(p => p.label)?.label).toContain('U+3000')
})
