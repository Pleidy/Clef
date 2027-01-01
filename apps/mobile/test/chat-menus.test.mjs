import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { Sheet, MenuItem } from '../src/Sheet'
import { AttachmentMenu, MessageActions } from '../src/ChatMenus'
import { GitBranches } from '../src/GitBranches'
import { ChatTools } from '../src/ChatTools'
import { colors } from '../src/theme'

const controls=new Map()
let fontScale
vi.mock('react-native',()=>({
  DynamicColorIOS:({light})=>light,StyleSheet:{create:s=>s},Animated:{Value:class {}},PanResponder:{create:()=>({})},
  Modal:({children})=>children,ScrollView:({children,horizontal})=>createElement('div',{'data-horizontal':horizontal},children),
  useWindowDimensions:()=>({width:390,height:844,fontScale}),
  View:({children,style})=>createElement('div',{'data-wrap':style?.flexWrap,'data-position':style?.position},children),
  Text:({children,style})=>createElement('span',{style:{color:style?.color}},children),
  Pressable:({children,accessibilityLabel,onPress,style})=>{
    if(accessibilityLabel!=='收起菜单')controls.set(accessibilityLabel,{press:onPress,style:style({pressed:false})})
    return createElement('button',{'aria-label':accessibilityLabel},children)
  },
}))
vi.mock('../src/ui',()=>({s:{},Glass:({children})=>children,Icon:({name,color,size})=>createElement('i',{'data-icon':name,'data-size':size,style:{color}})}))
vi.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({top:47,left:0,right:0,bottom:34})}))
vi.mock('../src/Motion',()=>({useEffects:()=>({}),useDismissal:()=>({dismiss:next=>next()})}))
vi.mock('../src/MessageTools',()=>({Copy:({label})=>label}))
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

it('keeps the Mac attachment actions in four columns without a clipboard row',()=>{
  const actions=Object.fromEntries(['library','camera','files','fileReference','sessionReference','bookmark','model','search'].map(k=>[k,vi.fn()]))
  const html=renderToStaticMarkup(createElement(AttachmentMenu,actions))
  expect(labels()).toEqual(['选择照片和视频','拍照','上传文件','引用文件','引用会话','引用收藏','模型与权限','搜索记录'])
  expect(html).toContain('>照片和视频<')
  expect(html).not.toContain('粘贴图片')
  expect(html.split(colors.shortcut)).toHaveLength(9)
  expect(html).not.toContain(colors.blue)
  expect(controls.get('照片和视频')).toBeUndefined()
  for (const [i,button] of [...controls.values()].entries()) {
    expect(button.style.flexBasis).toBe('25%')
    button.press()
    expect(Object.values(actions)[i]).toHaveBeenCalledTimes(1)
  }
})

it('shows photo-only, voice, file, bookmark and context actions in the direct chat grid',()=>{
  const actions=Object.fromEntries(['library','camera','voice','importFile','bookmark','clearContext'].map(k=>[k,vi.fn()]))
  const html=renderToStaticMarkup(createElement(AttachmentMenu,actions))
  expect(labels()).toEqual(['照片','拍照','语音对话','导入文件','引用收藏','清除上下文'])
  expect(html).not.toMatch(/粘贴图片|视频/)
  for(const [i,button] of [...controls.values()].entries()){
    expect(button.style.flexBasis).toBe('25%')
    button.press()
    expect(Object.values(actions)[i]).toHaveBeenCalledOnce()
  }
})

it('uses four columns when only four attachment actions are available',()=>{
  const fn=vi.fn()
  renderToStaticMarkup(createElement(AttachmentMenu,{camera:fn,library:fn,files:fn,sessionReference:fn}))
  expect(labels()).toEqual(['选择照片和视频','拍照','上传文件','引用会话'])
  for(const {style} of controls.values())expect(style.flexBasis).toBe('25%')
})

it('wraps message actions above the chat in a five-column icon grid with short, accessible labels',()=>{
  fontScale=1.8
  const press=vi.fn()
  const html=renderToStaticMarkup(createElement(Sheet,{title:'消息选项',anchor:{x:50,y:200}},
    createElement(MessageActions,{copy:press,select:press,insert:press,bookmark:press},
      createElement(MenuItem,{title:'定位到这轮',short:'定位',icon:'scope',onPress:press}),
      createElement(MenuItem,{danger:true,title:'回退会话',short:'回退',icon:'arrow.uturn.backward',onPress:press}))))
  expect(labels()).toEqual(['复制','选择文字','放入输入框','收藏','定位到这轮','回退会话'])
  for(const {style} of controls.values())expect(style).toMatchObject({width:62,height:56,alignItems:'center'})
  expect(html).toMatch(/data-position="absolute".*data-wrap="wrap"/)
  expect(html.match(/data-size="19"/g)).toHaveLength(6)
  expect(html).not.toMatch(/data-horizontal|chevron\.right/)
  expect(html).toMatch(/>复制<.*>选字<.*>填入<.*>收藏<.*>定位<.*>回退</)
  expect(html).toContain(colors.red)
  expect(press).not.toHaveBeenCalled()
})

it('keeps branch copy and the upgrade hint without write controls on a legacy Mac',()=>{
  const client={online:true,branch:'feature/v9',supportsGit:false,canDecide:true}
  const html=renderToStaticMarkup(createElement(GitBranches,{client,session:'s'}))
  expect(html).toMatch(/feature\/v9.*复制分支名.*请升级电脑端/)
  expect(html).not.toMatch(/推送|拉取|新建分支/)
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
  expect(labels()).toEqual(['复制','选择文字','放入输入框','收藏','定位到这轮'])
  controls.get('放入输入框').press()
  expect(client.draft).toHaveBeenCalledWith('chat',{text:'草稿\n重新设计',photos:[{name:'sample.png'}]})
  expect(close).toHaveBeenCalledBefore(onInsert)
})

it.each([{access:'readOnly'},{session:{closed:true}},{session:{external:true}},{session:{continuation:true}},
  {decisions:[{sessionId:'chat',decision:{prompt:{kind:'worktree'}}}]}])('omits unavailable insert actions for %j',options=>{
  turnMenu(options)
  expect(labels()).toEqual(['复制','选择文字','收藏','定位到这轮'])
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
