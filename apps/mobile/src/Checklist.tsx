import { useEffect, useRef, useState } from 'react'
import { Animated, Easing, Pressable, Text, useColorScheme, View } from 'react-native'
import type { Checklist } from '../../../packages/provider-admin/src/turns.ts'
import { checklistRange } from '@clef/product/process'
import { currentStep } from './conversation'
import { useReadingModal } from './Reader'
import { useEffects } from './Motion'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { Icon, s } from './ui'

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

export function ChecklistRows({plan,still=false,start=0,end=plan.steps.length}:{plan:Checklist,still?:boolean,start?:number,end?:number}) {
  return <View>
    {!!plan.intro && <Text style={[s.summary,{color:colors.soft,marginBottom:12}]}>{plan.intro}</Text>}
    {plan.steps.slice(start,end).map(({title,status},i)=>{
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

export function ChecklistCard({plan}:{plan:Checklist}) {
  const [open,show]=useState(false)
  const dark=useColorScheme()==='dark'
  useReadingModal(open)
  const index=currentStep(plan)
  const current=index<0 ? plan.steps.findIndex(s=>s.status==='pending') : index
  const [start,end]=checklistRange(plan.steps.length,current<0 ? plan.steps.length-1 : current)
  return <>
    <Pressable accessibilityRole="button" accessibilityHint="查看全部步骤" onPress={()=>show(true)}
      style={{borderWidth:0.5,borderColor:colors.line,backgroundColor:colors.checklist,borderRadius:12,paddingVertical:12,paddingHorizontal:14,marginVertical:6}}>
      <ChecklistRows plan={plan} start={start} end={end}/>
      {plan.steps.length>end-start && <Text style={s.caption}>查看全部 {plan.steps.length} 步</Text>}
    </Pressable>
    {open && <Sheet title="任务清单" close={()=>show(false)} backgroundColor={dark ? colors.surface : undefined}>
      <ChecklistRows plan={plan}/>
    </Sheet>}
  </>
}
