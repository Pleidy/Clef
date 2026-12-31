import { Text, View } from 'react-native'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

const tabs=[
  ['会话','bubble.left','bubble.left.fill'],
  ['聊天','ellipsis.bubble','ellipsis.bubble.fill'],
  ['项目','folder','folder.fill'],
  ['我','person','person.fill'],
] as const
export type Tab=typeof tabs[number][0]

export function TabBar({tab,select,bottom}:{tab:Tab,select(tab:Tab):void,bottom:number}){
  return <View style={[s.row,{gap:0,height:50+bottom,paddingBottom:bottom,borderTopWidth:.5,borderColor:colors.line,backgroundColor:colors.rail}]}>
    {tabs.map(([name,icon,filled])=>{
      const active=tab===name
      const color=active?colors.accent:colors.ink
      return <Tap key={name} accessibilityRole="tab" accessibilityState={{selected:active}} onPress={()=>select(name)}
        style={[s.tap,{flex:1,height:50,gap:3}]}>
        <View>
          <Icon name={active?filled:icon} color={color} size={23} weight={active?'medium':'regular'}/>
        </View>
        <Text style={{color,fontSize:10.5}}>{name}</Text>
      </Tap>
    })}
  </View>
}
