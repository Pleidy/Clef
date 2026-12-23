import { it, expect } from 'vitest'
import type { SessionRow } from '../src/ports'
import { summary } from '../src/renderer/language'
import { groups, describe, dispatched, folded, elapsed } from '../src/renderer/process'
import { childPhase } from '../src/renderer/child-model'

const tool = (name:string, value = name, command?:string) => ({ name, value, command, status:'done' })
const bash = (cmd:string) => tool('Bash',cmd,cmd)
it('groups adjacent operations and leaves destructive and publishing actions separate', () => {
  const rows = groups([tool('Read','src/store.py'), tool('Read','main.py'),bash('rg name'),tool('Grep','key'),
    bash('pnpm test'),bash('pnpm test'),bash('git commit'),bash('git push'),bash('rm output'),bash('npm publish'),
    tool('Edit','store.py'),tool('Write','doc.md')])
  expect(rows.map(r=>r.length)).toEqual([2,2,2,1,1,1,1,2])
  expect(describe(rows[0])).toMatchObject({label:'查看了 2 个文件',examples:'store.py、main.py'})
  expect(describe(rows[1]).label).toBe('搜索了 2 次')
  expect(describe(rows[2])).toMatchObject({label:'运行了',examples:'pnpm test',repeat:2})
  expect(describe(rows[7]).label).toBe('修改了 2 个文件')
  expect(describe([tool('mcp__ssh__run'),tool('mcp__ssh__run')])).toMatchObject({label:'使用了 ssh · run', repeat:2})
  expect(describe([tool('new_tool')]).label).toBe('new_tool')
})
it('folds only completed action runs without a visible selection',()=>{
  expect(elapsed(400000)).toBe('6 分 40 秒')
  expect(folded(28,false,false,false)).toBe(true)
  expect(folded(0,false,false,false)).toBe(false)
  expect(folded(2,true,false,false)).toBe(false)
  expect(folded(2,false,true,false)).toBe(false)
  expect(folded(2,false,false,true)).toBe(false)
})
it('only links dispatch receipts with matching child IDs',()=>{
  const rows = [{session:'a'},{session:'ab'}] as SessionRow[]
  for (const call of [tool('mcp__clef__agent_batch'),bash('clef agent_run --input x'),tool('agent_review'),tool('agent_start')]) {
    expect(dispatched({...call, output:'session=ab'},rows)).toEqual([rows[1]])
    expect(dispatched({...call, output:'started=[{"session":"ab","title":"a"}]'},rows)).toEqual([rows[1]])
    expect(dispatched({...call, output:'session=abc'},rows)).toEqual([])
  }
  expect(dispatched({...bash('echo a'),output:'a'},rows)).toEqual([])
})
it('separates interrupted rows from attention and cleans summaries',()=>{
  for (const state of ['unknown','stopped','failed']) expect(childPhase({state,pending:1} as SessionRow)).toBe('failed')
  expect(summary('### **检查**\n| 文件 | 结果 |\n| --- | --- |\n```ts\nmain\n```')).toBe('检查 文件 结果 main')
  expect(summary('provider-unavailable')).toContain('执行端无法启动')
})

it('describes the active operation until it completes', () => {
  for (const [action,label] of [[bash('pnpm test search'),'正在运行'], [tool('Read','src/a.ts'),'正在查看'],
    [tool('Edit','b.ts'),'正在修改'], [tool('Grep','query'),'正在搜索']] as const) {
    expect(describe([{...action,status:'running'}]).label).toBe(label)
    expect(describe([action]).label).not.toContain('正在')
  }
  expect(describe([bash('pnpm test'),{...bash('pnpm lint'),status:'running'}])).toMatchObject({label:'正在运行',examples:'pnpm lint'})
})
