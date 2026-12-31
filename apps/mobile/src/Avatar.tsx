import { Image, View } from 'react-native'
import { colors } from './theme'
import { Icon } from './ui'

export function Avatar({route='',size=40,user,external,dot,group}:{
  route?:string,size?:number,user?:boolean,external?:boolean,dot?:boolean,group?:boolean
}){
  const claude=route.toLowerCase().includes('claude')
  const backgroundColor=user?'#E89B5A':group?'#FFFFFF':external?'#3B4357':claude?'#D97757':'#1B82F6'
  const box={width:size,height:size,borderRadius:size>=48?6:5}
  return <View style={[box,{backgroundColor,alignItems:'center',justifyContent:'center'}]}>
    {group ? <Image source={require('../icon.png')} style={box}/> :
      <Icon name={user?'person.fill':external?'terminal':claude?'sun.max.fill':'terminal.fill'} size={size*.46} color="white"/>}
    {dot && <View style={{position:'absolute',width:10,height:10,right:-3,top:-3,borderRadius:5,
      borderWidth:1.5,borderColor:colors.surface,backgroundColor:colors.red}}/>}
  </View>
}
