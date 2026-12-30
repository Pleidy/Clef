import { pairingLabel } from '@clef/client-runtime'
import { useCallback, useEffect, useReducer, useState, useMemo } from 'react'
import { Alert, AppState, Image, Linking, PanResponder, Pressable, ScrollView, StatusBar, Text, TextInput, View, useColorScheme, useWindowDimensions } from 'react-native'
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChatPreview } from './ChatPreview'
import { RemoteControl } from './RemoteControl'
import { Drawer, VisualEffects, KeyboardPadding } from './Motion'
import { Dock } from './Reader'
import { messageLink } from './reading'
import { titleWidth } from './layout'
import { ChatTools, type ToolsPage } from './ChatTools'
import { Projects } from './Projects'
import { DrawerFooter } from './DrawerMenu'
import { CameraView, useCameraPermissions } from 'expo-camera'
import Constants from 'expo-constants'
import { modelName } from 'expo-device'
import { addNetworkStateListener, getNetworkStateAsync, NetworkStateType } from 'expo-network'
import { DirectAddress } from '@clef/contracts'
import { Receipt } from './Outgoing'
import { Client } from './client'
import { Option, Sheet } from './Sheet'
import { active } from './tasks'
import { colors, sizes } from './theme'
import { storage, preview } from './storage'
import { ExternalChat } from './ExternalChat'
import { PictureConnection } from './Pictures'
import { ContentClient } from './FileLinks'
import { Composer } from './Composer'
import { DispatchButton, DispatchPanel } from './DispatchPanel'
import { dispatches, openList, type TaskList } from './dispatch'
import { Task, Decisions } from './Session'
import { Button, Fade, Glass, Icon, ink, muted, s, Tap } from './ui'
import { computerName, phoneName, type Computer } from './transport'

type Page = '首页' | '等你决定' | '设置' | '配对'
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

function remoteLabel(computer?: Computer) {
  return !computer ? '待配对' : computer.remoteEnabled && computer.remotePort ? '已授权' :
    computer.remoteSyncedAt ? '未开启' : '待同步'
}

