import { Transition } from './Transitions'
import { BlurView } from 'expo-blur'
import { localPreview } from './preview'
import { useSecurity } from './security'
import { shortcut, taskNotifications } from './notifications'
import { useRef, useCallback, useEffect, useReducer, useState, useMemo } from 'react'
import { Alert, StyleSheet, AppState, Image, Linking, Pressable, ScrollView, StatusBar, Text, TextInput, View, useColorScheme } from 'react-native'
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChatPreview } from './ChatPreview'
import { RemoteControl } from './RemoteControl'
import { VisualEffects, KeyboardPadding } from './Motion'
import { Dock } from './Reader'
import { messageLink } from './reading'
import { ChatTools, type ToolsPage } from './ChatTools'
import { ProjectsTab } from './ProjectsTab'
import type { Execution } from '@clef/contracts'
import { Direct, defaultServiceModel, type DirectChoice } from './direct'
import { composerExecution, type ApprovalMode } from './permissions'
import { DirectModelSettings } from './DirectModelSettings'
import { DirectChat } from './DirectChat'
import { ChatTab } from './ChatTab'
import { ChatList } from './ChatList'
import { TabBar, type Tab } from './TabBar'
import { QuotaScreen } from './Quota'
import { MeTab } from './MeTab'
import { EphemeralChat } from './EphemeralChat'
import { CameraView, useCameraPermissions } from 'expo-camera'
import Constants from 'expo-constants'
import { modelName } from 'expo-device'
import { addNetworkStateListener, getNetworkStateAsync, NetworkStateType } from 'expo-network'
import { Client } from './client'
import { Sheet } from './Sheet'
import { active, ephemeralExecution } from './tasks'
import { colors, sizes } from './theme'
import { storage, preview } from './storage'
import { ExternalChat } from './ExternalChat'
import { PictureConnection } from './Pictures'
import { ContentClient } from './FileLinks'
import { Composer } from './Composer'
import { DispatchButton, DispatchPanel } from './DispatchPanel'
import { dispatches, openList, type TaskList } from './dispatch'
import { Task, Decisions } from './Session'
import { Button, Icon, ink, muted, s, Tap } from './ui'
import { phoneName } from './transport'

