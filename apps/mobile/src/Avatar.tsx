import { useSyncExternalStore } from 'react'
import { Image, View } from 'react-native'
import { avatarUri, subscribeAvatar } from './avatar-prefs'
import { Icon } from './ui'
import { colors } from './theme'

function UserAvatar({size}:{size:number}){
  const uri=useSyncExternalStore(subscribeAvatar,avatarUri)
  const badge=Math.round(size*.41)
  return <View style={{width:size,height:size}}>
    <Image source={uri?{uri}:require('../icon.png')}
      style={{width:size,height:size,borderRadius:Math.round(size*.23),backgroundColor:'#ECF2FF'}}/>
    {!uri && <View style={{position:'absolute',right:-badge*.14,bottom:-badge*.23,
      width:badge+3,height:badge+3,borderRadius:badge,borderWidth:1.5,borderColor:'white',
      backgroundColor:'#1677FF',alignItems:'center',justifyContent:'center'}}>
      <Icon name="iphone" size={Math.round(badge*.69)} color="white"/>
    </View>}
  </View>
}

export function Avatar({route='',size=40,user,dot}:{
  route?:string,size?:number,user?:boolean,dot?:boolean
}){
  if(user)return <UserAvatar size={size}/>
  const name=route.toLowerCase()
  const source=name==='codex'?require('../assets/avatars/codex.png'):
    name==='claude'||name==='claude code'?require('../assets/avatars/claude.png'):
    name==='agy'||name==='antigravity'?require('../assets/avatars/antigravity.png'):
    name==='gemini'||name==='gemini cli'?require('../assets/avatars/gemini.png'):
    require('../icon.png')
  const box={width:size,height:size,borderRadius:size===34?8:size>=48?6:5}
  return <View style={box}>
    <Image source={source} style={box}/>
    {dot && <View style={{position:'absolute',width:10,height:10,right:-3,top:-3,borderRadius:5,
      borderWidth:1.5,borderColor:colors.surface,backgroundColor:colors.red}}/>}
  </View>
}
