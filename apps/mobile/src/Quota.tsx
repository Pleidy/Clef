import { useEffect, useRef, useState } from 'react'
import { Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PhoneQuota, type PhoneInsights, type Execution } from '@clef/contracts'
import type { Client } from './client'
import { PercentRing } from './PercentRing'
import { colors, sizes } from './theme'
import { Avatar } from './Avatar'
import { routeName } from './tasks'
import { EmptyState, Icon, s, Tap } from './ui'

const labels={ '5h':'5 小时', weekly:'本周', pool:'共享额度' }

type Selection=Pick<Execution,'routeId'|'model'|'serviceId'>

export function watchQuota(client:Client,selection:Selection,show:(rows:PhoneQuota)=>void,once=false) {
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
    if(!once)timer=setTimeout(refresh,30000)
  }
  void refresh()
  return ()=>{active=false;clearTimeout(timer);clearTimeout(expiry)}
}

export function useQuota(client:Client,selected?:Selection,once=false) {
  const {routeId,model,serviceId}=selected ?? {}
  const device=client.online && client.supportsQuota ? client.device : undefined
  const key=JSON.stringify([routeId,serviceId,model])
  const [sample,set]=useState<{device:Client['device'],key:string,rows:PhoneQuota}>()
  useEffect(()=>{
    set(undefined)
    if(device && routeId)return watchQuota(client,{routeId,serviceId,model},rows=>set({device,key,rows}),once)
  },[client,device,key,routeId,serviceId,model,once])
  // Hide old data during render, before effects for a changed selection can run.
  return device && sample?.device===device && sample.key===key && sample.rows.length ? sample : undefined
}

export function quotaWarning(rows:PhoneQuota,route:string,status?:PhoneInsights['status'],now=Date.now()){
  const low=rows.find(q=>q.validUntil>now && q.remaining<20)
  if(low)return labels[low.window]+'额度剩余 '+low.remaining+'%'
  if(!status || status.paused || status.stale || now-status.generated>=35*60000 || now-status.observed>=45*60000)return
  const product=status.products.find(p=>p.id===(route==='claude'?'claude_code':route))
  if(product && !product.calibrating && (product.signal==='elevated' || product.signal==='watch'))
    return 'ModelDial 群体实测异常'
}

export function QuotaWarning({client,route,rows,open}:{client:Client,route:string,rows?:PhoneQuota,open():void}){
  const [hidden,hide]=useState(false)
  const [status,set]=useState<PhoneInsights['status']>()
  const device=client.online && client.supportsInsights?client.device:undefined
  useEffect(()=>{
    if(!device)return
    let live=true
    void client.modelInsights().then(data=>{if(live)set(data.status)},()=>{})
    return ()=>{live=false}
  },[client,device])
  const warning=quotaWarning(rows ?? [],route,device?status:undefined)
  if(hidden || !warning)return null
  return <View style={[s.row,{paddingHorizontal:14,gap:8,backgroundColor:colors.surface}]}>
    <Icon name="exclamationmark.circle" size={15} color={colors.amber}/>
    <Pressable onPress={open} style={[s.row,{flex:1,minHeight:36}]}>
      <Text style={[s.caption,{flex:1}]}>{routeName(client.local.catalog,route)} · {warning}</Text>
      <Text style={[s.caption,{color:colors.blue}]}>查看用量</Text>
    </Pressable>
    <Tap accessibilityLabel="关闭提醒" style={{padding:8}} onPress={()=>hide(true)}><Icon name="xmark" size={12} color={colors.muted}/></Tap>
  </View>
}

function resetTime(timestamp:number){
  const date=new Date(timestamp)
  const day=date.toDateString()===new Date().toDateString()?'今天':
    date.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})
  return day+' '+date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})+' 重置'
}