function ComputerCard({ client, computer, remote }: { client: Client, computer: Computer, remote():void }) {
  const [address, setAddress] = useState(computer.address)
  const [alternate, setAlternate] = useState(computer.alternate ?? '')
  const [expanded, expand] = useState(false)
  const [diagnostics, showDiagnostics] = useState(false)
  const selected = client.current?.deviceId === computer.deviceId
  const active = selected && client.online
  const [status, hint] = client.connectionInfo
  const editing = address !== computer.address || alternate !== (computer.alternate ?? '')
  const retry = selected && !editing && client.canRetry && !!client.cause
  return <View style={s.panel}>
    <View style={s.row}><View style={s.circle}><Icon name="laptopcomputer" size={25}/></View>
      <View style={s.col}><Text style={s.title}>{computerName(computer, client.computers)}</Text>
        <Text style={s.caption}>{active ? client.device?.access === 'control' ? '可控制' : '只读' : selected
          ? status + (client.cause && client.reconnecting ? ' · 自动重连中' : '') : '未连接'} · 配对编号 {pairingLabel(computer.deviceId)}</Text>
      </View></View>
    {selected && !active && !!hint && <View style={{ gap: 5 }}>
      <Text style={s.muted}>{hint}</Text>
      {!!client.updated && <Text style={s.caption}>上次同步 {new Date(client.updated).toLocaleString()}</Text>}
    </View>}
    <Option icon="desktopcomputer" title="控制电脑" detail={remoteLabel(computer)} onPress={remote}/>
    {selected && !!client.connectionLog.length && <>
      <Option icon="clock" title="最近连接记录" detail={diagnostics ? '收起' : '查看'} onPress={() => showDiagnostics(!diagnostics)}/>
      {diagnostics && <Text selectable style={s.caption}>{client.connectionLog.join('\n')}</Text>}
    </>}
    <Option icon="network" title="连接地址" detail={expanded ? '收起' : '编辑'} onPress={() => expand(!expanded)}/>
    {expanded && <><TextInput placeholderTextColor={colors.muted} accessibilityLabel="直连地址" style={s.input} autoCapitalize="none" autoCorrect={false} value={address} onChangeText={setAddress}/>
    <TextInput placeholderTextColor={colors.muted} accessibilityLabel="另一条直连地址" placeholder={address.startsWith('ws://100.') ? '局域网地址（可选）' : '组网地址（可选）'}
      style={s.input} autoCapitalize="none" autoCorrect={false} value={alternate} onChangeText={setAlternate}/></>}
    {active && !editing ? <Button title="断开连接" quiet onPress={() => client.disconnect()}/>
      : <View style={[s.row, { gap: 8 }]}>
        {selected && !editing && (client.reconnecting || client.cause === 'offline') &&
          <View style={{ flex: 1 }}><Button title="停止重连" quiet onPress={() => client.disconnect()}/></View>}
        {retry && client.cause === 'permission'
          ? <View style={{ flex: 1 }}><Button title="前往设置" onPress={() => void Linking.openSettings()}/></View>
          : (!selected || editing || client.canRetry) && <View style={{ flex: 1 }}>
            <Button title={editing ? '连接新地址' : retry ? '立即重试' : selected && client.connecting ? '连接中…' : '连接'}
              disabled={selected && client.connecting && !editing && !retry || !DirectAddress.safeParse(address).success ||
                !!alternate && !DirectAddress.safeParse(alternate).success}
              onPress={() => selected && !editing ? client.retryNow() : client.select({ ...computer, address, alternate: alternate || undefined })}/>
          </View>}
      </View>}
    {expanded && <Button title={active ? '撤销配对' : '从本机移除'} danger onPress={() => Alert.alert(active ? '撤销配对？' : '从本机移除？',
      active ? '电脑会立即拒绝此手机的连接。离线设备的缓存无法远程清除。' : '此操作仅移除本机凭据。请在电脑上撤销授权。', [
        { text: '取消', style: 'cancel' },
        { text: '确认', style: 'destructive', onPress: () => active ? client.revoke() : void client.forget(computer) },
      ])}/>}
  </View>
}

