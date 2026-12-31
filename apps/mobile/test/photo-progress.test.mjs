import { createElement, useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRequire } from 'node:module'
import { afterAll, expect, it, vi } from 'vitest'
import { Outgoing } from '../src/Outgoing'
import { Composer } from '../src/Composer'

const assets=createRequire(import.meta.url)
const icon=assets.resolve('../icon.png')
assets.cache[icon]={loaded:true,exports:1}
afterAll(()=>{delete assets.cache[icon]})
vi.mock('react',async importActual=>({...await importActual(),useEffect:vi.fn(),useSyncExternalStore:(_,snapshot)=>snapshot()}))
vi.mock('../src/ChatTools',()=>({}))
vi.mock('../src/ModelSheet',()=>({}))
let submit
vi.mock('../src/ComposerCard',()=>({ComposerCard:({field,send})=>{
  submit=send
  return createElement('input',{readOnly:true,value:field.value,placeholder:field.placeholder})
}}))

vi.mock('react-native',()=> {
  const block=({children,accessibilityLabel,accessibilityRole})=>
    createElement('div',{'aria-label':accessibilityLabel,role:accessibilityRole},children)
  const ScrollView=({children,contentContainerStyle:style})=>
    createElement('section',{'data-align':style?.alignItems,'data-inset':style?.paddingHorizontal},children)
  return {Keyboard:{dismiss:vi.fn()},View:block,Pressable:block,Text:block,ScrollView,Image:()=>null,ActivityIndicator:()=>null,
    DynamicColorIOS:({light})=>light,useWindowDimensions:()=>({width:390,fontScale:1})}
})
vi.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({left:0,right:0,bottom:34,top:47})}))
vi.mock('expo-file-system',()=>({Paths:{},File:class {
  exists=true
  textSync(){return JSON.stringify({work:{text:'只改手机端',autoAttach:true}})}
}}))
vi.mock('expo',()=>({}))
vi.mock('expo-blur',()=>({BlurView:()=>null}))
vi.mock('../src/attachments',()=>({entry:()=>({})}))
vi.mock('../src/storage',()=>({image:photo=>({uri:photo.file})}))
vi.mock('../src/MessageTools',()=>({Prompt:({text})=>text,fileIcon:()=>''}))
vi.mock('../src/ui',()=>({s:{},Icon:()=>null,Tap:()=>null}))
vi.mock('../src/Motion',()=>({Sent:({children})=>children,useDismissal:()=>({})}))
vi.mock('../src/Sheet',()=>({}))
vi.mock('../src/Reader',()=>({}))
vi.mock('../src/client',()=>({}))
vi.mock('../src/DocumentViewer',()=>({}))

const photo=i=>({name:i+'.png',extension:'png',file:String(i),size:100})
it('shows the Chat placeholder immediately and clears only whitespace in a restored draft',()=>{
  const key='chat:clef:temporary'
  const draft={text:' \n\n',photos:[photo(1)],selectedProfile:'work'}
  const local={catalog:{projects:[],profiles:[]},drafts:{[key]:draft},messages:[]}
  const client={local,draft:vi.fn()}
  useEffect.mockClear()
  const html=renderToStaticMarkup(createElement(Composer,{client,lightChat:true,inTab:true}))
  expect(html).toContain('placeholder="给 Clef 发送消息…"')
  expect(html).toContain('value=""')
  for(const [effect] of useEffect.mock.calls)effect()
  expect(client.draft).toHaveBeenCalledWith(key,{...draft,text:''})
})

it('attaches a project memo only to the first Task send and leaves the editable draft and resumed prompt unchanged',()=>{
  const execution={routeId:'codex',permissionMode:'ask'}
  const draft={text:'执行'}
  const local={project:'work',catalog:{projects:[{id:'work',name:'Clef'}],profiles:[execution]},
    drafts:{'new:work':draft,s:draft},messages:[]}
  const client={local,send:vi.fn(),rememberModel:vi.fn(),showQuestions:()=>false}
  const screen=session=>renderToStaticMarkup(createElement(Composer,{client,session}))
  expect(screen()).toContain('已附带项目备忘')
  submit()
  expect(client.send.mock.calls[0][0].text).toBe('执行\n\n【项目协作备忘】\n只改手机端')
  expect(draft.text).toBe('执行')
  expect(screen({session:'s',projectId:'work',execution,state:'succeeded'})).not.toContain('已附带项目备忘')
  submit()
  expect(client.send.mock.calls[1][0].text).toBe('执行')
})