function Pair({ client }: { client: Client }) {
  const [link, setLink] = useState('')
  const [paste, setPaste] = useState(false)
  const [camera, setCamera] = useState(false)
  const [permission, request] = useCameraPermissions()
  const check = client.check
  if (client.connecting) return <>
    <View style={{ alignItems: 'center', paddingTop: 60, gap: 15 }}>
      <View style={s.circle}><Icon name="lock.shield" size={25}/></View>
      <Text style={s.heading}>{check ? '核对配对码' : '正在连接'}</Text>
      <Text style={s.text}>{client.current?.name}</Text>
    </View>
    {check && <View style={[s.panel, { gap: 20, marginTop: 18 }]}>
      <Text style={[s.caption, { textAlign: 'center' }]}>请确认电脑上也显示以下六位数字</Text>
      <Text style={{ fontSize: 44, fontWeight: '600', fontVariant: ['tabular-nums'], textAlign: 'center', letterSpacing: 4, color: ink }}>
        {check.code.slice(0, 3)} {check.code.slice(3)}
      </Text>
      <Button title={check.waiting ? '等待电脑允许…' : '数字一致，确认配对'} disabled={check.waiting} onPress={check.confirm}/>
    </View>}
    <Button title={check ? '数字不一致，取消' : '取消'} quiet onPress={() => client.disconnect()}/>
    <Text style={[s.caption, { textAlign: 'center' }]}>只有两端都确认后，电脑才会允许此设备访问。</Text>
  </>
  return <>
    <View style={{ alignItems: 'center', paddingTop: camera ? 0 : 45, paddingBottom: 18, gap: 18 }}>
      {!camera && <View style={{ width: 244, height: 163, justifyContent: 'center', alignItems: 'center' }}>
        <View style={{ width: 192, height: 122, borderRadius: 12, borderWidth: 6, borderColor: '#222638',
          backgroundColor: '#314c76', alignItems: 'center', justifyContent: 'center' }}>
          <Image source={require('../icon.png')} style={{ width: 52, height: 52, borderRadius: 13 }}/>
        </View>
        <View style={{ width: 224, height: 8, backgroundColor: '#adb6c9', borderRadius: 6, marginTop: -4 }}/>
        <View style={{ position: 'absolute', bottom: 0, right: 6, width: 55, height: 108, borderRadius: 13,
          borderWidth: 4, borderColor: '#222638', backgroundColor: '#e7efff', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="qrcode.viewfinder" color="#304875" size={26}/>
        </View>
      </View>}
      <Text style={s.heading}>连接你的电脑</Text>
      <Text style={[s.text, { textAlign: 'center', color: muted }]}>在电脑端 Clef 选择「添加手机」，{'\n'}通过同一局域网或 Tailscale 扫码配对。</Text>
    </View>
    {camera && permission?.granted && <CameraView style={{ height: 240 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
      onBarcodeScanned={({ data }) => { setCamera(false); client.pair(data) }}/>}
    <View style={{ gap: 12 }}>
      <Button title={camera ? '关闭相机' : '扫描配对二维码'} icon="qrcode.viewfinder" onPress={async () => {
        if (camera) setCamera(false)
        else if (permission?.granted || (await request()).granted) { setPaste(false); setCamera(true) }
        else client.issue('相机权限被拒绝。请前往系统设置，或粘贴邀请链接。')
      }}/>
      {permission && !permission.granted && !permission.canAskAgain && <Button title="去系统设置" onPress={() => void Linking.openSettings()}/>}
      <Pressable style={[s.row, s.tap]} onPress={() => { setCamera(false); setPaste(!paste) }}>
        <Icon name="link" size={17}/><Text style={s.text}>使用邀请链接</Text>
      </Pressable>
      {paste && <>
      <TextInput placeholderTextColor={colors.muted} style={s.input} autoCorrect={false} autoCapitalize="none" placeholder="配对链接" secureTextEntry value={link} onChangeText={setLink}/>
      <Button title="使用链接配对" quiet disabled={!link} onPress={() => { client.pair(link); setLink('') }}/></>}
    </View>
    <View style={[s.row, { alignSelf: 'center' }]}><Icon name="lock.shield" size={17}/>
      <Text style={s.caption}>端到端加密 · 两端确认</Text></View>
  </>
}

function Screens() {
  const [, changed] = useReducer(x => x + 1, 0)
  const [client] = useState(() => new Client(changed, storage, phoneName(modelName, Constants.deviceName)))
  const [tab,setTab]=useState<Tab>('会话')
  const [direct]=useState(()=>new Direct(changed))
  const security=useSecurity()
  const [shareKey,refreshDraft]=useReducer(n=>n+1,0)
  const openTemporary=useRef<()=>void>(undefined)
  const enabled=!!security.prefs.notifications
  useEffect(()=>{
    const events=taskNotifications()
    events.update(client.visibleSummary,false)
    client.onSummary=value=>events.update(value,enabled)
    return ()=>{client.onSummary=undefined;events.dispose()}
  },[client,client.current?.deviceId,enabled])
  const services=client.local.catalog.modelServices
  useEffect(()=>{
    if(client.online && client.supportsServices && services)direct.sync(client.current!.host,services)
  },[services,client.online,direct,client])
  const [quota,showQuota]=useState(false)
  const [settings,showSettings]=useState(false)
  const [todo,showTodo]=useState(false)
  const [pairMode,setPairMode]=useState(false)
  useEffect(() => {
    let alive=true
    const loaded=client.load()
    const open = async ({ url }: { url: string }) => {
      await loaded
      if (!alive) return
      const target=messageLink(url)
      const action=shortcut(url)
      if(action || target?.session || url.startsWith('clef://pair#') || url.startsWith('clef://web#')){
        if(client.ephemeralOpen)client.closeEphemeral()
        if(direct.active)direct.open()
        showSettings(false)
        showQuota(false)
      }
      if(action){
        leave()
        showConnection(false)
        control(undefined)
        setPairMode(false)
        setTab(action.kind==='share'?'聊天':'会话')
        showTodo(action.kind==='todo')
        if(action.kind==='ephemeral')openTemporary.current?.()
        if(action.kind==='share'){
          const draft=direct.drafts.get('chat')
          direct.setDraft('chat',{...draft,text:[draft?.text,action.text].filter(Boolean).join('\n')})
          direct.rememberChatMode('direct')
          refreshDraft()
        }
      } else if (target?.session) {
        openTools(undefined)
        setPanel(undefined)
        setTrail([])
        setPairMode(false)
        client.openSessionLink(target.session,target.turn)
      } else if (url.startsWith('clef://pair#') || url.startsWith('clef://web#')) {
        setPairMode(true)
        client.pair(url)
      } else client.issue('无法识别此链接。')
    }
    let revision = 0
    let lost:ReturnType<typeof setTimeout>|undefined
    const updateNetwork = (state: Awaited<ReturnType<typeof getNetworkStateAsync>>) => {
      revision++
      if (state.isConnected == null) return
      const handoff=!!lost && state.isConnected
      clearTimeout(lost)
      lost=undefined
      const cellular=state.type===NetworkStateType.CELLULAR
      if(!handoff && client.networkMatches(state.isConnected,cellular))return
      // iOS can report a brief disconnect during a Wi-Fi / cellular handoff.
      if(!state.isConnected) lost=setTimeout(()=>{lost=undefined;void client.networkChanged(false,cellular)},600)
      else void client.networkChanged(true,cellular)
    }
    const app = AppState.addEventListener('change', state => {
      const request = ++revision
      if (state === 'background') client.pause(preview())
      else if (state === 'active') {
        client.resume()
        // An interface change while the app was suspended can go unreported.
        void getNetworkStateAsync().then(network => {
          if (revision === request) updateNetwork(network)
        }).catch(() => {})
      }
    })
    const network = addNetworkStateListener(updateNetwork)
    const links = Linking.addEventListener('url', open)
    void Linking.getInitialURL().then(url=>{ if (url) void open({url}) })
    return () => { alive=false; revision++; clearTimeout(lost); app.remove(); network.remove(); links.remove(); client.disconnect() }
  }, [client])
  useEffect(()=>{if(client.online)setPairMode(false)},[client.online])
  const pairing=pairMode || client.pairing
  const selected = client.summary.sessions.find(x => x.session === client.selected)
  const [panel, setPanel] = useState<TaskList>()
  const [trail, setTrail] = useState<TaskList[]>([])
  const tasks = useMemo(()=>selected ? dispatches(selected,client.summary,client.local.catalog,client.timeline,client.local.noted,client.device?.access==='readOnly') : [],
    [selected,client.summary,client.local.catalog,client.timeline,client.timeline?.childRevision,client.listRevision,client.device?.access])
  const parent = selected && client.summary.sessions.find(row => row.session === selected.parentSessionId)
  const leave=()=>{
    client.newChat=false
    setPanel(undefined)
    setTrail([])
    openTools(undefined)
    if(client.ephemeralOpen)client.closeEphemeral()
    else client.view()
  }
  const back = () => {
    if(direct.active)return direct.open()
    if (!parent) return leave()
    setPanel(undefined)
    setTrail([])
    client.view(parent.session)
  }
  const [focusRequest, focusComposer] = useReducer(x => x + 1, 0)
  const [notice, notify] = useState('')
  useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>notify(''),1800)
    return ()=>clearTimeout(timer)
  },[notice])
  const [connection,showConnection]=useState(false)
  const own = selected?.external ? client.summary.sessions.find(row=>row.continuation && row.parentSessionId===selected.session &&
    (active(row)||client.stopping(row))) : undefined
  const closedChild = selected?.closed && parent && !selected.canContinue && !client.stopping(selected) && !pairing
  const alert=!client.ephemeralOpen && !direct.active && client.alerts[0]
  useEffect(()=>{
    if(!alert)return
    const timeout=setTimeout(()=>client.dismissAlert(),4500)
    return ()=>clearTimeout(timeout)
  },[alert,client])
  const [remote,control]=useState<string>()
  const [home,setHome]=useState(true)
  const path = client.route.kind === 'relay' ? '中继' : (client.route.address ?? client.current?.address)?.startsWith('ws://100.') ? 'Tailscale' : '局域网'
  const [tools,openTools]=useState<ToolsPage>()
  const needs=client.needs
  const pending=needs.requests.length+needs.blocked.length
  const onLink=useCallback((id:string,turn?:string)=>{
    openTools(undefined)
    setPanel(undefined)
    setTrail([])
    if(client.ephemeralOpen && !client.local.ephemeralIds?.includes(id))client.closeEphemeral()
    client.view(id,turn)
  },[client])
  const create=(project?:string)=>{
    if(!client.current){setTab('聊天');return}
    if(project)client.project(project)
    client.newChat=true
    client.view()
  }
  const pair=()=>{client.disconnect();setPairMode(true)}
  const configure=useCallback(async()=>{
    if(!security.prefs.lock || await localPreview.authenticate('查看模型服务'))showSettings(true)
  },[security.prefs.lock])
  const openDirectEphemeral=useCallback((choice?:DirectChoice)=>{
    direct.rememberEphemeralMode('direct')
    if(choice)direct.remember('ephemeral',choice)
    if(client.ephemeralOpen)client.closeEphemeral()
    const chat=direct.temporary
    if(chat){
      if(choice){
        chat.modelId=choice.id
        chat.model=choice.model
        chat.effort=choice.effort
        chat.fast=choice.fast
        direct.save(chat)
      }
      return direct.open(chat)
    }
    if(direct.defaultModel)direct.create(direct.defaultModel.id,true,choice ?? direct.resolveChoice('ephemeral'))
  },[client,direct])
  const mac=client.ephemeral
  const existingSession=mac?.session ? client.summary.sessions.find(row=>row.session===mac.session) : undefined
  const openMacEphemeral=useCallback((execution?:Execution,permission?:ApprovalMode)=>{
    direct.rememberEphemeralMode('mac')
    if(direct.active)direct.open()
    if(execution){
      const saved={execution,selectedProfile:execution.profile,requestedPermission:permission}
      client.rememberModel('ephemeral',saved)
      if(mac?.session){
        const previous=existingSession?.execution
        if(previous?.routeId===execution.routeId && previous.serviceId===execution.serviceId){
          const old=mac.drafts[mac.session]
          mac.drafts[mac.session]={...(old ?? {text:''}),...saved,override:true,
            requestedPermission:permission ?? old?.requestedPermission}
        }else if(previous)client.destroyEphemeral()
      }else if(mac){
        mac.drafts[mac.key]={...(mac.drafts[mac.key] ?? {text:''}),...saved}
      }
    }
    client.beginEphemeral()
  },[client,direct,mac,existingSession])
  const ephemeral=useCallback(()=>{
    const wantsDirect=direct.prefs.ephemeralMode==='direct' || !client.current
    if(wantsDirect && (direct.temporary || direct.defaultModel))return openDirectEphemeral()
    if(client.current)return openMacEphemeral()
    if(direct.temporary || direct.defaultModel)return openDirectEphemeral()
    Alert.alert('临时会话','请先配置模型服务或配对电脑。',[
      {text:'去配置模型服务',onPress:configure},{text:'去配对电脑',onPress:pair},{text:'取消',style:'cancel'},
    ])
  },[client,direct,openDirectEphemeral,openMacEphemeral,configure])
  openTemporary.current=ephemeral
  const previewChat=client.coldPreview
  const chatting=!pairing && (!!direct.active || !!client.selected || client.newChat || client.ephemeralOpen || !!previewChat)
  const projectName = selected && (client.local.catalog.projects.find(p=>p.id===selected.projectId)?.name ??
    (selected.temporary ? '临时工作区' : selected.repoName ?? (selected.external ? selected.provider : undefined)))
  const workspace = [projectName, (!client.online || client.computers.length>1 || !projectName) && client.current?.name].filter(Boolean).join(' · ')
  const subtitle=selected?.external && (selected.provider==='Antigravity' || selected.execution?.routeId==='agy') ?
    ['Antigravity',selected.execution?.model] : [workspace,client.online && client.branch]
  const safe=useSafeAreaInsets()
  const floating=!!selected && !pairing && !direct.active
  const [top,measureTop]=useState(safe.top+48)
  const [bottom,measureBottom]=useState(0)
  const grouped=!!selected && tasks.length>0 && !parent
  const childrenButton=grouped?<DispatchButton tasks={tasks} open={()=>setPanel(openList(selected.session,tasks))}/>:undefined
  const side=sizes.tap
  const parentButton=closedChild && parent ? <Button title="回到主会话" quiet onPress={() => onLink(parent.session)}/> : null
  const ephemeralChoice=direct.resolveChoice('ephemeral')
  const ephemeralModel=direct.models.find(m=>m.id===ephemeralChoice?.id) ?? direct.defaultModel
  const macDraft=(mac && mac.drafts[mac.session ?? mac.key]) ?? {text:''}
  const remembered=client.local.lastModel?.ephemeral
  const base=direct.active && direct.active===direct.temporary ?
    composerExecution(client.local.catalog,macDraft,existingSession,remembered) : undefined
  const macInitial=base && !mac?.session ? ephemeralExecution(base,macDraft.execution?macDraft.requestedPermission:remembered?.requestedPermission) : base
  const composer=parentButton ??
    <Composer openQuota={()=>showQuota(true)} childrenButton={childrenButton} connection={()=>showConnection(true)} focusRequest={focusRequest} tools={openTools}
      direct={direct} settings={configure}
      directInitial={ephemeralChoice ?? (ephemeralModel && {id:ephemeralModel.id,model:defaultServiceModel(ephemeralModel)})}
      switchDirect={client.ephemeralOpen && !parent && ephemeralModel ? openDirectEphemeral : undefined}
      key={selected?.session ?? client.activeEphemeral?.key ?? client.current?.deviceId} client={client} session={selected}/>
  const temporary=!parent && (client.ephemeralOpen || !!direct.active && direct.active===direct.temporary)
  const notices=<>
    {!!notice && <Text accessibilityLiveRegion="polite" style={[s.caption,{alignSelf:'center',padding:9,borderRadius:12,overflow:'hidden',backgroundColor:colors.rail}]}>{notice}</Text>}
    {!!client.error && <Pressable style={s.notice} onPress={() => client.issue('')}><Text style={s.caption}>{client.error}</Text></Pressable>}
  </>
  const scheme=useColorScheme()
  if(security.locked)return <BlurView tint="systemMaterial" intensity={96} style={[s.root,{alignItems:'center',justifyContent:'center',gap:22}]}>
    <Icon name="faceid" size={58} color={colors.green} weight="regular"/>
    <Text style={s.navTitle}>Clef 已锁定</Text>
    <Button title="解锁 Clef" onPress={security.unlock}/>
  </BlurView>
  return <PictureConnection.Provider value={client.online?client.device:undefined}><ContentClient.Provider value={client}><View style={{flex:1}}>
  <SafeAreaView edges={['left','right']} style={s.root}>
    <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'}/>
    {remote && <RemoteControl computer={client.computers.find(c=>c.deviceId===remote)} close={()=>control(undefined)}
      settings={()=>{control(undefined);leave();setTab('我')}}/>}
    <Transition back={()=>{showSettings(false);showQuota(false)}} page={settings?pop=>
      <View style={[s.root,{paddingTop:safe.top,paddingBottom:safe.bottom}]}>
        <DirectModelSettings client={client} direct={direct} back={pop}/>
      </View>:quota?pop=><View style={[s.root,{paddingTop:safe.top}]}><QuotaScreen client={client} back={pop}/></View>:undefined}>
    <Transition drawer={temporary} pull={tab==='会话' && home && !todo && (client.current || direct.temporary || direct.defaultModel)?ephemeral:undefined}
      back={pairing?()=>{client.disconnect();setPairMode(false)}:back} step={parent?.session} page={(chatting || pairing) && (pop=><>
    <View onLayout={floating?e=>measureTop(e.nativeEvent.layout.height):undefined}
      style={[{paddingTop:safe.top,backgroundColor:client.ephemeralOpen || direct.active && direct.active===direct.temporary?colors.ephemeral:
        direct.active && !settings ? colors.chatTop : tab==='我' && !chatting && !pairing ? colors.surface : colors.page},
        floating && [s.floatingTop,{left:safe.left,right:safe.right,borderBottomWidth:.5,borderColor:colors.line}]]}>
      {pairing ? <View style={s.top}>
        <Tap style={s.navButton} accessibilityLabel="返回" onPress={pop}><Icon name="chevron.left"/></Tap>
      </View> : chatting && !direct.active && (client.ephemeralOpen && !parent ? <EphemeralChat reset={()=>client.resetEphemeral()} back={pop}/> :
        <View style={[s.top,{paddingHorizontal:6},selected && !parent && {height:48}]}>
          <View style={{width:side}}>
            <Tap style={s.navButton} accessibilityLabel={parent?'回到主会话':'返回'} onPress={pop}><Icon name="chevron.left"/></Tap>
          </View>
          <Pressable accessibilityRole="button" accessibilityHint="会话详情" disabled={!selected}
            onPress={()=>selected && openTools({kind:'details',session:selected})}
            style={{flex:1,alignItems:'center',justifyContent:'center',height:44}}>
            <Text numberOfLines={1} style={s.navTitle}>{selected?(client.local.chats?.[selected.session]?.name || selected.title):previewChat?.title ?? '新建聊天'}</Text>
            {selected && !parent && <Text numberOfLines={1} style={s.project}>{subtitle.filter(Boolean).join(' · ')}</Text>}
          </Pressable>
          <View style={{width:side,flexDirection:'row',justifyContent:'flex-end'}}>
            {selected && <Tap accessibilityLabel="会话详情" style={s.navButton} onPress={()=>openTools({kind:'details',session:selected})}><Icon name="ellipsis"/></Tap>}
          </View>
        </View>)}
    {notices}
    </View>
    {pairing ? <KeyboardPadding style={{flex:1}}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      <Pair client={client}/>
    </ScrollView></KeyboardPadding> : direct.active?<KeyboardPadding key={direct.active.id} style={{flex:1}} bottom={safe.bottom}>
      <DirectChat pop={pop} client={client} direct={direct} chat={direct.active} settings={configure}
        macInitial={macInitial} macSession={!!client.ephemeral?.session}
        switchMac={direct.active===direct.temporary && client.current?openMacEphemeral:undefined}
        model={direct.models.find(m=>m.id===direct.active?.modelId)}/>
    </KeyboardPadding>:previewChat ? <ScrollView contentContainerStyle={s.content}><ChatPreview chat={previewChat}/></ScrollView> :
    selected?.external ? <ExternalChat childrenButton={childrenButton} tasks={tasks} top={top} own={own} parentButton={parentButton} connection={()=>showConnection(true)} onLink={onLink} key={selected.session} client={client} session={selected}/> :
    selected && client.timeline ? <>
      <Task bars={{top,bottom}} tasks={tasks} onLink={onLink} key={selected.session} client={client} session={selected} tools={openTools}/>
      <Dock top={top} measure={measureBottom}>{composer}</Dock>
    </> : chatting && <KeyboardPadding style={{flex:1}} bottom={safe.bottom}>{composer}</KeyboardPadding>}
    </>)}>
    <Transition back={()=>showTodo(false)} page={todo && (pop=><View style={[s.root,{paddingTop:safe.top}]}>
        <View style={[s.top,{paddingHorizontal:8}]}>
          <Tap accessibilityLabel="返回" style={s.navButton} onPress={pop}><Icon name="chevron.left"/></Tap>
          <Text style={s.navTitle}>待办{pending?' ('+pending+')':''}</Text><View style={s.navButton}/>
        </View>
        <ScrollView contentContainerStyle={{gap:12,padding:12,paddingBottom:safe.bottom}}><Decisions client={client}/></ScrollView>
      </View>)}>
    <View style={{paddingTop:safe.top,backgroundColor:tab==='我'?colors.surface:colors.page}}>
      {!chatting && !pairing && notices}
    </View>
    <View key={client.current?.deviceId} style={{flex:1}}>
      <View style={{flex:1,display:tab==='会话'?'flex':'none'}}>
        <ChatList homeChanged={setHome} active={tab==='会话' && !chatting && !pairing && !todo} client={client} direct={direct} go={onLink} create={create} pending={pending}
          todo={()=>showTodo(true)} ephemeral={ephemeral} connection={()=>client.current?showConnection(true):pair()}/>
      </View>
      <ChatTab key={shareKey} openQuota={()=>showQuota(true)} active={tab==='聊天'} client={client} direct={direct} settings={configure}
        pair={pair} tools={openTools} connection={()=>showConnection(true)}/>
      <View style={{flex:1,display:tab==='项目'?'flex':'none'}}><ProjectsTab active={tab==='项目'} client={client} direct={direct} create={create} go={onLink}/></View>
      <View style={{flex:1,display:tab==='我'?'flex':'none'}}>
        <MeTab security={security} active={tab==='我'} direct={direct} go={onLink} client={client} quota={()=>showQuota(true)} path={path} control={control} pair={pair} settings={configure} models={direct.models}/>
      </View>
      <TabBar tab={tab} select={setTab} bottom={safe.bottom}/>
    </View>
    </Transition>
    </Transition>
    {alert && <Pressable style={[s.row,{position:'absolute',top:floating?top:safe.top,left:12,right:12,minHeight:48,zIndex:4,padding:10,borderRadius:12,backgroundColor:colors.selection}]}
      accessibilityRole="button" accessibilityLiveRegion="polite" onPress={()=>onLink(alert.session)}>
      <Text style={[s.text,{flex:1}]} numberOfLines={1}>{client.local.chats?.[alert.session]?.name ||
        client.summary.sessions.find(r=>r.session===alert.session)?.title}</Text>
      <Text style={s.kicker}>{alert.text}</Text><Icon name="chevron.right" size={12}/>
    </Pressable>}
    {tools && !pairing && <ChatTools key={tools.kind+(tools.session?.session||'')} client={client} page={tools} bars={{top,bottom}} notify={notify} onInsert={focusComposer}
      childrenList={selected && tasks.length ? ()=>{
        openTools(undefined)
        if(client.selected===selected.session)setPanel(openList(selected.session,tasks))
      }:undefined}
      close={()=>openTools(undefined)} go={onLink}/>}
    {!pairing && selected && panel?.parent === selected.session && <DispatchPanel client={client} tasks={tasks} title={client.local.chats?.[selected.session]?.name||selected.title} initial={panel}
      more={!!client.timeline?.more} load={() => client.read()} close={() => setPanel(undefined)}
      enter={(id, list) => {
        setTrail(stack => [...stack, list])
        setPanel(undefined)
        client.view(id)
      }}/>}
    </Transition>
    {connection && <Sheet title="连接状态" close={()=>showConnection(false)}>
      <View style={{gap:12,paddingBottom:12}}>
        <Text style={s.text}>{client.current?.name} · {path}</Text>
        <Text style={s.text}>{client.online?'已连接':client.connectionInfo[0]}</Text>
        {!client.online && <>
          {!!client.connectionInfo[1] && <Text style={s.muted}>{client.connectionInfo[1]}</Text>}
          {client.canRetry && <Button title="重试" onPress={()=>client.retryNow()}/>}
        </>}
      </View>
    </Sheet>}
  </SafeAreaView>
  </View></ContentClient.Provider></PictureConnection.Provider>
}
export function App() { return <SafeAreaProvider><VisualEffects><Screens/></VisualEffects></SafeAreaProvider> }
