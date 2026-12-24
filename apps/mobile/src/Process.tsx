import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AccessibilityInfo, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native'
import type { ExternalLive, ExternalMessageMeta, PhoneActivity } from '@clef/contracts'
import type { Client } from './client'
import { Attachments } from './Activity'
import { processSummary } from './conversation'
import { counts, FileChanges } from './FileChanges'
import { Changes } from './MessageTools'
import { useDismissal } from './Motion'
import { Sheet } from './Sheet'
import { action, recorded, Step, type Row } from './Steps'
import { duration } from './reading'
import { colors } from './theme'
import { Icon, s } from './ui'
import type { Timeline } from './timeline'

type ProcessProps = {
  client:Client, session?:string, turn?:string, activity?:PhoneActivity, paths?:Set<string>,
  passed?:boolean, status?:'失败'|'已停止', running?:string, startedAt?:number, endedAt?:number,
  external?:ExternalMessageMeta, outputs?:Record<string,string>, total?:number, live?:ExternalLive,
  native?:{kind:string,text:string,id:string}[], children?:ReactNode
}

function Reasoning({history,turn}:{history:Timeline,turn:string}) {
  const text = useSyncExternalStore(history.subscribe,()=>[...history.blocks.values()]
    .filter(b=>b.kind==='reasoningSummary' && b.turnId===turn).map(b=>b.text).join('\n'))
  return text ? <Text selectable style={s.caption}>{text}</Text> : null
}

// Keep the first visible step fixed while live operations arrive.
function Details({data,tab,change,seconds,files,close,restore}:{
  data:ProcessProps, tab:number, change(n:number):void, seconds:number, files:number, close():void, restore():void
}) {
  const {modal,dismiss}=useDismissal()
  const {client,session,turn,activity,paths,passed,external,live,outputs,native} = data
  const changes=activity?.files ?? external?.files
  const meta=live ?? external
  const steps=useMemo(()=>{
    const rows:Row[]=[]
    for(const step of activity?.steps ?? []) if(step.title!=='思考摘要') rows.push(action(step))
    if(meta?.tools)rows.push(...recorded(meta.tools,outputs,external?.files))
    for(const step of meta?.steps ?? [])rows.push({name:step.title,value:step.title,status:step.status})
    for(const line of native ?? [])if(line.kind==='step')rows.push({id:line.id,name:line.text,value:line.text,status:'done'})
    return rows
  },[activity,meta,outputs,external,native])
  const [first,show]=useState(()=>Math.max(0,steps.length-5))
  const summary=activity?.steps.filter(step=>step.title==='思考摘要').map(step=>step.detail).join('\n\n') ||
    meta?.thinking || native?.filter(line=>line.kind==='summary').map(line=>line.text).join('\n\n')
  return <Sheet title="过程详情" close={()=>dismiss(()=>{close();restore()})} scrollable={false} modal={modal}
    detail={<Text style={[s.caption,{maxWidth:'50%'}]}>{seconds?duration(seconds):''}{!!changes?.length && counts(changes)}</Text>}>
    <View style={[s.row,{gap:4,padding:4,borderRadius:16,backgroundColor:colors.rail,marginBottom:12}]}>
      {['步骤 · '+steps.length,'改动 · '+files].map((label,i)=>
        <Pressable key={i} accessibilityRole="tab" accessibilityState={{selected:tab===i}} hitSlop={4}
          style={{flex:1,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:12,
            backgroundColor:tab===i?colors.surface:undefined}} onPress={()=>change(i)}>
          <Text style={[s.text,{fontWeight:tab===i?'600':'400'}]}>{label}</Text>
        </Pressable>)}
    </View>
    <ScrollView key={tab} maintainVisibleContentPosition={{minIndexForVisible:0}} keyboardShouldPersistTaps="handled">
      {tab===1 ? changes ? <FileChanges files={changes.slice(0,25)} total={files} client={client} session={session} turn={turn}/> :
        paths ? <Changes paths={paths}/> : <Text style={s.caption}>暂无改动</Text> : <>
        {!first && steps.length===5 && <Text style={s.caption}>最后 5 项操作</Text>}
        {!!first && <Pressable style={[s.row,{gap:8,minHeight:44}]} accessibilityRole="button" onPress={()=>show(0)}>
          <Text style={[s.caption,{flexShrink:1}]}>展开更早的 {first} 项操作</Text>
          <Icon name="chevron.down" size={12} color={colors.muted}/>
        </Pressable>}
        {steps.slice(first).map((step,i)=><Step key={step.id ?? i+first} item={step}/>)}
        {!steps.length && !summary && <Text style={s.caption}>暂无操作记录</Text>}
        {passed && <Text style={s.caption}>检查通过</Text>}
        {!!summary && <Text selectable style={s.caption}>{summary}</Text>}
        {data.running && turn && client.timeline && !summary && <Reasoning history={client.timeline} turn={turn}/>}
        {!!live?.focus && <Text style={s.text}>{live.focus}</Text>}
        {!!live?.backgroundTasks && <Text style={s.caption}>{live.backgroundTasks} 个后台任务进行中</Text>}
        {activity && <Attachments client={client} activity={activity} process/>}
      </>}
    </ScrollView>
  </Sheet>
}

export function Process(data:ProcessProps) {
  const {running,status,activity,external,live,native,paths}=data
  const [open,show]=useState(false)
  const [tab,change]=useState(0)
  const [now,tick]=useState(Date.now)
  const trigger=useRef<React.ComponentRef<typeof Pressable>>(null)
  const {fontScale}=useWindowDimensions()
  const active=!!running
  useEffect(()=>{
    if (!active) return
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[active])
  const meta=live ?? external
  const {visible,operations,seconds,files}=processSummary({
    startedAt:external?.durationMs!=null?0:activity?.startedAt ?? live?.startedAt ?? data.startedAt,
    endedAt:external?.durationMs ?? activity?.endedAt ?? data.endedAt,
    steps:activity?.steps,
    operations:meta ? (meta.tools?.length ?? 0)+(meta.steps?.length ?? 0) : native?.reduce((n,line)=>n+Number(line.kind==='step'),0),
    fileCount:data.total ?? activity?.fileCount ?? activity?.files?.length ?? external?.files?.length ?? paths?.size
  },!!status,now)
  if (!running && !visible && !open) return null
  const label=[status,running || (seconds ? '用时 '+duration(seconds):''),operations && operations+' 项操作',
    !running && files && files+' 个文件'].filter(Boolean).join(' · ')
  return <>
    <Pressable ref={trigger} accessibilityRole="button" accessibilityHint="查看过程详情" hitSlop={running ? 0 : 12}
      style={[s.row,{gap:running?8:4,minHeight:running?48:20,flex:running?1:undefined,alignSelf:running?'stretch':'flex-start'}]}
      onPress={()=>show(true)}>
      {!!running && <Icon name="waveform" size={16} color={colors.muted}/>}
      <Text numberOfLines={running ? (fontScale>1?2:1) : undefined} style={[s.caption,{flexShrink:1},status==='失败' && {color:colors.red}]}>{label}</Text>
      {!!running && <Text style={[s.caption,{marginLeft:'auto',maxWidth:'35%'}]}>{duration(seconds)}</Text>}
      {!data.children && <Icon name="chevron.right" size={12} color={colors.muted}/>}
    </Pressable>
    {data.children}
    {open && <Details data={data} tab={tab} change={change} seconds={seconds} files={files} close={()=>show(false)}
      restore={()=>{if(trigger.current)AccessibilityInfo.sendAccessibilityEvent(trigger.current,'focus')}}/>}
  </>
}
