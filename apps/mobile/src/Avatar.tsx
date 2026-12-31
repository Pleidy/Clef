import { View } from 'react-native'
import { Icon } from './ui'

export function Avatar({route='',size=40,user,external,dot,group}:{
  route?:string,size?:number,user?:boolean,external?:boolean,dot?:boolean,group?:boolean
}){
  const claude=route.toLowerCase().includes('claude')
  const backgroundColor=user?'#397D80':group?'#6C65CA':external?'#34394E':claude?'#D77955':'#319DED'
  return <View style={{width:size,height:size,borderRadius:size/8,backgroundColor,alignItems:'center',justifyContent:'center'}}>
    <Icon name={user?'person.fill':group?'folder.fill':external?'terminal':claude?'sun.max.fill':'terminal.fill'} size={size*.64} color="white"/>
    {dot && <View style={{position:'absolute',width:10,height:10,right:-4,top:-4,borderRadius:5,backgroundColor:'#FA5151'}}/>}
  </View>
}
