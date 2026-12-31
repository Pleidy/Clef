import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Alert, Image, Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native'
import type { Execution } from '@clef/contracts'
import type { Client } from './client'
import type { Direct, DirectChoice } from './direct'
import type { DirectDraft } from './DirectModelSheet'
import { preview, pick, storage } from './storage'
import { active, ephemeralExecution, launchKey, routeName, type Draft, selectFiles, type Session } from './tasks'
import { Lookup, type ToolsPage } from './ChatTools'
import { DraftFiles, Outgoing } from './Outgoing'
import { ModelSheet } from './ModelSheet'
import { ProjectPicker, projectLabels, temporary } from './ProjectPicker'
import { currentModel, effortLevels } from './models'
import { Option, Sheet, MenuItem } from './Sheet'
import { BookmarkPicker } from './Bookmarks.tsx'
import { projectMemo, taskPrompt } from './project-memos'
import { AttachmentMenu } from './ChatMenus'
import { QuotaButton, QuotaWarning, useQuota } from './Quota'
import { ComposerCard } from './ComposerCard'
import { numberedOption, replyContext } from './conversation'
import { composerExecution, permissionLabel, type ApprovalMode } from './permissions'
import { colors, sizes } from './theme'
import { composerInset, modelWidth } from './layout'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Button, Icon, s, Tap } from './ui'

