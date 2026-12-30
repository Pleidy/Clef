import { Pressable, View } from 'react-native'
import { PercentRing } from './PercentRing'
import { uploadDiameter } from './layout'
import { sizes } from './theme'
import { Icon } from './ui'

export type PhotoUpload = { index:number, percent:number, cancel?:()=>void }

export function PhotoProgress({width,height,upload,name}:{
  width:number,height:number,upload:PhotoUpload,name:string
}) {
  const {percent,cancel}=upload
  const diameter=uploadDiameter(width,height)
  const compact=diameter<40
  return <View pointerEvents="box-none" style={{position:'absolute',bottom:0,right:0,width,height,
    alignItems:'center',justifyContent:'center',borderRadius:sizes.picture,backgroundColor:'rgba(0,0,0,.46)'}}>
    <View pointerEvents="none" accessible accessibilityRole="progressbar" accessibilityLabel={'正在上传'+name}
      accessibilityValue={{min:0,max:100,now:percent}}>
      <PercentRing diameter={diameter} percent={percent} color="white" track="rgba(255,255,255,.35)"/>
    </View>
    {cancel && <Pressable accessibilityRole="button" accessibilityLabel="取消上传并放回输入框"
      onPress={cancel} style={{position:'absolute',right:compact?-12:0,top:compact?-12:0,width:44,height:44,
        alignItems:'flex-end',paddingTop:compact?15:6,paddingRight:compact?15:6}}>
      <View style={{backgroundColor:'rgba(0,0,0,.5)',borderRadius:12,padding:compact?3:5}}>
        <Icon name="xmark" size={compact?11:13} color="white"/>
      </View>
    </Pressable>}
  </View>
}
