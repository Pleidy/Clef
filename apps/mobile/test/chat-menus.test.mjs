import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { AttachmentMenu, ActionRow, MessageActions } from '../src/ChatMenus'
import { ChatTools } from '../src/ChatTools'
import { colors } from '../src/theme'

const controls=new Map()
let fontScale
vi.mock('react-native',()=>({
  DynamicColorIOS:({light})=>light,
  useWindowDimensions:()=>({width:390,height:844,fontScale}),
  View:({children})=>createElement('div',null,children),
  Text:({children,style})=>createElement('span',{style:{color:style?.color}},children),
  Pressable:({children,accessibilityLabel,onPress,style})=>{
    controls.set(accessibilityLabel,{press:onPress,style:style({pressed:false})})
    return createElement('button',{'aria-label':accessibilityLabel},children)
  },
}))
vi.mock('../src/ui',()=>({s:{},Icon:({name,color})=>createElement('i',{'data-icon':name,style:{color}})}))
vi.mock('../src/Sheet',()=>({Sheet:({children})=>children}))
vi.mock('../src/Motion',()=>({useDismissal:()=>({dismiss:next=>next()})}))
vi.mock('../src/MessageTools',()=>({}))
vi.mock('../src/client',()=>({}))
vi.mock('../src/crypto',()=>({}))
vi.mock('../src/FileChanges',()=>({}))
vi.mock('../src/SearchHits',()=>({}))
vi.mock('../src/delete',()=>({}))
vi.mock('../src/useLookup',()=>({}))
vi.mock('expo',()=>({}))
vi.mock('expo-file-system',()=>({}))

beforeEach(()=>{controls.clear();fontScale=1})
const labels=()=>Array.from(controls.keys())

it('keeps uploads first, with the accessible library name and a separate optional clipboard action',()=>{
  const actions=Object.fromEntries(['library','camera','files','fileReference','sessionReference','model','delegate','search','paste'].map(k=>[k,vi.fn()]))
  const html=renderToStaticMarkup(createElement(AttachmentMenu,actions))
  expect(labels()).toEqual(['选择照片和视频','拍照','上传文件','引用文件','引用会话','模型与权限','派发子会话','搜索记录','粘贴图片'])
  expect(html).toContain('>照片和视频<')
  expect(html.split(colors.shortcut)).toHaveLength(9)
  expect(html).not.toContain(colors.blue)
  expect(controls.get('照片和视频')).toBeUndefined()
  for (const [i,button] of [...controls.values()].entries()) {
    expect(button.style.flexBasis).toBe(i<8?'25%':undefined)
    button.press()
    expect(Object.values(actions)[i]).toHaveBeenCalledTimes(1)
  }
})

it('uses four columns when only four attachment actions are available',()=>{
  const fn=vi.fn()
  renderToStaticMarkup(createElement(AttachmentMenu,{camera:fn,library:fn,files:fn,sessionReference:fn}))
  expect(labels()).toEqual(['选择照片和视频','拍照','上传文件','引用会话'])
  for(const {style} of controls.values())expect(style.flexBasis).toBe('25%')
})

it('shows the rollback action in red and stacks text actions for larger accessibility type',()=>{
  fontScale=1.8
  const press=vi.fn()
  const html=renderToStaticMarkup(createElement(MessageActions,{copy:press,select:press,insert:press},
    createElement(ActionRow,{danger:true,title:'回退会话',icon:'arrow.uturn.backward',press})))
  expect(labels()).toEqual(['复制','选择文字','放入输入框','回退会话'])
  for(const {style} of controls.values())expect(style.flexDirection).toBe('row')
  expect(html.split(colors.red)).toHaveLength(3)
  expect(press).not.toHaveBeenCalled()
})

function turnMenu({session={},access='control',text='重新设计',decisions=[]}={}) {
  const row={session:'chat',...session}
  const page={kind:'turn',turn:'turn1',session:row,text,anchor:{message:{x:123,y:321}}}
  const client={device:{access},summary:{sessions:[row],decisions},draft:vi.fn(),
    local:{catalog:{},drafts:{chat:{text:'草稿',photos:[{name:'sample.png'}]}}}}
  const props={page,client,go:vi.fn(),close:vi.fn(),onInsert:vi.fn()}
  renderToStaticMarkup(createElement(ChatTools,props))
  return props
}

it('appends to the current draft, preserves its attachments and focuses after dismissal',()=>{
  const {client,close,onInsert}=turnMenu()
  expect(labels()).toEqual(['复制','选择文字','放入输入框','定位到这轮'])
  controls.get('放入输入框').press()
  expect(client.draft).toHaveBeenCalledWith('chat',{text:'草稿\n重新设计',photos:[{name:'sample.png'}]})
  expect(close).toHaveBeenCalledBefore(onInsert)
})

it.each([{access:'readOnly'},{session:{closed:true}},{session:{external:true}},{session:{continuation:true}},
  {decisions:[{sessionId:'chat',decision:{prompt:{kind:'worktree'}}}]}])('omits unavailable insert actions for %j',options=>{
  turnMenu(options)
  expect(labels()).toEqual(['复制','选择文字','定位到这轮'])
})

it('allows navigation without an empty row of text commands for an attachment',()=>{
  const {go}=turnMenu({text:''})
  expect(labels()).toEqual(['定位到这轮'])
  controls.get('定位到这轮').press()
  expect(go).toHaveBeenCalledWith('chat','turn1')
})

it('keeps standalone external message actions in a single pair',()=>{
  const copy=vi.fn(),select=vi.fn()
  renderToStaticMarkup(createElement(MessageActions,{copy,select}))
  expect(labels()).toEqual(['复制','选择文字'])
  controls.get('选择文字').press()
  expect(select).toHaveBeenCalledOnce()
  expect(copy).not.toHaveBeenCalled()
})