export function Composer({ client, session, tools, openQuota, focusRequest, connection, childrenButton, lightChat, direct, directInitial, switchDirect, settings, inTab }: {
  direct?:Direct,directInitial?:DirectDraft,switchDirect?(choice:DirectChoice):void,settings?():void
  openQuota():void,childrenButton?:ReactNode,lightChat?:boolean,inTab?:boolean, connection():void, focusRequest?:number, client: Client, session?: Session, tools(page:ToolsPage):void }) {
  const [menu, setMenu] = useState('')
  const [search, setSearch] = useState('')
  const { projects, routes } = client.local.catalog
  const labels = useMemo(() => projectLabels(projects), [projects])
  const ephemeral=client.activeEphemeral
  const bucket=ephemeral?'ephemeral':lightChat?'chat':'task'
  const drafts=ephemeral?.drafts ?? client.local.drafts
  const project = lightChat || ephemeral && !session ? temporary : session?.temporary ? temporary : session?.projectId ??
    (projects.some(p=>p.id===client.local.project) ? client.local.project : client.enhanced ? temporary : projects[0]?.id ?? client.local.project)
  const [target,destination]=useState<Execution>()
  const [targetPermission,setTargetPermission]=useState<ApprovalMode>()
  const [summary,edit]=useState('')
  const [loading,wait]=useState(false)
  const source=session
  function append(text:string){
    const latest=drafts[key]??draft
    change({text:[latest.text,text].filter(Boolean).join('\n')})
    close()
  }
  async function brief(row:Session,insert=false){
    const host=client.local
    wait(true)
    try{
      const info=await client.tool({kind:'info',session:row.session})
      if(host!==client.local || client.activeEphemeral!==ephemeral)return
      const text=['@'+(client.local.chats?.[row.session]?.name||row.title),...info.turns.slice(-2).map((t:any)=>
        [t.input?.slice(0,1000),t.result?.slice(0,1400)].filter(Boolean).join('\n'))].join('\n')
      if(insert)append(text);else edit(text)
    }catch{if(host===client.local)Alert.alert('无法读取会话摘要','请检查连接或手动填写。')}finally{wait(false)}
  }
  function handoff(include:boolean){
    if(!target)return
    if(project && !ephemeral)client.project(project)
    const fresh=client.activeEphemeral?.key ?? launchKey(project)
    const existing=client.drafts[fresh]
    client.draft(fresh,{...existing,project,execution:target,selectedProfile:target.profile,requestedPermission:targetPermission,
      text:[existing?.text,include&&summary.trim(),draft.text].filter(Boolean).join('\n\n')})
    close()
    client.newChat=true
    client.view()
  }
  const selected = projects.find(p => p.id === project)
  const memo=useMemo(()=>!session && bucket==='task' && selected?projectMemo(selected.id):undefined,[session,bucket,selected?.id,client.local])
  const [skipMemo,skip]=useState<string>()
  const key = session?.session ?? ephemeral?.key ?? launchKey(project,!!lightChat)
  useLayoutEffect(()=>{
    if(!session && !ephemeral){
      client.launchKey=key
      return ()=>{client.launchKey=undefined}
    }
  },[client,session,ephemeral,key])
  const draft = useSyncExternalStore(client.subscribeDraft,()=>drafts[key]) ?? { text: '' }
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [focused, focus] = useState(false)
  const value = !focused && !draft.text.trim() ? '' : draft.text
  useEffect(()=>{
    if(value!==draft.text)client.draft(key,{...draft,text:value})
  },[client,key,draft,value])
  const [fromAdd,setFromAdd]=useState(false)
  function showAttachments(){
    Keyboard.dismiss()
    setFromAdd(true)
    setMenu('添加内容')
  }
  const lastFocus = useRef(focusRequest)
  useEffect(() => {
    if (lastFocus.current === focusRequest) return
    lastFocus.current = focusRequest
    input.current?.focus()
  }, [focusRequest])
  const remembered = client.local.lastModel?.[bucket]
  const { selectedProfile, requestedPermission } = !session && !draft.execution && remembered ? remembered : draft
  const base = composerExecution(client.local.catalog, draft, session, remembered)
  const execution = ephemeral && !session && base ? ephemeralExecution(base,requestedPermission) : base
  const current = routes?.find(r => r.id === execution?.routeId)
  const capability = currentModel(current, execution)
  const levels = effortLevels(capability)
  const needsCatalog = !!current && !current.failed && (!current.models || current.models.some(m => m.serviceId))
  useEffect(() => {
    if (client.online && current && needsCatalog) client.requestModels(current.id)
  }, [client, current?.id, needsCatalog, client.online])
  const photos = draft.photos ?? []
  const readOnly = client.device?.access === 'readOnly'
  const modelFields = { execution, selectedProfile, requestedPermission }
  const change = (fields: Partial<Draft>) => client.draft(key, { ...draft, project, ...modelFields, ...fields })
  const toggle = (name: string) => setMenu(menu === name ? '' : name)
  const block = readOnly
  const [answer, setAnswer] = useState<{key:string,id:string}>()
  const sending = (mode: 'steer' | 'queue') => {
    if (disabled) return
    Keyboard.dismiss()
    setMenu('')
    if (!session && execution) client.rememberModel(bucket, { execution, selectedProfile, requestedPermission })
    const id = client.send({ ...draft, text:taskPrompt(draft.text,attached), project: project || undefined, ...modelFields }, session, undefined, mode, key)
    if(id)skip(undefined)
    if (quick && id) setAnswer({key:quick.key,id})
  }
  const [importing,setImporting]=useState(false)
  async function attach(source: Parameters<typeof pick>[0]) {
    const host = client.local
    const target = client.attachmentTarget(key)
    setImporting(true)
    try {
      const added = await pick(source)
      if (!added.length) return
      if (client.local !== host || client.activeEphemeral!==ephemeral) {
        for (const item of added) if ('file' in item) storage.remove(item)
        return
      }
      if(ephemeral)for(const item of added)if('file' in item)storage.temporary(item,client.current!.deviceId)
      const id=target()
      const current = drafts[id] ?? (id===key ? draft : {text:''})
      const {photos, errors} = selectFiles(current.photos ?? [], added, storage.remove)
      client.draft(id, { ...(id===key ? {project,...modelFields} : {}), ...current, photos })
      if (errors.length) Alert.alert('已跳过以下附件', errors.join('\n'))
    } catch (error) { client.issue(error instanceof Error && error.message.includes('相机') ? error.message : '附件读取失败，请重新选择。') }
    finally { setImporting(false) }
  }
  function close() { setMenu('') }
  const adding=menu==='添加内容'
  const chooseFile=(source:Parameters<typeof pick>[0])=>()=>{close();void attach(source)}
  const referenceFile=()=>toggle('引用文件')
  const referenceSession=()=>{setSearch('');toggle('引用会话')}
  const choose = (preset: Execution, permission?: ApprovalMode) => {
    if (session && (!session.execution || session.execution.routeId !== preset.routeId || session.execution.serviceId!==preset.serviceId)) {
      destination(preset)
      setTargetPermission(permission)
      edit('')
      setMenu('切换执行端或模型服务')
      if(client.enhanced)void brief(session)
      return
    }
    const saved = { execution: preset, selectedProfile: preset.profile,
      requestedPermission: permission ?? (execution?.routeId === preset.routeId ? requestedPermission : undefined) }
    change({ ...saved, override: !!session })
    if (!session) client.rememberModel(bucket, saved)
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
  const available=screenWidth-safe.left-safe.right-20
  const quota=useQuota(client,execution && {...execution,model:execution.model ?? current?.defaultModel})
  const modelSpace=screenWidth-safe.left-safe.right-28-(quota?56:0)
  const [suffix,measure]=useState(0)
  // The launch draft clears before the first upload finishes. The session row
  // may also arrive after the receipt, while the confirmed input is already available.
  const launching = !session && (!!client.selected || client.local.messages.some(m=>m.key===key))
  const suggestions = !focused && !value && !photos.length
  const provider = routeName(client.local.catalog, execution?.routeId ?? session?.provider ?? '执行端')
  const strength = levels.length === 1 ? levels[0] : effort
  const permission = ephemeral && execution?.permissionMode==='read-only' ? '临时只读' : !execution?.permissionMode ? '选择权限' : execution.permissionMode === 'full-access' ? '完全访问' : permissionLabel(execution.permissionMode)
  const history = session && client.timeline
  const pending = useMemo(()=>history && replyContext(history).pending,[history,history?.revision,history?.activityVersion])
  const replyKey = pending && JSON.stringify([key,pending.turnId,pending.group.id])
  const reply = replyKey && client.replyState(replyKey)
  const attached=!launching && memo?.autoAttach && memo.text.trim() && skipMemo!==key?memo:undefined
  const answering = answer && answer.key===replyKey && client.local.messages.some(m=>m.id===answer.id && !m.failure)
  const quick = session && client.showQuestions(session) && pending && replyKey && reply && !reply.sent && !reply.pending && !answering ? {...pending,key:replyKey} : undefined
  const option = numberedOption(draft.text,quick?.group)
  const queued = !!session && active(session)
  const steer = client.online && queued && client.timeline?.steer && !draft.override
  const disabled = importing || block || !session && !execution?.permissionMode || !draft.text.trim() && !photos.length
  return <>
    {ephemeral && !session && !launching && <View style={{flex:1}}/>}
    {launching && <ScrollView key={key} style={{flex:1}} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{paddingHorizontal:sizes.margin,paddingTop:25,paddingBottom:12,gap:12}}>
      <Outgoing client={client} id={key}/>
    </ScrollView>}
    {!ephemeral && !session && !launching && <>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentContainerStyle={{ flexGrow: 1, alignItems:'center', justifyContent:'center', paddingVertical:12 }}>
        <Image source={require('../icon.png')} style={s.hero}/>
        <Text style={[s.heading,s.greeting]}>{lightChat?'想聊点什么？':'想做点什么？'}</Text>
        {lightChat ? <Text style={s.muted}>使用 Mac 模型聊天，无需选择项目</Text> : <Pressable onPress={() => { Keyboard.dismiss(); toggle('选择项目') }} style={[s.row, { minHeight:48,maxWidth:'94%',gap:6 }]}>
          <Icon name={project===temporary ? 'desktopcomputer' : 'folder'} size={15} color={colors.muted}/>
          <Text numberOfLines={1} style={[s.muted,{flexShrink:1}]}>{project===temporary?'临时工作区':(project && labels.get(project)) ?? selected?.name ?? project ?? '选择项目'}</Text>
          <Icon name="chevron.down" color={colors.muted} size={10}/>
        </Pressable>}
      </ScrollView>
      {!lightChat && suggestions && !block && <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        style={{flexGrow:0, minHeight:48,marginBottom:14}} keyboardShouldPersistTaps="handled">
        {['检查最近的代码变更','帮我熟悉这个项目','运行测试并修复失败项'].map((t,i)=>
          <Pressable key={t} style={[s.row,{width:screenWidth-safe.left-safe.right,paddingHorizontal:33}]} onPress={()=>{change({text:t});input.current?.focus()}}>
            <Icon name={i===0?'arrow.triangle.branch':i===1?'folder':'terminal'} size={15} color={colors.soft}/>
            <Text style={[s.drawerLabel,{flex:1,color:colors.soft}]}>{t}</Text>
            <Icon name="arrow.up.left" size={13} color={colors.muted}/>
          </Pressable>)}
      </ScrollView>}
    </>}
    <View style={!session ? {backgroundColor:colors.rail,paddingBottom:inTab?0:composerInset(safe.bottom),flexShrink:1} : {flexShrink:1}}>
    {execution && <QuotaWarning key={execution.routeId} client={client} route={execution.routeId} rows={quota?.rows} open={openQuota}/>}
    {attached && <Pressable style={[s.row,{alignSelf:'flex-start',paddingHorizontal:14,paddingVertical:6,gap:6}]}
      accessibilityLabel="本次不附带项目备忘" onPress={()=>skip(key)}>
      <Icon name="note.text" size={13} color={colors.green}/><Text style={s.caption}>已附带项目备忘</Text>
      <Icon name="xmark" size={11} color={colors.muted}/>
    </Pressable>}
    <ComposerCard client={client} id={key} session={session} input={input} childrenButton={childrenButton} importing={importing} disabled={disabled} connection={connection}
      quick={quick} send={()=>sending('queue')} steer={steer ? ()=>sending('steer') : undefined}
      hint={importing ? '正在导入附件…' : option ? '回答：'+option : undefined}
      attachments={!!photos.length && <DraftFiles client={client} photos={photos} available={available} remove={readOnly ? undefined : p=>{
        change({photos:photos.filter(f=>f!==p)}); storage.remove(p)
      }}/>}
      add={<Tap accessibilityLabel={adding?'收起添加菜单':'添加内容'} accessibilityState={{expanded:adding}}
        style={[s.navButton,{width:34,height:40}]} disabled={block || importing} onPress={adding?close:showAttachments}>
        <Icon name={adding?'xmark.circle':'plus.circle'} size={28}/></Tap>}
      field={{placeholder:quick?'也可以直接输入回答…':session?'继续对话…':ephemeral?'发送临时消息…':'给 Clef 发送消息…',
        editable:!readOnly,value,onFocus:()=>{focus(true);close()},onBlur:()=>focus(false),onChangeText:text=>{
          if(client.enhanced && text===draft.text+'@'){setFromAdd(false);setSearch('');toggle('引用内容');return}
          change({text})
        }}}>
      <View style={[s.row,{gap:0,justifyContent:'space-between'}]}>
        <Tap accessibilityLabel={['选择模型',provider,model,strength,permission,execution?.fast && '快速模式'].filter(Boolean).join('，')}
          disabled={block} onPress={showModels} style={[s.model,{flexShrink:1,maxWidth:modelSpace}]}>
          <Text numberOfLines={1} style={[s.modelName,!session && {maxWidth:modelWidth(modelSpace,suffix)}]}>{model}</Text>
          <View style={[s.row,{gap:4,paddingLeft:6},{maxWidth:modelSpace-sizes.modelInset}]}
            onLayout={session?undefined:e=>measure(e.nativeEvent.layout.width)}>
            {capability?.fast && execution?.fast && <Icon name="bolt.fill" size={12}/>}
            {strength && <Text style={s.modelName}>· {strength}</Text>}
            <Text style={s.modelName}>·</Text>
            {execution?.permissionMode==='full-access' && <Icon name="checkmark.shield" size={14} color={colors.muted}/>}
            <Text numberOfLines={1} style={s.modelName}>{permission}</Text>
            {!block && <Icon name="chevron.down" size={10} color={colors.soft}/>}
          </View>
        </Tap>
        {quota && <QuotaButton key={quota.key} name={capability?.serviceName || provider} rows={quota.rows}/>}
      </View>
    </ComposerCard>
      {adding && <ScrollView keyboardShouldPersistTaps="handled" style={{flexGrow:0,maxHeight:260,backgroundColor:colors.rail,borderTopWidth:.5,borderColor:colors.line}}><AttachmentMenu camera={chooseFile('camera')} library={chooseFile('library')}
        files={client.enhanced ? chooseFile('files') : undefined}
        paste={preview().hasImage() ? chooseFile('paste') : undefined}
        fileReference={client.enhanced && (source||selected) ? referenceFile : undefined}
        bookmark={()=>setMenu('引用收藏')}
        sessionReference={client.enhanced ? referenceSession : undefined}
        model={showModels} search={client.enhanced ? ()=>{close();tools({kind:'search',session})}:undefined}
        delegate={client.enhanced && session && client.canDecide && !session.closed ?
          ()=>{close();tools({kind:'delegate',session,text:draft.text})} : undefined}/></ScrollView>}

    </View>
    {menu === '选择模型' ? <ModelSheet session={!!session} client={client} initial={execution} close={close} apply={choose}
      direct={direct} directInitial={directInitial} switchDirect={switchDirect} settings={settings}/> :
      !!menu && !adding && <Sheet title={menu} close={close} height={menu==='引用收藏'?'78%':undefined} scrollable={menu !== '选择项目' && menu!=='引用收藏'}
        back={menu==='引用文件'||menu==='引用会话' ? (fromAdd ? showAttachments : ()=>setMenu('引用内容')) : undefined}>
      {menu==='引用收藏' && <BookmarkPicker insert={append}/>}
      {menu==='引用内容' && client.enhanced && <>
        <MenuItem icon="star" title="引用收藏" onPress={()=>setMenu('引用收藏')}/>
        {(source||selected)&&<MenuItem icon="doc.text" title="引用文件" onPress={referenceFile}/>}
        <MenuItem icon="bubble.left.and.bubble.right" title="引用会话" onPress={referenceSession}/>
        <MenuItem icon="at" title="输入 @" onPress={()=>{change({text:draft.text+'@'});close()}}/>
      </>}
      {menu==='引用文件'&&<Lookup client={client} session={source} project={selected?.id} files choose={h=>append('@'+h.path+(h.line?':'+h.line:''))}/>}
      {menu==='引用会话'&&<>
        <TextInput placeholderTextColor={colors.muted} value={search} placeholder="按标题筛选" onChangeText={setSearch} style={s.input}/>
        <Text style={s.caption}>{loading?'正在读取…':'选中后将最近两轮摘要插入草稿，可编辑后发送。'}</Text>
        {!loading&&client.visibleSummary.sessions.filter(r=>!r.external&&!r.continuation&&r.session!==session?.session&&
          (client.local.chats?.[r.session]?.name||r.title).toLowerCase().includes(search.trim().toLowerCase())).map(r=>
          <Option key={r.session} title={client.local.chats?.[r.session]?.name||r.title} onPress={()=>brief(r,true)}/>)}
      </>}
      {menu==='切换执行端或模型服务'&&<>
        <View style={[s.inset,{marginBottom:10}]}>
          <Text style={s.caption}>当前会话</Text><Text style={s.text}>{sourceLabel(session?.execution)}</Text>
          <Text style={s.caption}>新会话</Text><Text style={s.text}>{sourceLabel(target)}</Text>
        </View>
        <Text style={s.muted}>{ephemeral?'切换后将在新的临时会话中继续，重置时一并清除。':'将新建聊天，保留原会话和原草稿。'}可将以下内容一起带入新草稿，发送前请检查。</Text>
        <TextInput placeholderTextColor={colors.muted} style={[s.input,{minHeight:110,maxHeight:240}]} multiline editable={!loading} placeholder={loading?'正在生成摘要…':'可填写交接摘要'} value={summary} onChangeText={edit}/>
        <Button title="带入摘要" disabled={loading||!summary.trim()} onPress={()=>handoff(true)}/>
        <Button quiet title="不带摘要" onPress={()=>handoff(false)}/>
      </>}
      {menu === '选择项目' && <ProjectPicker client={client} project={project} labels={labels} close={close}/>}
    </Sheet>}
  </>
}
