import { useSyncExternalStore } from 'react'
import { Image, View } from 'react-native'
import { avatarUri, subscribeAvatar } from './avatar-prefs'
import { Icon } from './ui'
import { colors } from './theme'

function PhoneAvatar({size,uri}:{size:number,uri?:string}){
  const badge=Math.round(size*.34)
  return <View style={{width:size,height:size,borderRadius:Math.round(size*.23),overflow:'hidden',backgroundColor:'#ECF2FF'}}>
    <Image source={uri?{uri}:require('../icon.png')} style={{width:size,height:size}}/>
    {!uri && <View style={{position:'absolute',right:2,bottom:2,width:badge,height:badge,
      borderRadius:badge/2,borderWidth:1,borderColor:'white',backgroundColor:'#1677FF',alignItems:'center',justifyContent:'center'}}>
      <Icon name="iphone" size={Math.round(badge*.7)} color="white"/>
    </View>}
  </View>
}

function UserAvatar({size}:{size:number}){
  const uri=useSyncExternalStore(subscribeAvatar,avatarUri)
  return <PhoneAvatar size={size} uri={uri}/>
}

export function Avatar({route='',size=40,user,phoneBadge,dot}:{
  route?:string,size?:number,user?:boolean,phoneBadge?:boolean,dot?:boolean
}){
  if(user)return <UserAvatar size={size}/>
  if(phoneBadge)return <PhoneAvatar size={size}/>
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
