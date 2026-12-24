import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AccessibilityInfo, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native'
import type { ExternalLive, ExternalTurn, PhoneActivity } from '@clef/contracts'
import type { Client } from './client'
import { Attachments } from './Activity'
import { processSummary } from './conversation'
import { counts, FileChanges } from './FileChanges'
import { Changes } from './MessageTools'
import { useDismissal } from './Motion'
import { Sheet } from './Sheet'
import { action, recorded, StepList, type Row } from './Steps'
import { duration } from './reading'
import { colors } from './theme'
import { Icon, s } from './ui'
import type { Timeline } from './timeline'

type ProcessProps = {
  client:Client, session?:string, turn?:string, activity?:PhoneActivity, paths?:Set<string>,
  passed?:boolean, status?:'失败'|'已停止', running?:string, startedAt?:number, endedAt?:number,
  external?:ExternalTurn, live?:ExternalLive, earlier?():Promise<boolean>,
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
  const {client,session,turn,activity,paths,passed,external,live,native} = data
  const changes=activity?.files ?? external?.files
  const steps=useMemo(()=>{
    if(external)return external.process.map(item=>item.kind==='tool'?recorded(item,external.files):item)
    const rows:Row[]=[]
    for(const step of activity?.steps ?? []) if(step.title!=='思考摘要') rows.push(action(step))
    for(const line of native ?? [])if(line.kind==='step')rows.push({id:line.id,name:line.text,value:line.text,status:'done'})
    return rows
  },[activity,external,native])
  const summary=activity?.steps.filter(step=>step.title==='思考摘要').map(step=>step.detail).join('\n\n') ||
    native?.filter(line=>line.kind==='summary').map(line=>line.text).join('\n\n')
  const omitted=external?.omittedProcess ?? activity?.omittedSteps ?? 0
  const total=external?.processCount ?? activity?.stepCount ?? steps.length
  const [loading,load]=useState(false)
  const [failed,fail]=useState(false)
  const ref='steps/'+turn
  async function earlier(){
    if(data.earlier){
      load(true)
      fail(!await data.earlier())
      load(false)
    }else client.read(ref)
  }
  return <Sheet title="过程详情" close={()=>dismiss(()=>{close();restore()})} scrollable={false} modal={modal}
    detail={<Text style={[s.caption,{maxWidth:'50%'}]}>{seconds?duration(seconds):''}{!!changes?.length && counts(changes)}</Text>}>
    <View style={[s.row,{gap:4,padding:4,borderRadius:16,backgroundColor:colors.rail,marginBottom:12}]}>
      {['步骤 · '+total,'改动 · '+files].map((label,i)=>
        <Pressable key={i} accessibilityRole="tab" accessibilityState={{selected:tab===i}} hitSlop={4}
          style={{flex:1,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:12,
            backgroundColor:tab===i?colors.surface:undefined}} onPress={()=>change(i)}>
          <Text style={[s.text,{fontWeight:tab===i?'600':'400'}]}>{label}</Text>
        </Pressable>)}
    </View>
    <ScrollView key={tab} maintainVisibleContentPosition={{minIndexForVisible:0}} keyboardShouldPersistTaps="handled">
      {tab===1 ? changes ? <FileChanges files={changes} total={files} client={client} session={session} turn={turn}/> :
        paths ? <Changes paths={paths}/> : <Text style={s.caption}>暂无改动</Text> : <>
        <StepList items={steps} client={client} session={session} omitted={omitted} earlier={earlier}
          loading={loading} failed={failed || !!client.timeline?.failedItems.has(ref)}/>
        {!omitted && !steps.length && !summary && <Text style={s.caption}>暂无操作记录</Text>}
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
  const {visible,operations,seconds,files}=processSummary({
    startedAt:external?.durationMs!=null && !running?0:activity?.startedAt ?? external?.startedAt ?? live?.startedAt ?? data.startedAt,
    endedAt:running?undefined:external?.durationMs ?? external?.endedAt ?? activity?.endedAt ?? data.endedAt,
    steps:activity?.steps,omittedSteps:activity?.omittedSteps,
    operations:external?.operations ?? native?.reduce((n,line)=>n+Number(line.kind==='step'),0),
    fileCount:external?.fileCount ?? activity?.fileCount ?? activity?.files?.length ?? paths?.size
  },!!status,now)
  if (!running && !visible && !open && !external?.processCount && !files) return null
  const label=[status,running || (seconds ? '用时 '+duration(seconds):''),operations && operations+' 项操作',
    files && files+' 个文件'].filter(Boolean).join(' · ') || '查看过程'
  return <>
    <Pressable ref={trigger} accessibilityRole="button" accessibilityHint="查看过程详情" hitSlop={running ? 0 : 12}
      style={[s.row,{gap:running?8:4,minHeight:running?48:20,flex:running && !external?1:undefined,alignSelf:running?'stretch':'flex-start'}]}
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