function Screens() {
  const [, changed] = useReducer(x => x + 1, 0)
  const [client] = useState(() => new Client(changed, storage, phoneName(modelName, Constants.deviceName)))
  const [page, setPage] = useState<Page>('首页')
  useEffect(() => {
    let alive=true
    const loaded=client.load()
    const open = async ({ url }: { url: string }) => {
      await loaded
      if (!alive) return
      const target=messageLink(url)
      if (target?.session) {
        openTools(undefined)
        show(false)
        setPanel(undefined)
        setTrail([])
        setPage('首页')
        client.openSessionLink(target.session,target.turn)
      } else if (url.startsWith('clef://pair#') || url.startsWith('clef://web#')) {
        setPage('配对')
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
  useEffect(() => { if (client.online && page === '配对') setPage('首页') }, [client.online, page])
  const pairing = client.pairing || page === '配对' || (!client.current && page !== '设置')
  const selected = client.summary.sessions.find(x => x.session === client.selected)
  const [panel, setPanel] = useState<TaskList>()
  const [trail, setTrail] = useState<TaskList[]>([])
  const tasks = useMemo(()=>selected ? dispatches(selected,client.summary,client.local.catalog,client.timeline,client.local.noted,client.device?.access==='readOnly') : [],
    [selected,client.summary,client.local.catalog,client.timeline,client.timeline?.childRevision,client.listRevision,client.device?.access])
  const parent = selected && client.summary.sessions.find(row => row.session === selected.parentSessionId)
  const back = () => {
    if (!parent) return
    const prior = trail.at(-1)
    setTrail(stack => stack.slice(0, -1))
    setPanel(prior?.parent === parent.session ? prior : undefined)
    client.view(parent.session)
  }
  const [displayRequest, displayOptions] = useReducer(x => x + 1, 0)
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
  const current = selected?.external ? own : selected
  const localReceipts = current && !closedChild && !pairing ? client.receiptsFor(current) : []
  const unconfirmed=client.local.unconfirmed?.filter(id=>client.local.pending[id] && !localReceipts.includes(id)) ?? []
  const [receipts,showReceipts]=useState(false)
  useEffect(()=>{if(!unconfirmed.length)showReceipts(false)},[unconfirmed.length])
  const receiptRow=(id:string)=><Receipt key={id} client={client} id={id}/>
  const alert=client.alerts[0]
  useEffect(()=>{
    if(!alert)return
    const timeout=setTimeout(()=>client.dismissAlert(),4500)
    return ()=>clearTimeout(timeout)
  },[alert,client])
  const [remote,control]=useState<string>()
  const [drawer, show] = useState(false)
  const edge=useMemo(()=>PanResponder.create({
    onMoveShouldSetPanResponderCapture:(_,g)=>(g.moveX-g.dx)<24 && g.dx>12 && g.dx>Math.abs(g.dy)*1.7,
    onPanResponderRelease:(_,g)=>{if(g.dx>54||g.vx>.48){if(parent)back();else show(true)}}
  }),[parent,trail])
  const [search, setSearch] = useState('')
  const path = client.route.kind === 'relay' ? '中继' : (client.route.address ?? client.current?.address)?.startsWith('ws://100.') ? 'Tailscale' : '局域网'
  const [tools,openTools]=useState<ToolsPage>()
  const pending = client.needs.sessions.size
  const navigate = useCallback((next: Page, session?: string, turn?:string) => {
    openTools(undefined)
    show(false)
    setTrail([])
    setPanel(undefined)
    setSearch('')
    setPage(next)
    client.view(session,turn)
  }, [client])
  const onLink = useCallback((id: string, turn?: string) => navigate('首页', id, turn), [navigate])
  const home = !pairing && !selected && page === '首页' && !!client.current
  const previewChat=home ? client.coldPreview : undefined
  const projectName = selected && (client.local.catalog.projects.find(p=>p.id===selected.projectId)?.name ??
    (selected.temporary ? '临时工作区' : selected.repoName ?? (selected.external ? selected.provider : undefined)))
  const workspace = [projectName, (!client.online || client.computers.length>1 || !projectName) && client.current?.name].filter(Boolean).join(' · ')
  const branch = client.online && client.branch
  const safe=useSafeAreaInsets()
  const {width}=useWindowDimensions()
  const floating=!!selected && !pairing
  const PageView=floating ? View : KeyboardPadding
  const [top,measureTop]=useState(safe.top+sizes.nav)
  const [bottom,measureBottom]=useState(0)
  const grouped=!!selected && tasks.length>0
  const title=titleWidth(width-safe.left-safe.right,grouped)
  const parentButton=closedChild && parent ? <Button title="回到主会话" quiet onPress={() => navigate('首页', parent.session)}/> : null
  const composer=parentButton ??
    <Composer connection={()=>showConnection(true)} focusRequest={focusRequest} tools={openTools} key={selected?.session ?? client.current?.deviceId} client={client} session={selected}/>
  return <PictureConnection.Provider value={client.online?client.device:undefined}><ContentClient.Provider value={client}><View style={{flex:1}}>
  <SafeAreaView edges={floating?['left','right']:undefined} {...(!pairing&&!drawer?edge.panHandlers:{})} accessibilityElementsHidden={drawer} style={s.root}>
    <StatusBar barStyle={useColorScheme() === 'dark' ? 'light-content' : 'dark-content'}/>
    {remote && <RemoteControl computer={client.computers.find(c=>c.deviceId===remote)} close={()=>control(undefined)}
      settings={()=>{ control(undefined); navigate('设置') }}/> }
    <View onLayout={floating?e=>measureTop(e.nativeEvent.layout.height):undefined}
      style={floating && [s.floatingTop,{paddingTop:safe.top,left:safe.left,right:safe.right}]}>
    {floating && <Fade top/>}
    {pairing ? <View style={s.top}>
      {client.computers.length ? <Pressable style={[s.tap, s.row]} onPress={() => { client.disconnect(); navigate('设置') }}>
        <Icon name="chevron.left"/><Text style={s.text}>设置</Text></Pressable> :
        <View style={s.row}><Image source={require('../icon.png')} style={{ width: 29, height: 29, borderRadius: 7 }}/><Text style={s.title}>Clef</Text></View>}
    </View> : <View style={s.top}>
      <View style={{width:grouped?sizes.navGroup:sizes.tap}}>
        <Glass radius={22} style={{alignSelf:'flex-start'}}>
          {parent ? <Tap style={s.navButton} accessibilityLabel="返回子会话列表" onPress={back}><Icon name="chevron.left" size={21}/></Tap> :
          <Tap style={s.navButton} accessibilityLabel="会话抽屉" onPress={() => show(true)}>
            <View style={{gap:5}}>{[19,13].map(width => <View key={width} style={{width,height:2,borderRadius:1,backgroundColor:ink}}/>)}</View>
            {!client.online && !!client.current && <View style={{position:'absolute',bottom:6,right:5,width:7,height:7,borderRadius:4,backgroundColor:colors.amber}}/>}
            {pending > 0 && <View style={{ position: 'absolute', top: 5, right: 4, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.red }}/>}
          </Tap>}
        </Glass>
      </View>
      <Pressable disabled={!selected} accessibilityRole="button" accessibilityHint="会话详情" onPress={()=>openTools({kind:'details',session:selected})}
        style={{width:title,alignItems:'center',minHeight:44,justifyContent:'center'}}>
        <Text numberOfLines={1} style={s.navTitle}>{(selected && (client.local.chats?.[selected.session]?.name || selected.title)) ?? (home ? previewChat?.title ?? '' : page === '等你决定' ? '待办' : page)}</Text>
        {selected && <View style={[s.row,{maxWidth:'100%',gap:5}]}>
          {!!workspace && <Text style={[s.project,branch ? {maxWidth:'45%'} : undefined]} numberOfLines={1}>{workspace}</Text>}
          {!!branch && <>
            {!!workspace && <Text style={s.project}>·</Text>}
            <Icon name="arrow.triangle.branch" size={12} color={colors.soft}/>
            <Text accessibilityLabel={'Git 分支 '+branch} style={[s.project,{flexShrink:1}]} numberOfLines={1} ellipsizeMode="middle">{branch}</Text>
          </>}
        </View>}
      </Pressable>
      {!home && <Glass radius={22} style={{flexDirection:'row',paddingHorizontal:grouped?2:0}}>
        {grouped && <DispatchButton tasks={tasks} open={() => setPanel(openList(selected.session, tasks))}/>}
        {parent ? <Tap accessibilityLabel="回到主会话" style={s.navButton} onPress={() => navigate('首页', parent.session)}><Icon name="bubble.left" size={20}/></Tap> :
        <Tap accessibilityLabel="新聊天" style={s.navButton} onPress={() => navigate('首页')}><Icon name="square.and.pencil" size={20}/></Tap>}
      </Glass>}
    </View>}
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
    {unconfirmed.length===1 ? receiptRow(unconfirmed[0]) : unconfirmed.length>1 &&
      <Pressable accessibilityRole="button" style={s.tap} onPress={()=>showReceipts(true)}>
        <Text style={s.kicker}>{unconfirmed.length} 项操作未确认，点按核对</Text>
      </Pressable>}
    {receipts && !!unconfirmed.length && <Sheet title="核对操作" close={()=>showReceipts(false)}>
      {unconfirmed.map(receiptRow)}
    </Sheet>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={[s.caption,{alignSelf:'center',padding:9,borderRadius:12,overflow:'hidden',backgroundColor:colors.rail}]}>{notice}</Text>}
    {!!client.error && <Pressable style={s.notice} onPress={() => client.issue('')}><Text style={s.caption}>{client.error}</Text></Pressable>}
    {!pairing && page !== '设置' && !client.online && client.current && ((!home && !selected) || closedChild) &&
      <View style={[s.row, { marginHorizontal: 16, paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.rail }]}>
        <Pressable accessibilityRole="button" accessibilityHint="查看连接状态" onPress={() => showConnection(true)}
          style={[s.row, { flex: 1, minHeight: 44, gap: 6 }]}>
          <Icon name={client.cause === 'offline' ? 'wifi.slash' : 'laptopcomputer'} size={15} color={colors.muted}/>
          <Text style={[s.caption, { flexShrink: 1 }]}>{client.connectionInfo[0]}{client.cause && client.reconnecting ? ' · 自动重连中' : ''}</Text>
          <Icon name="chevron.right" size={10} color={colors.muted}/>
        </Pressable>
        {client.canRetry && client.reconnecting && !!client.cause && <Pressable style={s.tap} accessibilityRole="button" onPress={() => client.retryNow()}>
          <Text style={s.kicker}>重试</Text></Pressable>}
      </View>}
    </View>
    <PageView {...(!floating && {bottom:safe.bottom})} style={{ flex: 1 }}>
      <View style={{flex:1}}>
      {!home && (selected?.external && !pairing ? <ExternalChat tasks={tasks} top={top} own={own} parentButton={parentButton} connection={()=>showConnection(true)} onLink={onLink} key={selected.session} client={client} session={selected}/> :
        selected && !pairing && client.timeline ? <Task bars={{top,bottom}} tasks={tasks} onLink={onLink} key={selected.session} client={client} session={selected} tools={openTools}/> :
        <ScrollView key={page} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
          {pairing ? <Pair client={client}/> : page === '设置' ? <>
            <Text style={s.heading}>设备与连接</Text>
            <Text style={s.caption}>Clef iOS {Constants.nativeAppVersion} ({Constants.nativeBuildVersion})</Text>
            {client.online && <>
              {!!client.hostVersion && <Text style={s.caption}>Clef Mac {client.hostVersion.version} ({client.hostVersion.build})</Text>}
              <Text style={s.muted}>{path} · 已加密 · 通信协议 v{client.protocolVersion}</Text>
            </>}
            {!!client.updated && <Text style={s.caption}>最近同步 · {new Date(client.updated).toLocaleString()}</Text>}
            {client.computers.map(c => <ComputerCard key={c.deviceId} client={client} computer={c} remote={()=>control(c.deviceId)}/>)}
            <Button title="配对其他电脑" icon="plus" quiet onPress={() => { client.disconnect(); navigate('配对') }}/>
            <Text style={s.muted}>短暂离开会保留连接，回到前台时自动核对最新进展。</Text>
          </> : <Decisions client={client}/>}
        </ScrollView>)}
      {previewChat ? <>
        <ScrollView contentContainerStyle={s.content}><ChatPreview chat={previewChat}/></ScrollView>
        <View style={[s.row,{justifyContent:'space-between',paddingHorizontal:sizes.margin}]}>
          <Tap style={s.tap} accessibilityLabel="查看连接状态" onPress={()=>showConnection(true)}><Text style={s.caption}>{client.connectionInfo[0]}</Text></Tap>
          <Tap style={s.tap} onPress={()=>navigate('首页')}><Text style={s.kicker}>返回首页</Text></Tap>
        </View>
      </> : home ? composer : floating && !selected.external &&
        <Dock top={top} measure={measureBottom}>{composer}</Dock>}
      </View>
    {alert && <Pressable style={[s.row,{position:'absolute',top:floating?top:0,left:12,right:12,minHeight:48,zIndex:4,padding:10,borderRadius:12,backgroundColor:colors.selection}]}
      accessibilityRole="button" accessibilityLiveRegion="polite" onPress={()=>navigate('首页',alert.session)}>
      <Text style={[s.text,{flex:1}]} numberOfLines={1}>{client.local.chats?.[alert.session]?.name ||
        client.summary.sessions.find(r=>r.session===alert.session)?.title}</Text>
      <Text style={s.kicker}>{alert.text}</Text><Icon name="chevron.right" size={12}/>
    </Pressable>}
    </PageView>
    {tools && !pairing && <ChatTools key={tools.kind+(tools.session?.session||'')} client={client} page={tools} bars={{top,bottom}} notify={notify} onInsert={focusComposer}
      childrenList={selected && tasks.length ? ()=>{
        openTools(undefined)
        if(client.selected===selected.session)setPanel(openList(selected.session,tasks))
      }:undefined}
      close={()=>openTools(undefined)} go={(id,turn)=>navigate('首页',id,turn)}/>}
    {!pairing && selected && panel?.parent === selected.session && <DispatchPanel client={client} tasks={tasks} title={client.local.chats?.[selected.session]?.name||selected.title} initial={panel}
      delegate={client.canDecide && client.enhanced && !selected.external && !selected.closed && !selected.continuation ? ()=>{
        setPanel(undefined)
        if(client.selected===selected.session)openTools({kind:'delegate',session:selected})
      }:undefined}
      more={!!client.timeline?.more} load={() => client.read()} close={() => setPanel(undefined)}
      enter={(id, list) => {
        setTrail(stack => [...stack, list])
        setPanel(undefined)
        client.view(id)
      }}/>}
  </SafeAreaView>
    <Drawer open={drawer} close={()=>show(false)}>
        <SafeAreaView style={s.drawer}>
          <View style={[s.row, { height: 58, gap: 8 }]}>
            <Image source={require('../icon.png')} style={{ width: 26, height: 26, borderRadius: 6 }}/>
            <Text style={[s.title, { flex: 1, fontSize: 20 }]}>Clef</Text>
            <Pressable accessibilityLabel="分组、排序与管理" style={s.tap} onPress={displayOptions}><Icon name="slider.horizontal.3" size={19}/></Pressable>
            <Glass radius={22}><Tap accessibilityLabel="收起抽屉" onPress={() => show(false)} style={s.navButton}><Icon name="xmark" size={17}/></Tap></Glass>
          </View>
          <KeyboardPadding bottom={safe.bottom} style={{ flex: 1 }}>
            <View style={[s.row, { gap: 10, minHeight:44, paddingHorizontal: 12, backgroundColor: colors.rail, borderRadius: 16, marginBottom: 6 }]}>
              <Icon name="magnifyingglass" size={15} color={colors.muted}/>
              <TextInput placeholderTextColor={colors.muted} style={[s.drawerLabel,{flex:1,paddingVertical:8}]} placeholder="搜索会话、消息、项目或执行端"
                accessibilityLabel="搜索会话和消息" clearButtonMode="while-editing" autoCorrect={false} autoCapitalize="none"
                returnKeyType="search" maxLength={512} value={search} onChangeText={setSearch}/>
            </View>
            {!search.trim() && <View style={[s.row,{marginBottom:6}]}>
              <Pressable style={[s.row,s.tap,{flex:1}]} onPress={() => navigate('首页')}>
                <Icon name="square.and.pencil" size={17}/><Text style={s.drawerLabel}>新聊天</Text></Pressable>
              <View style={{height:18,width:1,backgroundColor:colors.line}}/>
              <Pressable style={[s.row,s.tap,{flex:1}]} onPress={() => navigate('等你决定')}>
                <Icon name="tray" size={17}/><Text style={s.drawerLabel}>待办</Text>
                {pending > 0 && <Text style={[s.kicker,{color:colors.blue,backgroundColor:colors.selection,paddingHorizontal:7,borderRadius:9,overflow:'hidden'}]}>{pending}</Text>}
              </Pressable>
            </View>}
            <Projects displayRequest={displayRequest} key={client.current?.deviceId} client={client} search={search.trim()} go={(id, turn) => navigate('首页', id, turn)}/>
          </KeyboardPadding>
          <DrawerFooter client={client} path={path} settings={() => navigate('设置')}/>
        </SafeAreaView>
    </Drawer>
  </View></ContentClient.Provider></PictureConnection.Provider>
}
export function App() { return <SafeAreaProvider><VisualEffects><Screens/></VisualEffects></SafeAreaProvider> }
