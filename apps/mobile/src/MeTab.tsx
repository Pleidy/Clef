import { File, Paths } from 'expo-file-system'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync } from 'expo-image-picker'
import { Avatar } from './Avatar'
import { setAvatar } from './avatar-prefs'
import { preview } from './storage'
import { Transition } from './Transitions'
import { pairingLabel } from '@clef/client-runtime'
import { DirectAddress } from '@clef/contracts'
import { PersonasScreen } from './Personas.tsx'
import { StorageBackup } from './StorageBackup'
import { cacheBytes } from './cache'
import { sizeLabel } from './documents'
import { localPreview } from './preview'
import type { useSecurity } from './security'
import { BookmarksScreen } from './Bookmarks.tsx'
import { QuotaWarning, useQuota } from './Quota'
import { composerExecution } from './permissions'
import { bookmarks } from './bookmarks'
import { useMemo, useState } from 'react'
import { Alert, Linking, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native'
import Constants from 'expo-constants'
import type { Client } from './client'
import { computerName, type Computer } from './transport'
import type { Direct, DirectModel } from './direct'
import { colors } from './theme'
import { Button, EmptyState, Icon, s, type SymbolName } from './ui'
import { Option, Sheet } from './Sheet'

const appVersion=Constants.nativeAppVersion || Constants.expoConfig?.version || '1.0.0'

function AvatarSheet({close}:{close():void}){
  async function choose(camera:boolean){
    try{
      if(camera && !(await requestCameraPermissionsAsync()).granted)return Alert.alert('请在系统设置中允许访问相机')
      const pick=camera?launchCameraAsync:launchImageLibraryAsync
      const result=await pick({mediaTypes:['images'],allowsEditing:true,aspect:[1,1],quality:.78})
      if(result.canceled)return
      const name=await preview().directPhoto(result.assets[0].uri)
      setAvatar(new File(Paths.document,'direct-media',name))
    }catch(e){Alert.alert('设置头像失败',(e as Error).message)}
  }
  const line=<View style={{height:.5,marginLeft:50,backgroundColor:colors.line}}/>
  return <Sheet title="发送头像" close={close} done={close}>
    <View style={{alignItems:'center',gap:20,paddingTop:6,paddingBottom:16}}>
      <Avatar user size={94}/>
      <Text style={s.muted}>未配置时默认显示 Clef 手机标识</Text>
    </View>
    <View style={{backgroundColor:colors.surface,borderRadius:12,overflow:'hidden'}}>
      <Pressable style={s.listRow} onPress={()=>choose(false)}>
        <Icon name="photo" color={colors.blue}/><Text style={s.text}>从相册选择照片</Text>
      </Pressable>
      {line}
      <Pressable style={s.listRow} onPress={()=>choose(true)}>
        <Icon name="camera" color={colors.blue}/><Text style={s.text}>拍照</Text>
      </Pressable>
      {line}
      <Pressable style={s.listRow} onPress={()=>setAvatar()}>
        <Icon name="clock.arrow.circlepath" color={colors.blue}/><Text style={[s.text,{flex:1}]}>恢复默认</Text>
        <Text style={s.muted}>Clef + 手机标识</Text>
      </Pressable>
    </View>
  </Sheet>
}

function remoteLabel(computer?: Computer) {
  return !computer ? '待配对' : computer.remoteEnabled && computer.remotePort ? '已授权' :
    computer.remoteSyncedAt ? '未开启' : '待同步'
}

function ComputerCard({ client, computer }: { client: Client, computer: Computer }) {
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

export function MeTab({security,client,direct,active,go,control,path,pair,settings,models,quota}:{
  security:ReturnType<typeof useSecurity>,direct:Direct,active:boolean,go(id:string,turn?:string):void,
  settings():void,models:DirectModel[],quota():void,
  client:Client,control(id:string):void,path:string,pair():void
}){
  const [page,show]=useState('')
  const close=()=>show('')
  const current=client.current
  const synced=models.filter(m=>m.host && m.host===current?.host).length
  const {catalog,lastModel}=client.local
  const execution=active && !page?composerExecution(catalog,{text:''},undefined,lastModel?.task):undefined
  const route=catalog.routes?.find(r=>r.id===execution?.routeId)
  const sample=useQuota(client,execution && {...execution,model:execution.model ?? route?.defaultModel},true)
  const count=useMemo(()=>active?bookmarks().length:0,[active,page])
  const cache=useMemo(()=>active?cacheBytes():0,[active,page])
  const lines='设备与连接'
  const usage='用量与额度'
  const about='关于 Clef'
  const divider=<View style={{marginLeft:52,height:.5,backgroundColor:colors.line}}/>
  function row(title:string,icon:SymbolName,color:typeof colors.blue,detail='',open=()=>show(title)){
    return <Pressable style={[s.listRow,{gap:16}]} onPress={open}>
      <Icon name={icon} color={color} weight="regular"/><Text style={[s.text,{flex:1}]}>{title}</Text>
      {!!detail && <Text style={[s.caption,{color:colors.subtitle}]}>{detail}</Text>}
      <Icon name="chevron.right" color={colors.dim} size={12}/>
    </Pressable>
  }
  return <Transition back={close} page={active && (page==='AI 助手'?pop=>
    <PersonasScreen client={client} direct={direct} settings={settings} back={pop}/>:page==='存储与备份'?pop=>
    <StorageBackup direct={direct} security={security} back={pop}/>:page==='收藏'?pop=>
    <BookmarksScreen client={client} direct={direct} go={go} back={pop}/>:undefined)}>
    <ScrollView contentContainerStyle={{gap:8}} keyboardShouldPersistTaps="handled">
      <View style={[s.row,{backgroundColor:colors.surface,paddingTop:18,paddingBottom:24,paddingHorizontal:20,gap:16}]}>
        <Pressable accessibilityLabel="发送头像" style={{alignItems:'center',width:76}} onPress={()=>show('发送头像')}>
          <Avatar user size={56}/>
        </Pressable>
        <Pressable style={[s.row,{flex:1}]} onPress={()=>show(lines)}>
          <View style={{flex:1,gap:7}}>
            <Text style={{fontSize:20,lineHeight:29,fontWeight:'600',color:colors.ink}} numberOfLines={1}>{current?computerName(current,client.computers):'未配对电脑'}</Text>
            {current && <Text style={[s.muted,{color:colors.secondary}]}>配对编号 {pairingLabel(current.deviceId)} · {path}{client.online?' · 已加密':''}</Text>}
            <View style={[s.row,{gap:6,alignSelf:'flex-start',height:26,paddingHorizontal:10,borderRadius:13,borderWidth:.5,borderColor:colors.line}]}>
              <View style={{width:7,height:7,borderRadius:3.5,backgroundColor:client.online?colors.green:colors.muted}}/>
              <Text style={[s.caption,{color:colors.soft}]}>{!current?'未配对':client.online?'已连接':client.connectionInfo[0]}</Text>
            </View>
          </View>
          <Icon name="chevron.right" color={colors.dim} size={12}/>
        </Pressable>
      </View>
      <View style={{backgroundColor:colors.surface}}>
        {row('控制电脑','desktopcomputer',colors.green,remoteLabel(current),()=>current?control(current.deviceId):show(lines))}
        {divider}
        {row('配对新电脑','viewfinder',colors.green,'',pair)}
      </View>
      {execution && <QuotaWarning key={execution.routeId} client={client} route={execution.routeId} rows={sample?.rows} open={quota}/>}
      <View style={{backgroundColor:colors.surface}}>
        {row('收藏','star',colors.amber,String(count))}
        {divider}
        {row('AI 助手','sparkles',colors.purple)}
      </View>
      <View style={{backgroundColor:colors.surface}}>
        {row('模型服务','square.3.layers.3d',colors.classify,synced?'已同步 '+synced+' 个服务':models.length?models.length+' 个服务':'未配置',settings)}
        {divider}
        {row(usage,'chart.pie',colors.amber,'',quota)}
        {/* 定时任务入口待 PhoneAction 支持查询与触发。 */}
      </View>
      <View style={{backgroundColor:colors.surface}}>
        {row('存储与备份','internaldrive',colors.classify,'缓存 '+sizeLabel(cache))}
        {divider}
        <View style={[s.listRow,{gap:16}]}>
          <Icon name="faceid" color={colors.green} weight="regular"/>
          <Text style={[s.text,{flex:1}]}>Face ID 隐私锁</Text>
          <Switch trackColor={{true:colors.green}} value={!!security.prefs.lock} onValueChange={async lock=>{
            if(!lock || await localPreview.authenticate('开启 Clef 隐私锁'))security.update({lock})
          }}/>
        </View>
      </View>
      {row(about,'info.circle',colors.blue,'iOS '+appVersion+(client.hostVersion?' · Mac '+client.hostVersion.version:''))}
    </ScrollView>
    {page==='发送头像' && <AvatarSheet close={close}/>}
    {(page===lines || page===about) && <Sheet title={page} close={close}>
      {page===lines && <View style={{gap:12}}>{!client.computers.length && <EmptyState compact icon="desktopcomputer" title="暂无已配对电脑"/>}{client.computers.map(computer=>
        <ComputerCard key={computer.deviceId} client={client} computer={computer}/>)}</View>}
      {page===about && <View style={s.card}>
        <Text style={s.text}>Clef iOS {appVersion}{Constants.nativeBuildVersion && ' ('+Constants.nativeBuildVersion+')'}</Text>
        {client.hostVersion && <Text style={s.text}>Clef Mac {client.hostVersion.version} ({client.hostVersion.build})</Text>}
        <Text style={s.text}>Wire 通信协议 v{client.protocolVersion}</Text>
        {!!client.updated && <Text style={s.caption}>最近同步 · {new Date(client.updated).toLocaleString()}</Text>}
      </View>}
    </Sheet>}
  </Transition>
}
