import { createElement as h } from 'react'
import { Alert } from 'react-native'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { ProjectsTab } from '../src/ProjectsTab'
import { ChatList } from '../src/ChatList'
import { Handoff } from '../src/Handoff'
import { ProjectPicker } from '../src/ProjectPicker'
import { empty } from '../src/tasks'

const buttons=new Map(),longPress=[],state=[]
let slot
// Keep the screen's choices between static renders after each button press.
vi.mock('react',async load=>({...await load(),useState:initial=>{
  const i=slot++
  if(!(i in state))state[i]=typeof initial==='function'?initial():initial
  return [state[i],value=>{state[i]=value}]
}}))
vi.mock('expo',()=>({requireNativeView:()=>({children})=>children}))
vi.mock('react-native',()=>{
  const block=({children})=>h('div',null,children)
  return {Alert:{alert:vi.fn()},DynamicColorIOS:({light})=>light,StyleSheet:{create:s=>s},PanResponder:{create:()=>({})},
    Animated:{spring:()=>({start(){}}),createAnimatedComponent:c=>c,View:block,event:()=>()=>{},Value:class {interpolate(){return 0}}},
    useWindowDimensions:()=>({width:390}),TextInput:()=>null,View:block,ScrollView:block,Text:block,
    Pressable:({onPress,onLongPress,children,accessibilityLabel})=>{
      if(onLongPress)longPress.push(onLongPress)
      if(accessibilityLabel)buttons.set(accessibilityLabel,onPress)
      return block({children})
    }}
})
vi.mock('../src/ui',()=>({s:{},Icon:()=>null,Button:({title,onPress})=>{buttons.set(title,onPress);return title},EmptyState:({title})=>title,Tap:({accessibilityLabel,onPress})=>{
  buttons.set(accessibilityLabel,onPress)
  return null
}}))
vi.mock('../src/Sheet',()=>({
  Sheet:({children})=>children,
  MenuItem:({title,onPress})=>{buttons.set(title,onPress);return title},
  Option:({title,onPress})=>{buttons.set(title,onPress);return title}
}))
vi.mock('@shopify/flash-list',()=>({FlashList:({data,renderItem})=>data.map((item,index)=>h('div',{key:index},renderItem({item,index})))}))
vi.mock('../src/Avatar',()=>({Avatar:({phoneBadge})=>phoneBadge?'手机标识':null}))
vi.mock('expo-file-system',()=>({}))
vi.mock('../src/DirectChat',()=>({}))
vi.mock('../src/Outgoing',()=>({}))
vi.mock('../src/SearchHits',()=>({}))
vi.mock('../src/transport',()=>({computerName:c=>c.name}))
vi.mock('../src/useLookup',()=>({useLookup:()=>({hits:[]})}))

beforeEach(()=>{state.length=0})
function screen(component){
  const local=empty()
  local.catalog.projects=['置顶项目','甲','空项目','乙'].map(id=>({id,name:id}))
  local.folders={'置顶项目':{pinned:true},'local/group':{name:'原分组'}}
  const sessions=['置顶项目','甲','乙'].map(projectId=>({projectId,title:projectId,session:projectId,provider:'codex',state:'succeeded',updatedAt:Date.now()}))
  const client={local,visibleSummary:{sessions,decisions:[]},organize:vi.fn()}
  const create=vi.fn()
  const render=(props={})=>{
    slot=0
    longPress.length=0
    buttons.clear()
    return renderToStaticMarkup(h(component,{client,create,direct:{chats:[]},...props}))
  }
  return {client,render,create}
}

it('opens the chosen Task draft with a handoff, keeping existing text and attachments for confirmation',()=>{
  const local=empty()
  local.catalog.projects=[{id:'work',name:'Clef'}]
  const draft={text:'继续',photos:[{file:'a.jpg'}]}
  local.drafts['new:work']=draft
  const client={local,draft:vi.fn(),project:vi.fn(),view:vi.fn()}
  const created=vi.fn()
  slot=0
  renderToStaticMarkup(h(Handoff,{client,projectId:'work',summary:'交接摘要',close:vi.fn(),created}))
  buttons.get('创建 Mac 任务')()
  expect(client.project).toHaveBeenCalledWith('work')
  expect(client.draft).toHaveBeenCalledWith('new:work',{...draft,project:'work',text:'继续\n\n交接摘要'})
  expect(created).toHaveBeenCalledOnce()
  expect(client.newChat).toBe(true)
  expect(client.view).toHaveBeenCalledWith()
})

