import { pairingLabel } from '@clef/client-runtime'
import { DirectAddress } from '@clef/contracts'
import { useState } from 'react'
import { Alert, Image, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import Constants from 'expo-constants'
import type { Client } from './client'
import { computerName, type Computer } from './transport'
import { ChatList } from './ChatList'
import { QuotaDetails, useQuota } from './Quota'
import { composerExecution } from './permissions'
import { launchKey, routeName } from './tasks'
import { colors } from './theme'
import { Button, Icon, s, type SymbolName } from './ui'
import { Option, Sheet } from './Sheet'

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

export function MeTab({client,active,control,path,go,pair}:{
  client:Client,active:boolean,control(id:string):void,path:string,go(id:string):void,pair():void
}){
  const [page,show]=useState('')
  const close=()=>show('')
  const current=client.current
  const {local}=client
  const model=composerExecution(local.catalog,local.drafts[launchKey(local.project)] ?? {text:''})
  const quota=useQuota(client,active?model:undefined)
  const lines='连接线路与日志'
  const usage='用量与额度'
  const about='设置与关于'
  const archived='已归档会话'
  const divider=<View style={{marginLeft:52,height:.5,backgroundColor:colors.line}}/>
  function row(title:string,icon:SymbolName,color:typeof colors.blue,detail='',open=()=>show(title)){
    return <Pressable style={[s.listRow,{gap:16}]} onPress={open}>
      <Icon name={icon} color={color} weight="regular"/><Text style={[s.text,{flex:1}]}>{title}</Text>
      {!!detail && <Text style={[s.caption,{color:colors.subtitle}]}>{detail}</Text>}
      <Icon name="chevron.right" color={colors.dim} size={12}/>
    </Pressable>
  }
  return <View style={{flex:1}}>
    <ScrollView contentContainerStyle={{gap:8}} keyboardShouldPersistTaps="handled">
      <Pressable style={[s.row,{alignItems:'flex-start',backgroundColor:colors.surface,paddingTop:18,paddingBottom:24,paddingHorizontal:24,gap:18}]} onPress={()=>show(lines)}>
        <Image source={require('../icon.png')} style={{width:64,height:64,borderRadius:8}}/>
        <View style={{flex:1,gap:7}}>
          <Text style={{fontSize:20,lineHeight:29,fontWeight:'600',color:colors.ink}} numberOfLines={1}>{current?computerName(current,client.computers):'选择电脑'}</Text>
          {current && <Text style={[s.muted,{color:colors.secondary}]}>配对编号 {pairingLabel(current.deviceId)} · {path}{client.online?' · 已加密':''}</Text>}
          <View style={[s.row,{gap:6,alignSelf:'flex-start',height:26,paddingHorizontal:10,borderRadius:13,borderWidth:.5,borderColor:colors.line}]}>
            <View style={{width:7,height:7,borderRadius:3.5,backgroundColor:client.online?colors.green:colors.muted}}/>
            <Text style={[s.caption,{color:colors.soft}]}>{client.online?'已连接':client.connectionInfo[0]}</Text>
          </View>
        </View>
        <View style={{alignItems:'center',gap:17,paddingTop:6}}>
          <Pressable accessibilityLabel="扫码配对" hitSlop={8} onPress={pair}><Icon name="qrcode" color={colors.blue} weight="regular"/></Pressable>
          <Icon name="chevron.right" color={colors.dim} size={12}/>
        </View>
      </Pressable>
      {row('控制电脑','desktopcomputer',colors.green,remoteLabel(current),()=>current?control(current.deviceId):show(lines))}
      <View style={{backgroundColor:colors.surface}}>
        {row(usage,'chart.pie',colors.amber,quota?quota.rows[0].window+' 剩余 '+quota.rows[0].remaining+'%':'')}
        {divider}
        {row(lines,'waveform.path.ecg',colors.classify,current?path+' · Wire v'+client.protocolVersion:'')}
        {divider}
        {row('配对其他电脑','viewfinder',colors.green,'',pair)}
        {divider}
        {row(archived,'archivebox',colors.red)}
      </View>
      {row(about,'gearshape',colors.classify,'iOS '+Constants.nativeAppVersion+(client.hostVersion?' · Mac '+client.hostVersion.version:''))}
    </ScrollView>
    {page===archived?<View style={[StyleSheet.absoluteFill,{backgroundColor:colors.page}]}>
      <ChatList client={client} go={go} back={close} scope={{title:archived,archived:true}}/>
    </View>:!!page && <Sheet title={page} close={close}>
      {page===usage && (quota && model?<QuotaDetails rows={quota.rows} name={routeName(local.catalog,model.routeId)}/>:<Text style={s.muted}>暂无额度数据</Text>)}
      {page===lines && <View style={{gap:12}}>{client.computers.map(computer=>
        <ComputerCard key={computer.deviceId} client={client} computer={computer} remote={()=>{close();control(computer.deviceId)}}/>)}</View>}
      {page===about && <View style={s.card}>
        <Text style={s.text}>Clef iOS {Constants.nativeAppVersion} ({Constants.nativeBuildVersion})</Text>
        {client.hostVersion && <Text style={s.text}>Clef Mac {client.hostVersion.version} ({client.hostVersion.build})</Text>}
        <Text style={s.text}>Wire 通信协议 v{client.protocolVersion}</Text>
        {!!client.updated && <Text style={s.caption}>最近同步 · {new Date(client.updated).toLocaleString()}</Text>}
      </View>}
    </Sheet>}
  </View>
}
