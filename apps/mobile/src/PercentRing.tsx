import { Text, View, type ColorValue } from 'react-native'

export function PercentRing({percent,diameter,color,track}:{
  percent:number,diameter:number,color:ColorValue,track:ColorValue
}) {
  const degrees=percent*3.6
  // Clip each rotating half to fill clockwise from twelve o'clock.
  const rotations=[Math.min(degrees,180)-180,Math.max(0,degrees-180)-180]
  const radius=diameter/2
  const [borderWidth,fontSize]=diameter<30 ? [1.5,9] : diameter<40 ? [2,10] : [2.5,12]
  const ring={width:diameter,height:diameter,borderRadius:radius,borderWidth}
  return <View style={{width:diameter,height:diameter,alignItems:'center',justifyContent:'center'}}>
      <View style={[ring,{position:'absolute',borderColor:track}]}/>
      {rotations.map((rotation,i)=>{
        const left=i===0?radius:0
        const half={width:radius,height:diameter,overflow:'hidden' as const}
        return <View key={i} style={[half,{position:'absolute',top:0,left}]}>
          <View style={{width:diameter,height:diameter,left:-left,transform:[{rotate:rotation+'deg'}]}}>
            <View style={[half,{left}]}>
              <View style={[ring,{left:-left,borderColor:color}]}/>
            </View>
          </View>
        </View>
      })}
      {diameter>14 && <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{fontSize,
        maxWidth:diameter-6,color,fontVariant:['tabular-nums'],fontWeight:'600'}}>{Math.round(percent)}%</Text>}
  </View>
}
