import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { easeLayout, useDismissal } from './Motion'
import { Alert, Image, Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native'
import type { Execution } from '@clef/contracts'
import type { Client } from './client'
import { preview, pick, storage } from './storage'
import { active, launchKey, routeName, type Draft, selectFiles, type Session } from './tasks'
import { Lookup, type ToolsPage } from './ChatTools'
import { DraftFile, Outgoing } from './Outgoing'
import { ModelSheet } from './ModelSheet'
import { ProjectPicker, projectLabels, temporary } from './ProjectPicker'
import { currentModel, effortLevels } from './models'
import { Option, Sheet, MenuItem, MenuBreak, anchorAt, type Anchor } from './Sheet'
import { PermissionChoices } from './PermissionChoices'
import { composerExecution, permissionLabel } from './permissions'
import { colors } from './theme'
import { Button, Icon, s } from './ui'

export function Composer({ client, session, tools, focusRequest }: { focusRequest?:number, client: Client, session?: Session, tools(page:ToolsPage):void }) {
  const {modal,dismiss}=useDismissal()
  const [menu, setMenu] = useState('')
  const [search, setSearch] = useState('')
  const { projects, routes } = client.local.catalog
  const labels = useMemo(() => projectLabels(projects), [projects])
  const project = session?.temporary ? temporary : session?.projectId ??
    (projects.some(p=>p.id===client.local.project) ? client.local.project : client.enhanced ? temporary : projects[0]?.id ?? client.local.project)
  const [target,destination]=useState<Execution>()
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
    client.draft(fresh,{...existing,project,execution:target,selectedProfile:target.profile,requestedPermission:undefined,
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
  const sending = (mode: 'steer' | 'queue' = 'queue') => {
    if (disabled) return
    easeLayout()
    Keyboard.dismiss()
    setMenu('')
    client.send({ ...draft, project: project || undefined, execution }, session, undefined, mode)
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
  const choose = (preset: Execution) => {
    if (session && (!session.execution || session.execution.routeId !== preset.routeId || session.execution.serviceId!==preset.serviceId)) {
      destination(preset)
      edit('')
      setMenu('切换执行端或模型服务')
      if(client.enhanced)void brief(session)
      return
    }
    change({ execution: preset, selectedProfile: preset.profile, override: !!session,
      requestedPermission: execution?.routeId === preset.routeId ? draft.requestedPermission : undefined })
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
  const expanded = focused || !!draft.text || !!photos.length || menu === '执行权限'
  const provider = routeName(client.local.catalog, execution?.routeId ?? session?.provider ?? '执行端')
  const strength = levels.length === 1 ? levels[0] : effort
  const permission = !execution?.permissionMode ? '选择权限' : execution.permissionMode === 'full-access' ? '完全访问' : permissionLabel(execution.permissionMode)
  const stopping=session && client.stopping(session)
  const queued = !client.online || !!session && active(session)
  const steer = client.online && queued && client.timeline?.steer && !draft.override
  const disabled = block || !session && !execution?.permissionMode || !draft.text.trim() && !photos.length
  return <>
    {!session && <>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentContainerStyle={{ flexGrow: 1, alignItems:'center', justifyContent:'center', paddingVertical:12 }}>
        <Image source={require('../icon.png')} style={{ width:52, height:52, borderRadius:13, marginBottom:20 }}/>
        <Text style={[s.heading,{fontSize:24}]}>想做点什么？</Text>
        <Pressable onPress={() => { Keyboard.dismiss(); toggle('选择项目') }} style={[s.row, { minHeight:48,maxWidth:'94%',gap:6 }]}>
          <Icon name={project===temporary ? 'desktopcomputer' : 'folder'} size={15} color={colors.muted}/>
          <Text numberOfLines={1} style={[s.muted,{flexShrink:1}]}>{project===temporary?'临时工作区':(project && labels.get(project)) ?? selected?.name ?? project ?? '选择项目'}</Text>
          <Icon name="chevron.down" color={colors.muted} size={10}/>
        </Pressable>
        <Outgoing client={client} id={key}/>
      </ScrollView>
      {!expanded && !block && <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        style={{flexGrow:0, height:48}} keyboardShouldPersistTaps="handled">
        {['检查最近的代码变更','帮我熟悉这个项目','运行测试并修复失败项'].map((t,i)=>
          <Pressable key={t} style={[s.row,{width:screenWidth,paddingHorizontal:30}]} onPress={()=>{change({text:t});input.current?.focus()}}>
            <Icon name={i===0?'arrow.triangle.branch':i===1?'folder':'terminal'} size={15} color={colors.soft}/>
            <Text style={[s.drawerLabel,{flex:1,color:colors.soft}]}>{t}</Text>
            <Icon name="arrow.up.left" size={13} color={colors.muted}/>
          </Pressable>)}
      </ScrollView>}
    </>}
    <View style={{ paddingHorizontal: expanded ? 12 : 16, gap: 4, paddingTop: 6 }}>
      {client.online && !routes && <Text style={[s.caption, { paddingHorizontal: 6 }]}>连接新版电脑端可查看完整模型、执行过程和附件。</Text>}
      {readOnly ? <Text style={s.caption}>这台手机仅可查看</Text> : !client.online &&
        <Text style={s.caption}>连上电脑后发送</Text>}
      <View style={{ borderRadius: 27, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
        boxShadow: '0 3px 15px rgba(0,0,0,.07)', paddingTop: expanded ? 10 : 3, paddingHorizontal: 4, paddingBottom: 3, minHeight: 52, justifyContent: 'center' }}>
        {photos.length > 0 && <ScrollView horizontal keyboardShouldPersistTaps="handled" style={{flexGrow:0,marginHorizontal:10}} contentContainerStyle={{gap:8}}>
          {photos.map(p => <DraftFile key={p.file} client={client} photos={photos} photo={p} remove={readOnly ? undefined : () => {
            change({ photos: photos.filter(f => f !== p) }); storage.remove(p)
          }}/>)}
        </ScrollView>}
        <View style={{flexDirection:expanded?'column':'row',alignItems:expanded?'stretch':'center'}}>
          <TextInput ref={input} accessibilityLabel="聊天内容" placeholder={session ? '继续对话…' : '给 Clef 发送消息…'}
            editable={!readOnly} value={draft.text} onFocus={()=>{if(!expanded)easeLayout();focus(true)}} onBlur={()=>{if(!draft.text&&!photos.length)easeLayout();focus(false)}} onChangeText={text => {
              if(!block && client.enhanced && text===draft.text+'@'){setAnchor(undefined);setSearch('');toggle('引用内容');return}
              change({ text })
            }} multiline style={[s.text,{paddingTop:4,paddingBottom:4,maxHeight:112}, expanded ?
              {paddingHorizontal:12,minHeight:35} : {flex:1,marginLeft:44,marginRight:44,minHeight:44,paddingVertical:12}]}/>
          <View pointerEvents="box-none" style={[s.row,{justifyContent:'space-between',gap:2},
            !expanded && {position:'absolute',left:0,right:0,top:0,bottom:0}]}>
            <Pressable accessibilityLabel="添加内容" style={s.tap} disabled={block} onPress={e=>{
              setAnchor(anchorAt(e)); Keyboard.dismiss();toggle('添加内容')
            }}><Icon name="plus" size={20}/></Pressable>
            <View pointerEvents="none" style={{flex:1}}/>
            {expanded && !readOnly && <Pressable style={s.tap} onPress={()=>toggle('执行权限')} accessibilityLabel={'执行权限，'+permission}>
              <View style={[s.row,{gap:5,paddingHorizontal:11,height:30,borderRadius:15,backgroundColor:colors.rail}]}>
                <Icon name="checkmark.shield" size={13} color={colors.soft}/><Text style={[s.caption,{fontWeight:'500'}]}>{permission}</Text>
                <Icon name="chevron.down" size={9} color={colors.soft}/>
              </View>
            </Pressable>}
            <Pressable accessibilityLabel={queued ? '排队发送' : '发送消息'} style={s.tap} disabled={disabled} onPress={()=>sending()}
              accessibilityRole="button" accessibilityHint={steer ? '轻点排队，长按可选择插话或排队' : undefined}
              accessibilityActions={steer ? [{name:'steer',label:'插话'},{name:'queue',label:'排队'}] : undefined}
              onAccessibilityAction={e=>sending(e.nativeEvent.actionName === 'steer' ? 'steer' : 'queue')}
              onLongPress={client.online && queued ? ()=>Alert.alert('发送方式', undefined, [
                ...(steer ? [{text:'插话',onPress:()=>sending('steer')}] : []),
                {text:'排队',onPress:()=>sending()}, {text:'取消',style:'cancel'},
              ]) : undefined}>
              <View style={[s.circle,{width:34,height:34,backgroundColor:disabled ? colors.selection : colors.send}]}>
                <Icon name={queued?'clock':'arrow.up'} color={disabled?colors.muted:'#fff'} size={18}/>
              </View>
            </Pressable>
          </View>
        </View>
      </View>
      <View style={[s.row,{marginTop:-4,gap:4}]}>
        <ScrollView horizontal style={{flex:1}} contentContainerStyle={{flexGrow:1}}
          keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}>
          <Pressable accessibilityRole="button" accessibilityLabel={['选择模型',provider,model,strength].filter(Boolean).join('，')}
            disabled={block} onPress={showModels} style={[s.row,{flexGrow:1,minHeight:44,gap:4,paddingLeft:expanded?19:15,paddingRight:8}]}>
            <Icon name="cpu" size={12} color={colors.muted}/>
            <Text numberOfLines={1} style={[s.caption,{fontSize:12,lineHeight:16,color:colors.muted}]}>{provider} · <Text style={{color:colors.ink,fontWeight:'500'}}>{model}</Text>{strength ? ' · '+strength : ''}</Text>
            {capability?.fast && execution?.fast && <Icon name="bolt.fill" size={12}/>}
            {!block && <Icon name="chevron.down" size={9} color={colors.muted}/>}
          </Pressable>
        </ScrollView>
        {session?.canContinue && !stopping && !readOnly && <Pressable style={s.tap} accessibilityRole="button"
          onPress={()=>client.continueSession(session)}><Text style={s.kicker}>继续</Text></Pressable>}
        {session && (active(session)||stopping) && !readOnly && <Pressable accessibilityRole="button" disabled={stopping} style={[s.tap,{minHeight:44,paddingHorizontal:8}]} onPress={() =>
          Alert.alert('停止当前任务？',session.title,[{text:'取消'},{text:'停止',style:'destructive',onPress:()=>client.stop(session)}])}>
          <Text style={[s.caption,{color:colors.red}]}>{stopping?'停止中…':'停止任务'}</Text></Pressable>}
      </View>
    </View>
    {menu === '选择模型' ? <ModelSheet client={client} initial={execution} close={close} apply={choose}/> :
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
        <TextInput value={search} placeholder="按标题筛选" onChangeText={setSearch} style={s.input}/>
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
        <TextInput style={[s.input,{minHeight:110,maxHeight:240}]} multiline editable={!loading} placeholder={loading?'正在生成摘要…':'可填写交接摘要'} value={summary} onChangeText={edit}/>
        <Button title="带入摘要" disabled={loading||!summary.trim()} onPress={()=>handoff(true)}/>
        <Button quiet title="不带摘要" onPress={()=>handoff(false)}/>
      </>}
      {menu === '选择项目' && <ProjectPicker client={client} project={project} labels={labels} close={close}/>}
      {menu === '执行权限' && (readOnly || !execution || session && !routes ? <Text style={s.text}>{
        readOnly ? '当前手机仅有只读权限。' : session ? '请连接新版电脑端以修改当前会话权限。' : '请先选择执行端。'
      }</Text> : <PermissionChoices execution={execution} session={!!session} close={close}
        change={mode => {
          change({ execution: { ...execution, permissionMode: mode }, override: !!session, requestedPermission: mode })
          close()
        }}/>)}
    </Sheet>}
  </>
}
