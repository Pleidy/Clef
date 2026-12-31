import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { Task } from '../src/Session'
import { Timeline } from '../src/timeline'

// React Native reads the client snapshot. Provide the same value for static rendering.
vi.mock('react',async load=>{
  const react=await load()
  return {...react,useSyncExternalStore:(subscribe,get)=>react.useSyncExternalStore(subscribe,get,get)}
})
vi.mock('react-native',()=>({
  useWindowDimensions:()=>({width:390}),
  DynamicColorIOS:({light})=>light,
  View:({children})=>createElement('div',null,children),
  Text:({children})=>createElement('span',null,children),
  Pressable:({children})=>createElement('button',null,children),
}))
vi.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({left:0,right:0})}))
vi.mock('../src/TurnTasks',()=>({useTurnTasks:()=>({})}))
vi.mock('../src/Reader',()=>({Reader:({children})=>children,
  useDisclosure:()=>[false,vi.fn()],useRound:()=>({expanded:true}),useReadingModal:vi.fn()}))
vi.mock('../src/Avatar',()=>({Avatar:()=>null}))
vi.mock('../src/Activity',()=>({Attachments:()=>null}))
vi.mock('../src/Outgoing',()=>({Outgoing:()=>null}))
vi.mock('../src/Acknowledgement',()=>({Acknowledgement:()=>'已了解'}))
vi.mock('../src/MessageTools',()=>({Turn:({children})=>children,Prompt:({text})=>text,
  Entry:({label})=>label,ReplyBody:({header,children,footer})=>createElement('div',null,header,children,footer),ReplyFooter:()=>null,Failure:({text,children})=>createElement('div',null,text,children)}))
vi.mock('../src/Markdown',()=>({Response:({text})=>text}))
vi.mock('../src/ui',()=>({Button:({title})=>title,Icon:()=>null,s:{}}))
vi.mock('../src/attachments',()=>({}))
vi.mock('../src/FileChanges',()=>({}))
vi.mock('../src/Checklist',()=>({}))
vi.mock('../src/Pictures',()=>({}))
vi.mock('../src/Sheet',()=>({}))
vi.mock('../src/Steps',()=>({}))
vi.mock('../src/Motion',()=>({}))
vi.mock('../src/client',()=>({}))
vi.mock('../src/Decide',()=>({}))
vi.mock('../src/ChatPreview',()=>({}))

function chat({state='succeeded',canDecide=true,currentTurn='t',files=36}={}) {
  const h=new Timeline('host','s')
  const session={session:'s',currentTurn,state}
  h.rows.set('t',{kind:'state',id:'t',text:'执行',state})
  h.rows.set('check/t',{kind:'check',id:'check/t',state:'failed',text:'检查失败'})
  h.rows.set('outcome/t',state==='failed' ? {kind:'error',id:'outcome/t',text:'本轮失败'} :
    {kind:'result',id:'outcome/t',state:'completion',text:'已完成打包'})
  h.activity.set('t',{fileCount:files,steps:[],assets:[]})
  const client={timeline:h,inputs:()=>undefined,online:true,enhanced:true,canDecide,
    local:{messages:[],prompts:{}},summary:{sessions:[session],decisions:[]}}
  return renderToStaticMarkup(createElement(Task,{client,session,tasks:[]}))
}

it('keeps a completed reply and its files free of diagnostic warnings and acknowledgement buttons',()=>{
  const html=chat()
  expect(html).toContain('已完成打包')
  expect(html).toContain('已修改 36 个文件')
  expect(html).not.toMatch(/检查失败|已了解|重试任务/)
  expect(chat({files:0})).toContain('查看执行记录')
})

it('offers a retry only for the current failed turn on a controlling phone',()=>{
  expect(chat({state:'failed'})).toContain('重试任务')
  expect(chat({state:'failed',canDecide:false})).not.toContain('重试任务')
  expect(chat({state:'failed',currentTurn:'next'})).not.toMatch(/重试任务|本轮失败/)
})
