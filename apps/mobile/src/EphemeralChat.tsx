import { Text, View } from 'react-native'
import type { Client } from './client'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

export function leaveEphemeral(client:Client,leave:()=>void){
  client.destroyEphemeral()
  leave()
}

export function EphemeralChat({back,keep}:{back():void,keep():void}){
  return <View style={[s.top,{paddingHorizontal:8,backgroundColor:colors.ephemeral}]}>
    <Tap style={[s.tap,{width:64,alignItems:'flex-start',paddingLeft:8}]} accessibilityLabel="退出临时会话" onPress={back}><Icon name="chevron.left"/></Tap>
    <Text style={s.navTitle}>临时会话</Text>
    <Tap style={[s.tap,{width:64}]} onPress={keep}><Text style={[s.text,{color:colors.blue}]}>转正式</Text></Tap>
  </View>
}
