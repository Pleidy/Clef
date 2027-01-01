import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { quotaWarning, allQuotas, QuotaButton, QuotaDetails, watchQuota } from '../src/Quota'

vi.mock('../src/Avatar',()=>({Avatar:()=>null}))
vi.mock('react-native',()=>({
  View:({children})=>createElement('div',null,children),
  Text:({children})=>createElement('span',null,children),
  DynamicColorIOS:({light})=>light,useWindowDimensions:()=>({width:390,height:844}),
}))
vi.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({top:47,bottom:34,left:0,right:0})}))
vi.mock('../src/ui',()=>({s:{},Tap:({children,accessibilityLabel})=>createElement('button',{'aria-label':accessibilityLabel},children)}))
afterEach(()=>vi.useRealTimers())
const first={window:'5h',remaining:68,resetsAt:11000,validUntil:11000}
const second={window:'weekly',remaining:42,resetsAt:null,validUntil:15000}
const selection={routeId:'custom',serviceId:'one',model:'same'}

it('warns only below 20 percent or with a fresh abnormal signal on the selected route',()=>{
  const status={generated:10000,observed:10000,products:[{id:'claude_code',signal:'elevated'}]}
  const low={...second,remaining:19}
  expect(quotaWarning([first,low],'codex',status,10000)).toBe('本周额度剩余 19%')
  expect(quotaWarning([{...low,remaining:20}],'codex',status,10000)).toBeUndefined()
  expect(quotaWarning([low],'codex',status,16000)).toBeUndefined()
  expect(quotaWarning([first],'claude',status,10000)).toContain('ModelDial')
  expect(quotaWarning([],'claude',{...status,stale:true},10000)).toBeUndefined()
})

it('ignores delayed quota results for the previous service and expires each window independently',async()=>{
  vi.useFakeTimers()
  vi.setSystemTime(10000)
  const pending=Promise.withResolvers()
  const client={tool:vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue([first,second])}
  const show=vi.fn()
  const previous=watchQuota(client,selection,show)
  previous()
  const stop=watchQuota(client,{...selection,serviceId:'two'},show)
  expect(client.tool).toHaveBeenLastCalledWith({kind:'quota',...selection,serviceId:'two'})
  await vi.advanceTimersByTimeAsync(0)
  pending.resolve([{...first,remaining:98}])
  await vi.advanceTimersByTimeAsync(0)
  expect(show.mock.calls).toEqual([[[first,second]]])
  await vi.advanceTimersByTimeAsync(1000)
  expect(show).toHaveBeenLastCalledWith([second])
  await vi.advanceTimersByTimeAsync(4000)
  expect(show).toHaveBeenLastCalledWith([])
  stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('hides failed or malformed replies and refreshes without overlapping requests',async()=>{
  vi.useFakeTimers()
  const client={tool:vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce([{...first,remaining:102}])}
  const show=vi.fn()
  const stop=watchQuota(client,selection,show)
  await vi.advanceTimersByTimeAsync(30001)
  expect(show.mock.calls).toEqual([[[]],[[]]])
  stop()
})

it('shows one ring for the selected window and only the reported reset times in details',()=>{
  const props={name:'Codex',rows:[first,second]}
  const button=renderToStaticMarkup(createElement(QuotaButton,props))
  expect(button).toContain('68%')
  expect(button).not.toContain('42%')
  const detail=renderToStaticMarkup(createElement(QuotaDetails,props))
  expect(detail).toContain('Codex · 剩余额度')
  expect(detail).toContain('5 小时')
  expect(detail).toContain('本周')
  expect(detail).toContain('42%')
  expect(detail.match(/重置/g)).toHaveLength(1)
  expect(renderToStaticMarkup(createElement(QuotaButton,{...props,rows:[{...second,remaining:0}]}))).toContain('本周剩余 0%')
})

it('queries each published binding once and merges shared Antigravity quota windows',async()=>{
  const routes=[{id:'codex',driver:'codex'},{id:'agy',driver:'agy',models:[{id:'gemini-pro'},{id:'gemini-flash'},{id:'claude'}]},
    {id:'custom',driver:'codex',models:[{id:'same',serviceId:'one'},{id:'same',serviceId:'two'}]}]
  const tool=vi.fn(async ({routeId,model})=>[{...first,family:routeId==='agy'?(model==='claude'?'Claude/GPT':'Gemini'):'codex',window:routeId==='agy'?'pool':'5h',validUntil:Date.now()+60000}])
  const cards=await allQuotas({tool,local:{catalog:{routes,profiles:[selection]}}})
  expect(tool).toHaveBeenCalledTimes(6)
  expect(tool).toHaveBeenCalledWith({kind:'quota',...selection})
  expect(tool).toHaveBeenCalledWith({kind:'quota',...selection,serviceId:'two'})
  expect(cards).toHaveLength(5)
  expect(cards.filter(c=>c.driver==='agy').map(c=>c.rows.length)).toEqual([1,1])
})
