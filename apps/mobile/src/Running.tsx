import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Text, View } from 'react-native'
import { elapsed } from '@clef/product/process'
import { Avatar } from './Avatar'
import { useEffects, useForeground } from './Motion'
import { useStatusVisibility } from './Reader'
import { colors } from './theme'
import { s } from './ui'

function Elapsed({start}:{start:number}) {
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return <Text style={[s.caption,{fontVariant:['tabular-nums']}]}>{elapsed(Math.max(0,now-start))}</Text>
}

export function Running({label,startedAt,children}:{label:string,startedAt?:number,children?:ReactNode}) {
  const {ref,visible}=useStatusVisibility()
  const foreground=useForeground()
  const {motion}=useEffects()
  const phase=useRef(new Animated.Value(0)).current
  useEffect(()=>{
    if(!motion || !foreground || !visible)return
    const loop=Animated.loop(Animated.timing(phase,{toValue:1,duration:1200,easing:Easing.linear,useNativeDriver:true,isInteraction:false}))
    loop.start()
    return ()=>{loop.stop();phase.setValue(0)}
  },[motion,foreground,visible,phase])
  return <View ref={ref} collapsable={false} style={[s.row,{minHeight:36,flexShrink:1,gap:6}]}>
    <View style={[s.row,{gap:3}]}>
      {[0,.14,.28].map(offset=>{
        const inputRange=[offset,offset+.25,offset+.5]
        return <Animated.View key={offset} style={{width:4,height:4,borderRadius:2,backgroundColor:colors.accent,
          opacity:phase.interpolate({inputRange,outputRange:[.55,1,.55],extrapolate:'clamp'}),
          transform:[{translateY:phase.interpolate({inputRange,outputRange:[0,-3,0],extrapolate:'clamp'})}]}}/>
      })}
    </View>
    <Text numberOfLines={1} style={[s.summary,{flexShrink:1}]}>{label}</Text>
    {startedAt!=null && <Elapsed start={startedAt}/>}
    {children}
  </View>
}

export function ThinkingBubble({route,title,label,startedAt}:{route?:string,title?:string,label:string,startedAt?:number}){
  return <View style={{gap:6}}>
    <View style={[s.row,{gap:7}]}>
      <Avatar size={34} route={route}/>
      {!!title && <Text numberOfLines={1} style={[s.caption,{fontSize:12,lineHeight:14,flexShrink:1}]}>{title}</Text>}
    </View>
    <View style={{alignSelf:'flex-start',backgroundColor:colors.surface,borderRadius:8,paddingHorizontal:12,paddingVertical:5}}>
      <Running label={label} startedAt={startedAt}/>
    </View>
  </View>
}