it('replaces the welcome screen with a full-width chat during the first photo send and receipt handoff',()=>{
  const file=photo(1)
  const message={key:'new:work',id:'first',draft:{photos:[file],text:'这是什么鸟'},sent:false}
  const local={project:'work',catalog:{projects:[{id:'work',name:'Clef'}],profiles:[]},drafts:{},messages:[message]}
  const client={local,current:{deviceId:'mac'},online:true,checking:()=>false,confirmed:new Map(),
    transfers:new Map([[message,{index:0,current:file,currentPercent:77,total:100,received:77}]])}
  const screen=()=>renderToStaticMarkup(createElement(Composer,{client}))
  const active=screen()
  expect(active).toContain('77%')
  expect(active).toContain('这是什么鸟')
  expect(active).not.toMatch(/想做点什么|检查最近的代码变更|data-align="center"/)
  expect(active).toContain('data-inset="18"')
  message.failure='上传中断'
  const failed=screen()
  expect(failed).toContain('未送达')
  expect(failed).not.toMatch(/想做点什么|检查最近的代码变更|progressbar/)
  delete message.failure
  expect(screen()).toContain('77%')
  client.transfers.clear()
  message.sent=true
  expect(screen()).not.toMatch(/想做点什么|检查最近的代码变更|progressbar/)
  local.messages=[]
  client.selected='new-session'
  client.confirmed.set('turn',{text:message.draft.text,activity:{assets:[{...file,id:'cached',input:true}]}})
  const confirmed=screen()
  expect(confirmed).not.toMatch(/想做点什么|检查最近的代码变更/)
  expect(confirmed).toContain('查看图片，1.png')
  expect(confirmed.match(/这是什么鸟/g)).toHaveLength(1)
  client.selected=undefined
  client.confirmed.clear()
  local.drafts[message.key]=message.draft
  expect(screen()).toContain('想做点什么')
  expect(screen()).not.toMatch(/检查最近的代码变更|progressbar/)
  local.drafts={}
  local.messages=[{...message,key:'new:elsewhere'}]
  expect(screen()).toContain('想做点什么')
  expect(screen()).toContain('检查最近的代码变更')
  expect(screen()).not.toContain('这是什么鸟')
})

function render(photos,index,options={}) {
  const message={key:'chat',id:'id',draft:{photos,text:'说明'},sent:index==null,failure:options.failure}
  const client={current:{deviceId:'mac'},device:{access:options.access},online:true,
    local:{messages:[message]},checking:()=>false,
    transfers:new Map(index==null?[]:[[message,{index,current:photos[index],currentPercent:64,total:100,received:64}]])}
  return renderToStaticMarkup(createElement(Outgoing,{client,id:'chat'}))
}

it('puts the percentage and cancellation on the thumbnail and clears both on completion or failure',()=>{
  const photos=[photo(1)]
  const active=render(photos,0)
  expect(active).toContain('role="progressbar"')
  expect(active).toContain('64%')
  expect(active).toContain('取消上传并放回输入框')
  expect(active).not.toContain('上传中')
  expect(render(photos,0,{access:'readOnly'})).not.toContain('取消上传')
  const done=render(photos)
  expect(done).toContain('说明')
  expect(done).not.toMatch(/progressbar|64%|取消上传|发送中/)
  const failed=render(photos,0,{failure:'已中断'})
  expect(failed).toContain('未送达')
  expect(failed).not.toContain('progressbar')
})

it('tracks the active image in a mixed batch even past the ninth thumbnail',()=>{
  const photos=[{...photo(0),extension:'pdf',name:'doc.pdf'},...[1,2,3,4,5,6,7,8,9,10].map(photo)]
  expect(render(photos,0)).toContain('上传中 64% · 取消')
  const active=render(photos,10)
  expect(active).toContain('正在上传10.png')
  expect(active.match(/progressbar/g)).toHaveLength(1)
  expect(active).not.toContain('+1')
  expect(render(photos)).toContain('+1')
})

it('displays a single progress ring on the active video and keeps the card while awaiting confirmation',()=>{
  const photos=[photo(1),{file:'v',name:'录屏.MOV',extension:'mov',size:80000}]
  const active=render(photos,1)
  expect(active).toContain('正在上传录屏.MOV')
  expect(active).toContain('64%')
  expect(active.match(/progressbar/g)).toHaveLength(1)
  expect(active).toContain('取消上传并放回输入框')
  expect(active).toContain('查看图片，1.png')
  const sent=render(photos)
  expect(sent).toContain('预览录屏.MOV')
  expect(sent).toContain('等待电脑确认')
  expect(sent).not.toContain('progressbar')
})
