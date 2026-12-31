import { Text, View } from 'react-native'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

export function EphemeralChat({back,reset}:{back():void,reset():void}){
  return <View style={[s.top,{paddingHorizontal:8,backgroundColor:colors.ephemeral}]}>
    <Tap style={[s.tap,{width:64,alignItems:'flex-start',paddingLeft:8}]} accessibilityLabel="退出临时会话" onPress={back}><Icon name="chevron.left"/></Tap>
    <Text style={s.navTitle}>临时会话</Text>
    <Tap style={[s.tap,{width:64}]} accessibilityLabel="新建临时会话" onPress={reset}><Icon name="square.and.pencil"/></Tap>
  </View>
}