it('moves only visible projects with the same pin and opens new chat directly',()=>{
  const {client,render,create}=screen(ProjectsTab)
  client.local.catalog.projects[0].isolation='auto'
  client.local.catalog.projects[1].isolation='shared'
  const html=render()
  expect(html).not.toMatch(/空项目|无文件夹|自定义分类|原分组|新建.*分组|>自动</)
  expect(html).toContain('共享目录')
  buttons.get('新建聊天')()
  expect(create).toHaveBeenCalledWith()
  longPress[1]()
  expect(render()).not.toContain('上移')
  buttons.get('下移')()
  expect(client.organize).toHaveBeenCalledWith({folders:{乙:{order:0},空项目:{order:1},甲:{order:2}}})
  expect(render()).toMatch(/置顶项目.*乙.*甲/)
  expect(renderToStaticMarkup(h(ProjectPicker,{client,labels:new Map()}))).toContain('空项目')
})

it('shows only the provider badge on Clef chats and puts the model after the project',()=>{
  const {client,render}=screen(ChatList)
  client.online=true
  client.current={name:'Mac'}
  client.local.catalog.routes=[{id:'custom',name:'OX-ocgo'}]
  const [clef,external,temporary]=client.visibleSummary.sessions
  clef.execution={routeId:'custom',model:'gpt-5.4'}
  external.external=true
  external.execution={routeId:'codex',model:'external-model'}
  temporary.projectId=undefined
  temporary.execution={routeId:'codex',model:'deepseek-v4.1-flash'}
  const html=render()
  expect(html).toContain('已连接 Mac<')
  expect(html).toContain('>OX-ocgo<')
  expect(buttons.has('置顶项目，置顶项目 · gpt-5.4')).toBe(true)
  expect(buttons.has('乙，deepseek-v4.1-flash')).toBe(true)
  expect(buttons.has('甲，甲')).toBe(true)
  expect(html).not.toMatch(/>外部<|external-model/)
  clef.state='failed'
  expect(render()).toContain('执行失败 · 置顶项目 · gpt-5.4')
})

it('marks only local direct chats with the phone badge alongside Mac chats',()=>{
  const {render}=screen(ChatList)
  const phone={id:'local',title:'本机会话',archived:false,updatedAt:Date.now()}
  const html=render({direct:{chats:[phone],models:[],requests:new Map()}})
  expect(html.match(/手机标识/g)).toHaveLength(1)
  expect(html).toMatch(/手机标识.*>本机会话</)
})

const scope={title:'归档',archived:true}
it('restores and confirms deletion of a single Mac archive without showing the ordinary swipe actions',()=>{
  const {client,render}=screen(ChatList)
  client.local.chats={'甲':{archived:true}}
  client.summary=client.visibleSummary
  client.archive=vi.fn()
  client.tool=vi.fn().mockResolvedValue({})
  expect(render({scope})).not.toMatch(/>置顶<|>取消置顶</)
  buttons.get('复原')()
  expect(client.archive).toHaveBeenCalledWith('甲',false)
  buttons.get('删除')()
  expect(client.tool).not.toHaveBeenCalled()
  const [title,,choices]=Alert.alert.mock.lastCall
  expect(title).toBe('永久删除聊天？')
  choices[1].onPress()
  expect(client.tool).toHaveBeenCalledWith({kind:'delete',session:'甲',external:undefined})
})

it.each([true,false])('clears only confirmed archives with Mac control %s',async control=>{
  const {client,render}=screen(ChatList)
  client.local.chats={'甲':{archived:true},'乙':{archived:true}}
  client.visibleSummary.sessions[2].external=true
  client.device={access:control?'control':'readOnly'}
  client.canDecide=control
  client.tool=vi.fn()
  const phone={id:'local',title:'手机',archived:true,updatedAt:1}
  const direct={chats:[phone,{...phone,id:'keep',archived:false}],models:[],requests:new Map(),remove:vi.fn(),save:vi.fn()}
  render({scope,direct})
  buttons.get('清空')()
  const [title,detail,choices]=Alert.alert.mock.lastCall
  expect(title).toBe('清空全部归档会话？')
  expect(client.tool).not.toHaveBeenCalled()
  expect(direct.remove).not.toHaveBeenCalled()
  if(!control)expect(detail).toContain('只读')
  await choices[1].onPress()
  expect(direct.remove).toHaveBeenCalledWith(phone)
  if(control){
    expect(client.tool).toHaveBeenCalledTimes(2)
    expect(client.tool).toHaveBeenCalledWith({kind:'delete',session:'乙',external:true})
  }else{
    expect(client.tool).not.toHaveBeenCalled()
    buttons.get('复原')()
    expect(direct.save).toHaveBeenCalledWith({...phone,archived:false})
    expect(phone.archived).toBe(false)
  }
})

it('offers existing destinations and original ownership without creating folders',()=>{
  const {render}=screen(ChatList)
  render()
  longPress[0]()
  render()
  buttons.get('移动到分组')()
  const html=render()
  expect(html).toContain('恢复原归属')
  expect(buttons.has('乙')).toBe(true)
  expect(html).not.toMatch(/新建分组|无文件夹|空项目|原分组/)
})
