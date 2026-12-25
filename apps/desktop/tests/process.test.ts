import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { recordedTurns } from '@clef/provider-admin/turns'
import { recordedItems } from '../src/renderer/recorded'
import { it, expect, vi } from 'vitest'
import type { SessionRow } from '../src/ports'
import { summary } from '../src/renderer/language'
import { dispatched, finalStart, elapsed, Process, type Part } from '../src/renderer/process'
import { FindText } from '../src/renderer/reading'
import { childPhase } from '../src/renderer/child-model'

const tool = (name:string, value = name, command?:string) => ({ name, value, command, status:'done' })
const bash = (cmd:string) => tool('Bash',cmd,cmd)
it('keeps every paragraph after the last operation and ignores internal steps',()=>{
  const body = (text:string)=>({body:null,text})
  const parts:Part[] = [body('中间说明'),bash('test'),body('结论'),{...tool('plan'),category:'plan'},body('要点'),
    {...tool('update_plan'),category:'internal'}, {...tool('thought'),category:'thinking'}]
  expect(finalStart(parts)).toBe(2)
  expect(finalStart([body('说明'),{...tool('imageGeneration'),category:'image'},body('结果')])).toBe(2)
  expect(finalStart([body('回答')])).toBe(-1)
  expect(finalStart([body('说明'),bash('test')])).toBe(-1)
  expect(finalStart([body('文'.repeat(200)),bash('test'),body('好了')])).toBe(-1)
  expect(finalStart([body('文'.repeat(200)),bash('test'),body('文'.repeat(60))])).toBe(2)
  expect(elapsed(312000)).toBe('5 分 12 秒')
})
it.each([true,false])('keeps thinking with the command and one checklist before the answer (command: %s)',withCommand=>{
  vi.stubGlobal('document',{documentElement:{lang:'zh-CN'}})
  try {
    const thought={...tool('reason','核对结果'),category:'thinking'}
    const result={body:'最终正文',text:'最终正文'}
    const parts=withCommand ? [bash('lint'),thought,result] : [thought,result,thought]
    const html=renderToStaticMarkup(createElement(FindText.Provider,{value:'lint'},
      createElement(Process,{parts,completed:true,answer:true,reveal:true,plan:{steps:[{title:'执行检查',status:'done'}]}})))
    if (withCommand) expect(html).toMatch(/lint.*思考过程 · 核对结果.*执行检查/s)
    expect(html.match(/class="checklist"/g)).toHaveLength(1)
    expect(html).toMatch(/执行检查.*最终正文/s)
  } finally {vi.unstubAllGlobals()}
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

it.each(['running','completed','stopped','failed'] as const)('only collapses normal completion (%s)',state=>{
  vi.stubGlobal('document',{documentElement:{lang:'zh-CN'}})
  try {
    const turns=recordedTurns([{role:'assistant',text:'interim text',commentary:true},
      {role:'assistant',text:'',meta:{tools:[{name:'Read',summary:'file.ts',status:'done'}]}},
      {role:'assistant',text:'final text', state}])
    const [{content}]=recordedItems({id:'s',turns,rows:[],navigate:vi.fn(),open:vi.fn()})
    const html=renderToStaticMarkup(content)
    expect(html.includes('round-summary')).toBe(state==='completed')
    expect(html.includes('interim text')).toBe(state!=='completed')
    expect(html).toContain('final text')
  }finally{vi.unstubAllGlobals()}
})

it.each([undefined,'继续'])('keeps the question visible and waits for its answer before collapsing (%s)',answer=>{
  vi.stubGlobal('document',{documentElement:{lang:'zh-CN'}})
  try {
    const turns=recordedTurns([
      {role:'assistant',text:'',questions:[{title:'是否继续',options:['继续','取消'],answer}]},
      {role:'assistant',text:'',meta:{tools:[{name:'Read',summary:'draft.ts',status:'done'}]}},
      {role:'assistant',text:'已核对草稿。',state:'completed'}
    ])
    const [{content}]=recordedItems({id:'s',turns,rows:[],navigate:vi.fn(),open:vi.fn()})
    const html=renderToStaticMarkup(content)
    expect(html).toContain('是否继续')
    expect(html.includes('round-summary')).toBe(!!answer)
  } finally {vi.unstubAllGlobals()}
})

it('shows one collapsed checklist after a stop, error or missing answer and folds a finished plan',()=>{
  vi.stubGlobal('document',{documentElement:{lang:'zh-CN'}})
  try {
    for(const state of ['stopped','failed','completed'] as const){
      const meta={steps:[{title:'scan',status:'done' as const},{title:'review',status:'in_progress' as const}]}
      const show=(text:string)=>{
        const turns=recordedTurns([{role:'assistant',text:'',meta},{role:'assistant',text:'',meta,state},{role:'assistant',text}])
        const [{content}]=recordedItems({id:'s',turns,rows:[],navigate:vi.fn(),open:vi.fn()})
        return renderToStaticMarkup(content)
      }
      expect(show('').match(/任务清单 · 已完成 1\/2</g)).toHaveLength(1)
      expect(show('result')).toContain(state==='completed'?'round-summary':'任务清单 · 已完成 1/2')
    }
  } finally { vi.unstubAllGlobals() }
})
