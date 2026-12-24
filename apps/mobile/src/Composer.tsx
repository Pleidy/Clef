import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { easeLayout, useDismissal } from './Motion'
import { Alert, Image, Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native'
import type { Execution } from '@clef/contracts'
import type { Client } from './client'
import { preview, pick, storage } from './storage'
import { active, launchKey, routeName, type Draft, selectFiles, type Session } from './tasks'
import { Lookup, type ToolsPage } from './ChatTools'
import { DraftFiles, Outgoing } from './Outgoing'
import { ModelSheet } from './ModelSheet'
import { ProjectPicker, projectLabels, temporary } from './ProjectPicker'
import { currentModel, effortLevels } from './models'
import { Option, Sheet, MenuItem, MenuBreak, anchorAt, type Anchor } from './Sheet'
import { ComposerCard } from './ComposerCard'
import { numberedOption, replyContext } from './conversation'
import { composerExecution, permissionLabel, type ApprovalMode } from './permissions'
import { colors, sizes } from './theme'
import { modelWidth } from './layout'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Button, Icon, s, Tap } from './ui'

export function Composer({ client, session, tools, focusRequest, connection }: { connection():void, focusRequest?:number, client: Client, session?: Session, tools(page:ToolsPage):void }) {
  const {modal,dismiss}=useDismissal()
  const [menu, setMenu] = useState('')
  const [search, setSearch] = useState('')
  const { projects, routes } = client.local.catalog
  const labels = useMemo(() => projectLabels(projects), [projects])
  const project = session?.temporary ? temporary : session?.projectId ??
    (projects.some(p=>p.id===client.local.project) ? client.local.project : client.enhanced ? temporary : projects[0]?.id ?? client.local.project)
  const [target,destination]=useState<Execution>()
  const [targetPermission,setTargetPermission]=useState<ApprovalMode>()
  const [summary,edit]=useState('')
  const [loading,wait]=useState(false)
  const source=session
  function append(text:string){
    const latest=client.local.drafts[key]??draft
    change({text:[latest.text,text].filter(Boolean).join('\n')})
    close()
  }
  async function brief(row:Session,insert=false){
    const host=client.local
    wait(true)
    try{
      const info=await client.tool({kind:'info',session:row.session})
      if(host!==client.local)return
      const text=['@'+(client.local.chats?.[row.session]?.name||row.title),...info.turns.slice(-2).map((t:any)=>
        [t.input?.slice(0,1000),t.result?.slice(0,1400)].filter(Boolean).join('\n'))].join('\n')
      if(insert)append(text);else edit(text)
    }catch{if(host===client.local)Alert.alert('无法读取会话摘要','请检查连接或手动填写。')}finally{wait(false)}
  }
  function handoff(include:boolean){
    if(!target)return
    if(project)client.project(project)
    const fresh=launchKey(project)
    const existing=client.local.drafts[fresh]
    client.draft(fresh,{...existing,project,execution:target,selectedProfile:target.profile,requestedPermission:targetPermission,
      text:[existing?.text,include&&summary.trim(),draft.text].filter(Boolean).join('\n\n')})
    close()
    client.view()
  }
  const selected = projects.find(p => p.id === project)
  const key = session?.session ?? launchKey(project)
  const draft = useSyncExternalStore(client.subscribeDraft,()=>client.local.drafts[key]) ?? { text: '' }
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [focused, focus] = useState(false)
  const [anchor, setAnchor] = useState<Anchor>()
  const lastFocus = useRef(focusRequest)
  useEffect(() => {
    if (lastFocus.current === focusRequest) return
    lastFocus.current = focusRequest
    input.current?.focus()
  }, [focusRequest])
  const execution = composerExecution(client.local.catalog, draft, session)
  const current = routes?.find(r => r.id === execution?.routeId)
  const capability = currentModel(current, execution)
  const levels = effortLevels(capability)
  const needsCatalog = !!current && !current.failed && (!current.models || current.models.some(m => m.serviceId))
  useEffect(() => {
    if (client.online && current && needsCatalog) client.requestModels(current.id)
  }, [client, current?.id, needsCatalog, client.online])
  const photos = draft.photos ?? []
  const readOnly = client.device?.access === 'readOnly'
  const change = (fields: Partial<Draft>) => client.draft(key, { ...draft, project, execution, ...fields })
  const toggle = (name: string) => setMenu(menu === name ? '' : name)
  const block = readOnly
  const [answer, setAnswer] = useState<{key:string,id:string}>()
  const sending = (mode: 'steer' | 'queue') => {
    if (disabled) return
    easeLayout()
    Keyboard.dismiss()
    setMenu('')
    const id = client.send({ ...draft, project: project || undefined, execution }, session, undefined, mode)
    if (quick && id) setAnswer({key:quick.key,id})
  }
  async function attach(source: Parameters<typeof pick>[0]) {
    const host = client.current
    try {
      const added = await pick(source)
      if (!added.length) return
      if (client.current?.deviceId !== host?.deviceId) {
        for (const item of added) if ('file' in item) storage.remove(item)
        return
      }
      const current = client.local.drafts[key] ?? draft
      const {photos, errors} = selectFiles(current.photos ?? [], added, storage.remove)
      client.draft(key, { ...current, project, execution, photos })
      if (errors.length) Alert.alert('已跳过以下附件', errors.join('\n'))
    } catch (error) { client.issue(error instanceof Error && error.message.includes('相机') ? error.message : '附件读取失败，请重新选择。') }
  }
  function close() { setMenu('') }
  const choose = (preset: Execution, permission?: ApprovalMode) => {
    if (session && (!session.execution || session.execution.routeId !== preset.routeId || session.execution.serviceId!==preset.serviceId)) {
      destination(preset)
      setTargetPermission(permission)
      edit('')
      setMenu('切换执行端或模型服务')
      if(client.enhanced)void brief(session)
      return
    }
    change({ execution: preset, selectedProfile: preset.profile, override: !!session,
      requestedPermission: permission ?? (execution?.routeId === preset.routeId ? draft.requestedPermission : undefined) })
    close()
  }
  const sourceLabel = (value?:Execution) => {
    const route=routes?.find(r=>r.id===value?.routeId)
    const resolved=currentModel(route,value)
    return [routeName(client.local.catalog,value?.routeId ?? session?.provider ?? ''),
      resolved?.serviceName || value?.serviceId, resolved?.label || value?.model].filter(Boolean).join(' · ')
  }
  const model = capability?.label || execution?.model || current?.defaultModel ||
    (session ? '模型未知' : execution ? '默认模型' : '选择模型')
  const showModels = () => {
    Keyboard.dismiss()
    setMenu('选择模型')
  }
  const effort = execution?.effort && (!capability || levels.includes(execution.effort)) ? execution.effort : undefined
  const { width:screenWidth } = useWindowDimensions()
  const safe=useSafeAreaInsets()
  const available=screenWidth-safe.left-safe.right-2*sizes.margin
  const [suffix,measure]=useState(0)
  const suggestions = !focused && !draft.text && !photos.length
  const provider = routeName(client.local.catalog, execution?.routeId ?? session?.provider ?? '执行端')
  const strength = levels.length === 1 ? levels[0] : effort
  const permission = !execution?.permissionMode ? '选择权限' : execution.permissionMode === 'full-access' ? '完全访问' : permissionLabel(execution.permissionMode)
  const history = session && client.timeline
  const pending = useMemo(()=>history && replyContext(history).pending,[history,history?.revision,history?.activityVersion])
  const replyKey = pending && JSON.stringify([key,pending.turnId,pending.group.id])
  const reply = replyKey && client.replyState(replyKey)
  const answering = answer && answer.key===replyKey && client.local.messages.some(m=>m.id===answer.id && !m.failure)
  const quick = session && client.showQuestions(session) && pending && replyKey && reply && !reply.sent && !reply.pending && !answering ? {...pending,key:replyKey} : undefined
  const option = numberedOption(draft.text,quick?.group)
  const queued = !!session && active(session)
  const steer = client.online && queued && client.timeline?.steer && !draft.override
  const disabled = block || !session && !execution?.permissionMode || !draft.text.trim() && !photos.length
  return <>
    {!session && <>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentContainerStyle={{ flexGrow: 1, alignItems:'center', justifyContent:'center', paddingVertical:12 }}>
        <Image source={require('../icon.png')} style={s.hero}/>
        <Text style={[s.heading,s.greeting]}>想做点什么？</Text>
        <Pressable onPress={() => { Keyboard.dismiss(); toggle('选择项目') }} style={[s.row, { minHeight:48,maxWidth:'94%',gap:6 }]}>
          <Icon name={project===temporary ? 'desktopcomputer' : 'folder'} size={15} color={colors.muted}/>
          <Text numberOfLines={1} style={[s.muted,{flexShrink:1}]}>{project===temporary?'临时工作区':(project && labels.get(project)) ?? selected?.name ?? project ?? '选择项目'}</Text>
          <Icon name="chevron.down" color={colors.muted} size={10}/>
        </Pressable>
        <Outgoing client={client} id={key}/>
      </ScrollView>
      {suggestions && !block && <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        style={{flexGrow:0, minHeight:48,marginBottom:14}} keyboardShouldPersistTaps="handled">
        {['检查最近的代码变更','帮我熟悉这个项目','运行测试并修复失败项'].map((t,i)=>
          <Pressable key={t} style={[s.row,{width:screenWidth-safe.left-safe.right,paddingHorizontal:33}]} onPress={()=>{change({text:t});input.current?.focus()}}>
            <Icon name={i===0?'arrow.triangle.branch':i===1?'folder':'terminal'} size={15} color={colors.soft}/>
            <Text style={[s.drawerLabel,{flex:1,color:colors.soft}]}>{t}</Text>
            <Icon name="arrow.up.left" size={13} color={colors.muted}/>
          </Pressable>)}
      </ScrollView>}
    </>}
    <View style={!session ? {paddingHorizontal:sizes.margin,marginBottom:safe.bottom?-4:8,flexShrink:1} : {flexShrink:1}}>
    <ComposerCard client={client} id={key} session={session} input={input} disabled={disabled} connection={connection}
      quick={quick} send={()=>sending('queue')} steer={steer ? ()=>sending('steer') : undefined}
      hint={option ? '回答：'+option : undefined}
      attachments={!!photos.length && <DraftFiles client={client} photos={photos} available={available} remove={readOnly ? undefined : p=>{
        change({photos:photos.filter(f=>f!==p)}); storage.remove(p)
      }}/>}
      add={<Tap accessibilityLabel="添加内容" style={s.navButton} disabled={block} onPress={e=>{
        setAnchor(anchorAt(e)); Keyboard.dismiss();toggle('添加内容')
      }}><Icon name="plus" size={21}/></Tap>}
      field={{placeholder:quick?'也可以直接输入回答…':session?'继续对话…':'给 Clef 发送消息…',
        editable:!readOnly,value:draft.text,onFocus:()=>focus(true),onBlur:()=>focus(false),onChangeText:text=>{
          if(client.enhanced && text===draft.text+'@'){setAnchor(undefined);setSearch('');toggle('引用内容');return}
          change({text})
        }}}>
      <Tap accessibilityLabel={['选择模型',provider,model,strength,permission,execution?.fast && '快速模式'].filter(Boolean).join('，')}
        disabled={block} onPress={showModels} style={s.model}>
        <Text numberOfLines={1} style={[s.modelName,{maxWidth:modelWidth(available,suffix)}]}>{model}</Text>
        <View style={[s.row,{gap:4,paddingLeft:6,maxWidth:available-sizes.modelInset}]} onLayout={e=>measure(e.nativeEvent.layout.width)}>
          {capability?.fast && execution?.fast && <Icon name="bolt.fill" size={12}/>}
          {strength && <Text style={s.caption}>· {strength}</Text>}
          <Text style={s.caption}>·</Text>
          {execution?.permissionMode==='full-access' && <Icon name="checkmark.shield" size={14} color={colors.muted}/>}
          <Text style={[s.caption,{flexShrink:1}]}>{permission}</Text>
          {!block && <Icon name="chevron.down" size={10} color={colors.soft}/>}
        </View>
      </Tap>
    </ComposerCard>
    </View>
    {menu === '选择模型' ? <ModelSheet session={!!session} client={client} initial={execution} close={close} apply={choose}/> :
      !!menu && <Sheet modal={modal} title={menu} close={close} scrollable={menu !== '选择项目'} anchor={menu==='添加内容'?anchor:undefined}
        back={menu==='引用文件'||menu==='引用会话'?()=>setMenu(anchor?'添加内容':'引用内容'):undefined}>
      {(menu==='添加内容'||menu==='引用内容')&&<>
        {menu==='添加内容'&&<>
          <MenuItem icon="camera" title="拍照" onPress={()=>dismiss(()=>{close();void attach('camera')})}/>
          {preview().hasImage() && <MenuItem icon="doc.on.clipboard" title="粘贴图片" onPress={()=>dismiss(()=>{close();void attach('paste')})}/>}
          <MenuItem icon="photo" title="选择照片" onPress={()=>dismiss(()=>{close();void attach('library')})}/>
          {client.enhanced&&<MenuItem icon="paperclip" title="上传文件" onPress={()=>dismiss(()=>{close();void attach('files')})}/>}
        </>}
        {client.enhanced&&<>
          {menu==='添加内容' && <MenuBreak/>}
          {(source||selected)&&<MenuItem icon="doc.text" title="引用文件" onPress={()=>toggle('引用文件')}/>}
          <MenuItem icon="bubble.left.and.bubble.right" title="引用会话" onPress={()=>{setSearch('');toggle('引用会话')}}/>
          {menu==='引用内容'&&<MenuItem icon="at" title="输入 @" onPress={()=>{change({text:draft.text+'@'});close()}}/>}
          {menu==='添加内容'&&session&&client.canDecide&&!session.closed&&<><MenuBreak/>
            <MenuItem icon="arrow.triangle.branch" title="派发子会话" onPress={()=>dismiss(()=>{close();tools({kind:'delegate',session,text:draft.text})})}/>
          </>}
        </>}
      </>}
      {menu==='引用文件'&&<Lookup client={client} session={source} project={selected?.id} files choose={h=>append('@'+h.path+(h.line?':'+h.line:''))}/>}
      {menu==='引用会话'&&<>
        <TextInput placeholderTextColor={colors.muted} value={search} placeholder="按标题筛选" onChangeText={setSearch} style={s.input}/>
        <Text style={s.caption}>{loading?'正在读取…':'选中后将最近两轮摘要插入草稿，可编辑后发送。'}</Text>
        {!loading&&client.summary.sessions.filter(r=>!r.external&&!r.continuation&&r.session!==session?.session&&
          (client.local.chats?.[r.session]?.name||r.title).toLowerCase().includes(search.trim().toLowerCase())).map(r=>
          <Option key={r.session} title={client.local.chats?.[r.session]?.name||r.title} onPress={()=>brief(r,true)}/>)}
      </>}
      {menu==='切换执行端或模型服务'&&<>
        <View style={[s.inset,{marginBottom:10}]}>
          <Text style={s.caption}>当前会话</Text><Text style={s.text}>{sourceLabel(session?.execution)}</Text>
          <Text style={s.caption}>新会话</Text><Text style={s.text}>{sourceLabel(target)}</Text>
        </View>
        <Text style={s.muted}>将新建聊天，保留原会话和原草稿。可将以下内容一起带入新草稿，发送前请检查。</Text>
        <TextInput placeholderTextColor={colors.muted} style={[s.input,{minHeight:110,maxHeight:240}]} multiline editable={!loading} placeholder={loading?'正在生成摘要…':'可填写交接摘要'} value={summary} onChangeText={edit}/>
        <Button title="带入摘要" disabled={loading||!summary.trim()} onPress={()=>handoff(true)}/>
        <Button quiet title="不带摘要" onPress={()=>handoff(false)}/>
      </>}
      {menu === '选择项目' && <ProjectPicker client={client} project={project} labels={labels} close={close}/>}
    </Sheet>}
  </>
}
