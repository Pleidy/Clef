import { Text, View } from 'react-native'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

const tabs=[
  ['会话','bubble.left','bubble.left.fill'],
  ['项目','folder','folder.fill'],
  ['待办','checkmark.square','checkmark.square.fill'],
  ['我','person','person.fill'],
] as const
export type Tab=typeof tabs[number][0]

export function TabBar({tab,select,pending,bottom}:{tab:Tab,select(tab:Tab):void,pending:number,bottom:number}){
  return <View style={[s.row,{gap:0,height:50+bottom,paddingBottom:bottom,borderTopWidth:.5,borderColor:colors.line,backgroundColor:colors.rail}]}>
    {tabs.map(([name,icon,filled])=>{
      const active=tab===name
      const color=active?colors.accent:colors.ink
      return <Tap key={name} accessibilityRole="tab" accessibilityState={{selected:active}} onPress={()=>select(name)}
        style={[s.tap,{flex:1,height:50,gap:3}]}>
        <View>
          <Icon name={active?filled:icon} color={color} size={23} weight={active?'medium':'regular'}/>
          {name==='待办' && pending>0 && <Text style={{position:'absolute',top:-5,left:19,color:'white',fontSize:11,fontWeight:'600',height:17,
            textAlign:'center',lineHeight:17,minWidth:17,paddingHorizontal:4,borderRadius:9,overflow:'hidden',backgroundColor:colors.red}}>{pending}</Text>}
        </View>
        <Text style={{color,fontSize:10.5}}>{name}</Text>
      </Tap>
    })}
  </View>
}
