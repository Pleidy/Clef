import { Image, View } from 'react-native'
import { colors } from './theme'

export function Avatar({route='',size=40,user,dot}:{
  route?:string,size?:number,user?:boolean,dot?:boolean
}){
  const name=route.toLowerCase()
  const source=user?require('../assets/avatars/user.png'):
    name==='codex'?require('../assets/avatars/codex.png'):
    name==='claude'||name==='claude code'?require('../assets/avatars/claude.png'):
    name==='agy'||name==='antigravity'?require('../assets/avatars/antigravity.png'):
    name==='gemini'||name==='gemini cli'?require('../assets/avatars/gemini.png'):
    require('../icon.png')
  const box={width:size,height:size,borderRadius:size>=48?6:5}
  return <View style={box}>
    <Image source={source} style={box}/>
    {dot && <View style={{position:'absolute',width:10,height:10,right:-3,top:-3,borderRadius:5,
      borderWidth:1.5,borderColor:colors.surface,backgroundColor:colors.red}}/>}
  </View>
}
