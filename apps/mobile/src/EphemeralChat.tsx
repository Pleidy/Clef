import { Alert, Text, View } from 'react-native'
import type { Client } from './client'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

export function leaveEphemeral(client:Client,leave:()=>void){
  const chat=client.ephemeral!
  const destroy=()=>{client.destroyEphemeral();leave()}
  if(!chat.session && !client.local.messages.some(m=>m.key===chat.key))return destroy()
  Alert.alert('退出临时会话？','销毁后无法恢复。离线时会在重新连接后删除电脑端记录。',[
    {text:'直接销毁',style:'destructive',onPress:destroy},
    {text:'转为正式会话',onPress:()=>client.keepEphemeral()},
    {text:'取消',style:'cancel'},
  ])
}

export function EphemeralChat({client,back}:{client:Client,back():void}){
  return <View style={[s.top,{height:48,paddingHorizontal:8,backgroundColor:colors.ephemeral}]}>
    <Tap style={[s.tap,{width:64,alignItems:'flex-start',paddingLeft:8}]} accessibilityLabel="退出临时会话" onPress={back}><Icon name="chevron.left"/></Tap>
    <View>
      <View style={[s.row,{gap:4,justifyContent:'center'}]}><Icon name="flame" size={16} color={colors.soft}/><Text style={s.navTitle}>临时会话</Text></View>
      <Text style={s.project}>用后即焚 · 退出销毁</Text>
    </View>
    <Tap style={[s.tap,{width:64}]} onPress={()=>client.keepEphemeral()}><Text style={[s.text,{color:colors.blue}]}>转正式</Text></Tap>
  </View>
}
