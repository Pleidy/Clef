import { expect, it } from 'vitest'
import { selectQuota } from './index.ts'

const now=1_800_000_000_000
const sample={routeId:'codex',family:'codex',window:'weekly',resetsAt:now+100000,usedPercent:58,updatedAt:now}

it('prefers the selected model, orders windows and never returns private source details',()=>{
  const rows=[sample,{...sample,window:'5h',usedPercent:32},{...sample,window:'5h',family:'other',usedPercent:95},
    {...sample,routeId:'other',usedPercent:100},{...sample,window:'5h',usedPercent:77,updatedAt:now-1}]
  expect(selectQuota(rows,'codex','chosen',now)).toEqual([
    {window:'5h',remaining:68,resetsAt:sample.resetsAt,validUntil:sample.resetsAt},
    {window:'weekly',remaining:42,resetsAt:sample.resetsAt,validUntil:sample.resetsAt},
  ])
  expect(selectQuota(rows,'codex','other',now)[0].remaining).toBe(5)
  expect(selectQuota(rows,'missing','chosen',now)).toEqual([])
})

it('selects the correct shared pool and rejects stale, invalid or ambiguous windows',()=>{
  const rows=[{...sample,routeId:'agy',family:'Claude/GPT',window:'pool',resetsAt:null,usedPercent:100},
    {...sample,routeId:'agy',family:'Gemini',window:'pool',usedPercent:0}]
  expect(selectQuota(rows,'agy','claude-sonnet',now)).toEqual([
    {window:'pool',remaining:0,resetsAt:null,validUntil:now+86400000}])
  expect(selectQuota(rows,'agy','gemini-pro',now)[0].remaining).toBe(100)
  expect(selectQuota(rows,'agy','gemini-pro',now,'agy',true)[0].family).toBe('Gemini')
  expect(selectQuota(rows,'agy',undefined,now)).toEqual([])
  for(const invalid of [{usedPercent:null},{usedPercent:-1},{usedPercent:110},{updatedAt:now-86400000},
    {resetsAt:now},{family:'some-other-model'}])
    expect(selectQuota([{...sample,...invalid}],'codex','chosen',now)).toEqual([])
})
