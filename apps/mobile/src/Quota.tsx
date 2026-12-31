import { useEffect, useRef, useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PhoneQuota, type Execution } from '@clef/contracts'
import type { Client } from './client'
import { PercentRing } from './PercentRing'
import { colors, sizes } from './theme'
import { s, Tap } from './ui'

const labels={ '5h':'5 小时', weekly:'本周', pool:'共享额度' }

type Selection=Pick<Execution,'routeId'|'model'|'serviceId'>

export function watchQuota(client:Client,selection:Selection,show:(rows:PhoneQuota)=>void) {
  let active=true
  let timer:ReturnType<typeof setTimeout>
  let expiry:ReturnType<typeof setTimeout>
  function publish(rows:PhoneQuota){
    clearTimeout(expiry)
    const now=Date.now()
    const valid=rows.filter(q=>q.validUntil>now)
    show(valid)
    if(valid.length)expiry=setTimeout(()=>publish(valid),Math.min(...valid.map(q=>q.validUntil))-now)
  }
  async function refresh(){
    let rows:PhoneQuota=[]
    try{
      rows=PhoneQuota.parse(await client.tool({kind:'quota',...selection}))
    }catch{ /* Unavailable quotas leave the model row at full width. */ }
    if(!active)return
    publish(rows)
    timer=setTimeout(refresh,30000)
  }
  void refresh()
  return ()=>{active=false;clearTimeout(timer);clearTimeout(expiry)}
}

export function useQuota(client:Client,selected?:Selection) {
  const {routeId,model,serviceId}=selected ?? {}
  const device=client.online && client.supportsQuota ? client.device : undefined
  const key=JSON.stringify([routeId,serviceId,model])
  const [sample,set]=useState<{device:Client['device'],key:string,rows:PhoneQuota}>()
  useEffect(()=>{
    set(undefined)
    if(device && routeId)return watchQuota(client,{routeId,serviceId,model},rows=>set({device,key,rows}))
  },[client,device,key,routeId,serviceId,model])
  // Hide old data during render, before effects for a changed selection can run.
  return device && sample?.device===device && sample.key===key && sample.rows.length ? sample : undefined
}

function resetTime(timestamp:number){
  const date=new Date(timestamp)
  const day=date.toDateString()===new Date().toDateString()?'今天':
    date.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})
  return day+' '+date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})+' 重置'
}

export function QuotaDetails({name,rows}:{name:string,rows:PhoneQuota}) {
  return <View style={{padding:16,gap:14}}>
    <Text style={s.responseTitle}>{name} · 剩余额度</Text>
    {rows.map(({window,remaining,resetsAt})=><View key={window} style={{gap:6}}>
      <View style={s.row}>
        <Text style={[s.text,{flex:1}]}>{labels[window]}</Text>
        <Text style={[s.text,{color:colors.blue,fontWeight:'600'}]}>{remaining}%</Text>
      </View>
      <View style={{height:6,borderRadius:3,backgroundColor:colors.line,overflow:'hidden'}}>
        <View style={{width:(remaining+'%') as `${number}%`,height:6,borderRadius:3,backgroundColor:colors.blue}}/>
      </View>
      {resetsAt!=null && <Text style={s.caption}>{resetTime(resetsAt)}</Text>}
    </View>)}
  </View>
}

export function QuotaButton({name,rows}:{name:string,rows:PhoneQuota}) {
  const ref=useRef<React.ComponentRef<typeof View>>(null)
  const {width,height}=useWindowDimensions()
  const safe=useSafeAreaInsets()
  const [anchor,position]=useState<number>()
  const first=rows[0]
  const close=()=>position(undefined)
  const bottom=anchor==null ? 0 : Math.min(height-safe.top-140,height-anchor+sizes.capsule+10)
  return <View ref={ref} collapsable={false}>
    <Tap style={[s.row,{gap:4,height:32,minWidth:56,justifyContent:'flex-end'}]} accessibilityLabel={name+'，'+labels[first.window]+'剩余 '+first.remaining+'%，查看额度详情'}
      onPress={()=>ref.current?.measureInWindow((_,y)=>position(y))}>
      <PercentRing diameter={14} percent={first.remaining} color={colors.green} track={colors.line}/>
      <Text style={s.modelName}>{first.remaining}%</Text>
    </Tap>
    {anchor!=null && <Modal transparent animationType="fade" onRequestClose={close}>
      <View style={{flex:1}} onAccessibilityEscape={close}>
        <Pressable accessibilityLabel="收起额度详情" onPress={close} style={StyleSheet.absoluteFill}/>
        <View accessibilityViewIsModal style={[s.menu,{position:'absolute',bottom,right:safe.right+sizes.margin,
          width:Math.min(268,width-safe.left-safe.right-2*sizes.margin),maxHeight:height-bottom-safe.top-8}]}>
          <ScrollView bounces={false}><QuotaDetails name={name} rows={rows}/></ScrollView>
        </View>
      </View>
    </Modal>}
  </View>
}
