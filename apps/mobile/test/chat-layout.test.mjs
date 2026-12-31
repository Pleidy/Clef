import { createElement as h, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { EmptyState } from '../src/ui'
import { Prompt, ReplyBody, ReplyFooter } from '../src/MessageTools'
import { Reader, useDisclosure } from '../src/Reader'
import { Process } from '../src/Process'

vi.mock('react-native',()=>({
  DynamicColorIOS:({light})=>light,StyleSheet:{create:s=>s},
  Animated:{createAnimatedComponent:c=>c},
  useColorScheme:()=> 'light',
  useWindowDimensions:()=>({width:844,height:390,fontScale:1.25}),
  View:({children,style})=>{
    const s=Array.isArray(style)?Object.assign({},...style):style
    return h('div',{'data-fade':s?.backgroundImage,'data-width':s?.width,'data-max':s?.maxWidth,'data-align':s?.alignItems,'data-pad':s?.paddingVertical},children)
  },
  Text:({children,numberOfLines})=>h('span',{'data-lines':numberOfLines},children),
  Pressable:({children,style,onPress,accessible})=>h('button',{
    'data-card':accessible===false?String(!!onPress):undefined,
    'data-width':Array.isArray(style)?Object.assign({},...style).width:style?.width,
  },children),
}))
vi.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({left:47,right:47})}))
vi.mock('@shopify/flash-list',()=>({FlashList:({data})=>data.map(item=>item.node)}))
vi.mock('expo-file-system',()=>({}))
vi.mock('expo',()=>({}))
vi.mock('expo-glass-effect',()=>({isGlassEffectAPIAvailable:()=>false}))
vi.mock('expo-blur',()=>({}))
vi.mock('expo-symbols',()=>({SymbolView:({name,weight,size})=>h('i',{'data-weight':weight,'data-size':size},name)}))
vi.mock('../src/Motion',()=>({useEffects:()=>({})}))
vi.mock('../src/Avatar',()=>({Avatar:({user,size})=>user?'user'+size:null}))
vi.mock('../src/ChatMenus',()=>({}))
vi.mock('../src/Sheet',()=>({}))
vi.mock('../src/Activity',()=>({Attachments:()=>null}))
vi.mock('../src/attachments',()=>({}))
vi.mock('../src/Pictures',()=>({}))
vi.mock('../src/FileChanges',()=>({}))
vi.mock('../src/Checklist',()=>({}))
vi.mock('../src/Markdown',()=>({Response:({text})=>text}))
vi.mock('../src/Running',()=>({Running:()=>null}))
vi.mock('../src/Steps',()=>({}))

it('uses the same landscape safe width and scaled ten-line limit for prompts and replies',()=>{
  // 844 - 2*47 - 24 = 726, with room for 35 scaled CJK characters per line.
  const render=text=>renderToStaticMarkup(h('main',null,h(Prompt,{id:'a',text}),h(ReplyBody,{id:'a',text},text)))
  const ten=render('字'.repeat(350))
  expect(ten).toContain('user26')
  expect(ten).toContain('data-max="726"')
  expect(ten).not.toContain('展开全文')
  const long=render('字'.repeat(351))
  expect(long).toContain('data-lines="10"')
  expect(ten).not.toContain('linear-gradient')
  expect(long).toContain('linear-gradient(to bottom, #FFFFFF00, #FFFFFFd8 65%, #FFFFFF)')
  expect(long).not.toContain('...')
  expect(long).toContain('data-card="true"')
  expect(long).toMatch(/linear-gradient.*展开全文.*chevron\.right/)
  expect(ten).toContain('data-card="false"')
  expect(long.match(/展开全文/g)).toHaveLength(2)
})

it('places compact semibold actions before the completion time outside the reply',()=>{
  const when=new Date()
  when.setHours(9,4)
  const actions={diff:vi.fn(),fork:vi.fn(),rollback:vi.fn(),insert:vi.fn()}
  const footer=renderToStaticMarkup(h(ReplyFooter,{text:'完成',endedAt:when.getTime(),actions}))
  expect(footer.match(/data-weight="semibold" data-size="17"/g)).toHaveLength(4)
  expect(footer).toMatch(/doc\.on\.doc.*doc\.badge\.plus.*arrow\.triangle\.branch.*arrow\.uturn\.backward.*09:04/)
  expect(footer).not.toMatch(/展开全文|收起|ellipsis|选字|textformat|填入|square\.and\.pencil/)
})

it('keeps a just-finished live reply expanded without expanding paged history',()=>{
  function Finish({historical}){
    const [done,finish]=useState(false)
    if(!done)finish(true)
    const text='答'.repeat(400)
    const turn={id:'a',status:done?'completed':'running',result:[text],segments:[{text,counts:[]}],finalStart:0}
    return Process.type({turn,historical,session:'s',client:{summary:{sessions:[]},local:{catalog:{}}}})
  }
  const render=historical=>renderToStaticMarkup(h(Reader,{position:{},latest:'a'},h(Finish,{historical,key:'a'})))
  const current=render(false)
  expect(current).toContain('data-width="726"')
  expect(current).toContain('data-card="false"')
  expect(current).toMatch(/收起.*chevron\.up/)
  expect(current).not.toContain('...')
  expect(render(true)).toMatch(/展开全文.*doc\.on\.doc/)
})

it.each([{running:true},{tasks:'等待子会话'}])('never folds completed text while the session is still busy %j',progress=>{
  const text='答'.repeat(400)
  const turn={id:'a',status:'completed',result:[text],segments:[{text,counts:[]}],finalStart:0}
  function Cell({finish}){
    const [done,setDone]=useState(false)
    if(finish&&!done)setDone(true)
    return Process.type({turn,...(!done && progress),session:'s',client:{summary:{sessions:[]},local:{catalog:{}}}})
  }
  const render=finish=>renderToStaticMarkup(h(Reader,{position:{},latest:'a'},h(Cell,{finish,key:'a'})))
  expect(render(false)).not.toMatch(/展开全文|收起/)
  expect(render(true)).toContain('收起')
})

it('remembers automatic expansion and a later manual collapse across cell remounts',()=>{
  function Cell({initial,close}){
    const [open,toggle]=useDisclosure('reply/a',initial)
    if(close && open)toggle()
    return open?'开':'关'
  }
  const html=renderToStaticMarkup(h(Reader,{position:{},latest:'a'},
    h(Cell,{key:1,initial:true}),h(Cell,{key:2}),h(Cell,{key:3,close:true}),h(Cell,{key:4,initial:true})))
  expect(html).toContain('开开关关')
})

it('centers both full and compact empty states and renders optional detail and action',()=>{
  const render=compact=>renderToStaticMarkup(h(EmptyState,{title:'暂无聊天',detail:'说明',action:h('button',null,'新建聊天'),compact}))
  expect(render(false)).toContain('data-align="center" data-pad="84"')
  const compact=render(true)
  expect(compact).toContain('data-align="center" data-pad="36"')
  expect(compact).toContain('data-width="42"')
  expect(compact).toMatch(/暂无聊天.*说明.*新建聊天/)
})

it('offers full-screen reading on expanded long replies and regeneration on direct footers',()=>{
  const text='答'.repeat(400)
  const html=renderToStaticMarkup(h('main',null,
    h(ReplyBody,{id:'reply',text,defaultExpanded:true},text),
    h(ReplyFooter,{text,actions:{regenerate:vi.fn(),rollback:vi.fn()}})))
  expect(html).toMatch(/收起.*全屏阅读.*复制.*arrow\.clockwise.*重新生成.*回退/)
})
