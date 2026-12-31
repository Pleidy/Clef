import { Image, View } from 'react-native'
import { colors } from './theme'

const codex=require('../assets/avatars/codex.png')
const claude=require('../assets/avatars/claude.png')
const antigravity=require('../assets/avatars/antigravity.png')
const gemini=require('../assets/avatars/gemini.png')
const agents=[codex,claude,antigravity,gemini]

export function Avatar({route='',size=40,user,external,dot,group,team}:{
  route?:string,size?:number,user?:boolean,external?:boolean,dot?:boolean,group?:boolean,team?:boolean
}){
  const name=route.toLowerCase()
  const source=user?require('../assets/avatars/user.png'):group?require('../icon.png'):external?require('../assets/avatars/external.png'):
    name.includes('claude')?claude:name==='agy'||name.includes('antigravity')?antigravity:name.includes('gemini')?gemini:codex
  const box={width:size,height:size,borderRadius:size>=48?6:5}
  const tile=(size-6)/2
  return <View style={box}>
    {team?<View style={[box,{backgroundColor:colors.active,flexDirection:'row',flexWrap:'wrap',padding:2,gap:2}]}>
      {agents.map((image,i)=><Image key={i} source={image} style={{width:tile,height:tile,borderRadius:3}}/>)}
    </View>:<Image source={source} style={box}/>}
    {dot && <View style={{position:'absolute',width:10,height:10,right:-3,top:-3,borderRadius:5,
      borderWidth:1.5,borderColor:colors.surface,backgroundColor:colors.red}}/>}
  </View>
}