export function QuotaDetails({name,rows,driver}:{name:string,rows:PhoneQuota,driver?:string}) {
  return <View style={{padding:16,gap:14}}>
    <View style={s.row}>
      {driver && <Avatar size={26} route={driver}/>}
      <Text style={s.responseTitle}>{name} · 剩余额度</Text>
    </View>
    {rows.map(({window,remaining,resetsAt},i)=><View key={i} style={{gap:6}}>
      <View style={s.row}>
        <Text style={[s.text,{flex:1}]}>{labels[window]}</Text>
        <Text style={[s.text,{color:colors.blue,fontWeight:'600'}]}>{remaining}%</Text>
      </View>
      <View style={{height:6,borderRadius:3,backgroundColor:colors.line,overflow:'hidden'}}>
        <View style={{width:(remaining+'%') as `${number}%`,height:6,borderRadius:3,backgroundColor:colors.green}}/>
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

type Card={name:string,driver:string,rows:PhoneQuota}

export async function allQuotas(client:Client){
  const catalog=client.local.catalog
  const selections=new Map<string,Selection>()
  for(const route of catalog.routes ?? []){
    const models=route.models?.length?route.models:[{id:route.defaultModel,serviceId:undefined}]
    for(const {id:model,serviceId} of models){
      const selection={routeId:route.id,model,serviceId}
      selections.set(JSON.stringify(selection),selection)
    }
    for(const p of catalog.profiles)if(p.routeId===route.id && p.model){
      const selection={routeId:p.routeId,model:p.model,serviceId:p.serviceId}
      selections.set(JSON.stringify(selection),selection)
    }
  }
  const results=await Promise.all([...selections.values()].map(async selection=>({
    ...selection,rows:PhoneQuota.parse(await client.tool({kind:'quota',...selection})),
  })))
  const cards=new Map<string,Card>()
  const seen=new Set<string>()
  for(const {routeId,serviceId,model,rows} of results){
    const route=catalog.routes!.find(r=>r.id===routeId)!
    const service=catalog.modelServices?.find(m=>m.id===serviceId)?.name ?? route.models?.find(m=>m.serviceId===serviceId)?.serviceName
    const driver=route.driver ?? routeId
    const title=[routeName(catalog,routeId),service].filter(Boolean).join(' · ')
    for(const row of rows){
      if(row.validUntil<=Date.now())continue
      const pool=row.family ?? (row.window==='pool' && driver==='agy' && model ?
        /gemini/i.test(model)?'Gemini':/claude|gpt/i.test(model)?'Claude/GPT':'' : '')
      const id=JSON.stringify([routeId,serviceId,pool.toLowerCase()])
      const key=JSON.stringify([id,row.window,...(row.family?[]:[row.remaining,row.resetsAt])])
      if(seen.has(key))continue
      seen.add(key)
      if(!cards.has(id))cards.set(id,{name:pool && pool.toLowerCase()!==driver?title+' · '+pool:title,driver,rows:[]})
      cards.get(id)!.rows.push(row)
    }
  }
  return [...cards.values()]
}

export function QuotaScreen({client,back}:{client:Client,back():void}){
  const [cards,set]=useState<Card[]>([])
  const [revision,refresh]=useState(0)
  const [loading,wait]=useState(false)
  const [error,report]=useState('')
  const offline=!client.online?'电脑离线，连接后可获取额度':!client.supportsQuota?'请更新电脑端以查看用量与额度':''
  useEffect(()=>{
    if(offline)return
    let live=true
    wait(true)
    report('')
    allQuotas(client).then(value=>{if(live)set(value)},e=>{if(live)report(e.message)}).finally(()=>{if(live)wait(false)})
    return ()=>{live=false}
  },[client,offline,client.local.catalog,revision])
  const reload=()=>refresh(v=>v+1)
  const message=offline || error || (!cards.length && !loading?'暂无额度记录':'')
  return <>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>用量与额度</Text>
      <Tap style={s.navButton} accessibilityLabel="刷新额度" disabled={loading} onPress={reload}><Icon name="arrow.clockwise" size={19}/></Tap>
    </View>
    <ScrollView contentContainerStyle={{padding:14,gap:12,paddingBottom:48}}
      refreshControl={<RefreshControl refreshing={loading && !offline} onRefresh={reload}/>}>
      {message?<EmptyState icon={client.online?'chart.pie':'wifi.slash'} title={message}
        detail={offline || error ? undefined : '请确认电脑端已开启用量扩展并等待同步。'}/>:cards.map((card,i)=>
        <View key={i} style={{backgroundColor:colors.surface,borderRadius:10}}><QuotaDetails {...card}/></View>)}
    </ScrollView>
  </>
}
