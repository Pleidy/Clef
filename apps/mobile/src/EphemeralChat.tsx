import { Text, View } from 'react-native'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

export function EphemeralChat({back,reset,details}:{back():void,reset():void,details?():void}){
  return <View style={[s.top,{paddingHorizontal:8,backgroundColor:colors.ephemeral}]}>
    <Tap style={[s.tap,{width:details?88:44,alignItems:'flex-start',paddingLeft:8}]} accessibilityLabel="退出临时会话" onPress={back}><Icon name="chevron.left"/></Tap>
    <Text style={s.navTitle}>临时会话</Text>
    <View style={[s.row,{gap:0}]}>
    <Tap style={s.navButton} accessibilityLabel="新建临时会话" onPress={reset}><Icon name="square.and.pencil"/></Tap>
    {details && <Tap style={s.navButton} accessibilityLabel="会话详情" onPress={details}><Icon name="ellipsis"/></Tap>}
    </View>
  </View>
}
