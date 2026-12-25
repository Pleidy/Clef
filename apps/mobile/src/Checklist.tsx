import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Pressable, Text, useColorScheme, View } from 'react-native'
import type { Checklist } from '../../../packages/provider-admin/src/turns.ts'
import { useEffects } from './Motion'
import { Sheet } from './Sheet'
import { colors, sizes } from './theme'
import { Fade, Icon, s } from './ui'

function ProgressRing() {
  const {motion}=useEffects()
  const angle=useRef(new Animated.Value(0)).current
  useEffect(()=>{
    if (!motion) return
    const spin=Animated.loop(Animated.timing(angle,{toValue:1,duration:900,easing:Easing.linear,useNativeDriver:true,isInteraction:false}))
    spin.start()
    return ()=>spin.stop()
  },[motion,angle])
  return <View style={{width:15,height:15,borderRadius:8,borderWidth:1.8,borderColor:colors.line}}>
    <Animated.View style={{position:'absolute',inset:-1.8,borderWidth:1.8,borderRadius:8,borderColor:'transparent',
      borderLeftColor:colors.soft,borderTopColor:colors.soft,transform:[{rotate:angle.interpolate({inputRange:[0,1],outputRange:['0deg','360deg']})}]}}/>
  </View>
}

export function ChecklistRows({plan,still=false}:{plan:Checklist,still?:boolean}) {
  return <View>
    {!!plan.intro && <Text style={[s.summary,{color:colors.soft,marginBottom:12}]}>{plan.intro}</Text>}
    {plan.steps.map(({title,status},i)=>{
      const active=!still && status==='in_progress'
      const done=status==='done', skipped=status==='failed' || status==='skipped'
      return <View key={i} style={[s.row,{minHeight:38,gap:12,paddingVertical:6.5,alignItems:'flex-start'}]}>
        <View accessible accessibilityRole="image" accessibilityLabel={active?'进行中':done?'已完成':skipped?'已跳过':'未开始'}
          style={{width:17,height:25,alignItems:'center',justifyContent:'center',opacity:done || skipped ? .8 : 1}}>
          {active ? <ProgressRing/> : <Icon name={done?'checkmark.circle.fill':skipped?'minus.circle.fill':'circle.dotted'} color={colors.muted} size={17}/>}
        </View>
        <Text style={[s.text,{flex:1,color:active?colors.ink:colors.muted}]}>{title}</Text>
      </View>
    })}
  </View>
}

export function ChecklistLine({plan,index,title,ms,busy,stop}:{
  plan:Checklist,index:number,title:string,ms?:number,busy?:boolean,stop?:ReactNode
}) {
  const [open,show]=useState(false)
  const dark=useColorScheme()==='dark'
  return <>
    {index>=0 && <View style={[s.row,{height:44}]}>
      {!busy && <Fade running/>}
      <Pressable accessibilityRole="button" style={[s.row,{minHeight:44,flex:1,gap:0,paddingLeft:busy?25:sizes.modelInset,paddingTop:busy?0:10}]} onPress={()=>show(true)}>
        <Text style={[s.caption,{flexShrink:0}]} numberOfLines={1}>{index+1}/{plan.steps.length} ·&nbsp;</Text>
        <Text style={[s.caption,{flexShrink:1}]} numberOfLines={1}>{plan.steps[index].title}</Text>
        {ms!=null && <Text style={[s.caption,{flexShrink:0}]} numberOfLines={1}>&nbsp;· {ms<60000?Math.floor(ms/1000)+' 秒':Math.floor(ms/60000)+' 分'}</Text>}
        <View style={{marginLeft:5,flexShrink:0}}><Icon name="chevron.right" color={colors.muted} size={12}/></View>
      </Pressable>
      {stop}
    </View>}
    {open && <Sheet title={title} close={()=>show(false)} backgroundColor={dark ? colors.surface : undefined}>
      <ChecklistRows plan={plan}/>
    </Sheet>}
  </>
}
