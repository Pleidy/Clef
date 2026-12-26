import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Image, Pressable, Text, View, useWindowDimensions } from 'react-native'
import type { PhoneActivity } from '@clef/contracts'
import { formatCounts, processHeading, type ProcessCount, type ProcessStep } from '@clef/product/process'
import type { Client } from './client'
import { compactLine, detailGroups, failureReason, type ConversationTurn } from './conversation'
import { entry, fetchAttachment, type Picture } from './attachments'
import { Gallery } from './Pictures'
import { Attachments } from './Activity'
import { counts, FileChanges } from './FileChanges'
import { Response } from './Markdown'
import { Failure, Entry, Prompt, ReplyFooter, SteerLabel, type MessageMenu } from './MessageTools'
import { ChecklistRows } from './Checklist'
import { useRound, useReadingModal, useDisclosure } from './Reader'
import { Exchange, Step } from './Steps'
import { useDismissal } from './Motion'
import { Sheet } from './Sheet'
import { colors,sizes } from './theme'
import { Button, Icon, s } from './ui'

type Props={
  client:Client
  session:string
  turn:ConversationTurn
  activity?:PhoneActivity
  menu?:MessageMenu
  onLink?(id:string,turn?:string):void
  earlier?(indices:number[],display:(steps:ProcessStep[])=>boolean):Promise<number>
  agent?(id:string):void
  reply?:boolean
  tasks?:ReactNode
  decisions?:ReactNode
  tail?:ReactNode
  bubbles?:Map<string,string>
  headings?:Map<string,string>
}

function processPicture(client:Client,session:string,turn:string,ref:string,activity?:PhoneActivity):Picture {
  const legacy=activity?.assets.find(a=>a.id===ref)
  return {name:legacy?.name ?? ref.split('/').at(-1)!,async load(small=false) {
    let asset=legacy
    const local=client.timeline?.cursor.stream==='session/'+session && /^\d+$/.test(ref)
    if(!asset && local) {
      const key=(small?'picture/':'original/')+ref+'/'+turn
      const history=client.timeline!
      if(!history.pictures.has(key))await client.requestItem(key)
      asset=history.pictures.get(key)
    } else if(!asset)asset=await client.externalPicture(session,ref,!small)
    if(!asset)throw Error('图片不可用')
    const file=entry(client.current!.deviceId,turn,0,asset,!!legacy && small)
    return fetchAttachment(client,local ? client.currentSubscription! : activity?.subscriptionId ?? 'preview',file,()=>{})
  }}
}

function Thumb({picture,open,extra,index,expanded}:{picture:Picture,open():void,extra:number,index:number,expanded:boolean}) {
  const [uri,show]=useState<string>()
  useEffect(()=>{
    let live=true
    void picture.load(true).then(value=>{if(live)show(value)},()=>{if(live)show('')})
    return ()=>{live=false}
  },[picture])
  if(uri==='')return null
  return <Pressable accessibilityRole="button" accessibilityLabel={'查看图片 '+(index+1)+(extra?'，另有 '+extra+' 张':'')}
    accessibilityState={{expanded}} onPress={open} style={[s.tap,{alignItems:'flex-end'}]}>
    <View style={[s.picture,{width:37,height:28,borderRadius:5,borderWidth:0.5,borderColor:colors.line}]}>
      {!!uri && <Image source={{uri}} onError={()=>show('')} style={{width:37,height:28}}/>}
      {!!extra && <View style={s.morePictures}><Text style={{fontSize:12,color:'white'}}>+{extra}</Text></View>}
    </View>
  </Pressable>
}

function Summary({items,expanded,toggle,images=[],total=0,open,selected}:{
  items:{category:string,text:string}[],expanded:boolean,toggle():void,images?:Picture[],total?:number,open?(i:number):void,selected?:number
}) {
  const {width,fontScale}=useWindowDimensions()
  const [measured,measure]=useState<number>()
  const line=compactLine(items,total,measured ?? width-sizes.margin*2,fontScale)
  return <View style={[s.row,{gap:0,marginVertical:fontScale>1?3:-6}]} onLayout={e=>measure(e.nativeEvent.layout.width)}>
    <Pressable style={[s.row,{flex:1,minHeight:44,gap:4}]} accessibilityRole="button"
      accessibilityLabel={items.map(i=>i.text).join('，')} accessibilityState={{expanded}} onPress={toggle}>
      <Text numberOfLines={line.lines} adjustsFontSizeToFit={fontScale<=1} style={[s.summary,{flexShrink:1}]}>{line.text}{line.lines===2 && (expanded?' ⌄':' ›')}</Text>
      {line.lines===1 && <Icon name={expanded?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>}
    </Pressable>
    {images.slice(0,line.visible).map((p,i)=><Thumb picture={p} key={i} index={i} expanded={selected===i}
      extra={i===line.visible-1?line.extra:0} open={()=>open!(i)}/>)}
  </View>
}

function Section({data,index,indices}:{data:Props,index:number,indices:number[]}) {
  const {client,session,turn,activity,earlier,agent}=data
  const segment=turn.segments[index]
  const items=formatCounts(segment.counts)
  const {modal,dismiss}=useDismissal()
  const [opened,set]=useState(false)
  const [selected,select]=useState<number>()
  const [steps,show]=useState<ProcessStep[]>()
  const [failed,fail]=useState(false)
  const [attempt,retry]=useState(0)
  const [missing,omit]=useState<number>()
  const gallery=selected!=null
  useReadingModal(opened || gallery)
  const imageRefs=segment.images?.join('\n') ?? ''
  const preview=useMemo(()=>imageRefs ? imageRefs.split('\n').map(ref=>processPicture(client,session,turn.id,ref,activity)):[],
    [client,session,turn.id,imageRefs,activity?.subscriptionId,client.currentSubscription])
  const needsMore=gallery && (segment.imageCount ?? 0)>preview.length
  useEffect(()=>{
    if(!opened && !needsMore)return
    let live=true
    async function load(){
      fail(false)
      if(earlier){
        omit(undefined)
        const unavailable=await earlier(indices,rows=>{
          if(live && rows.length && (!needsMore || rows.flatMap(s=>s.images ?? []).length===segment.imageCount))show(rows)
          return live
        })
        if(live)omit(unavailable)
        return
      }
      const rows:ProcessStep[]=[]
      for(const i of indices) {
        const part=turn.segments[i]
        if(part?.ref?.startsWith('steps/')) {
          await client.requestItem(part.ref)
          const missing=client.timeline?.activity.get(turn.id)?.omittedSteps
          if(live && missing){show(part.steps ?? []);omit(missing)}
          return
        }
        if(part?.ref && !part.steps) {
          await client.requestItem(part.ref)
          rows.push(...client.timeline!.details.get(part.ref) ?? [])
        } else rows.push(...part?.steps ?? [])
      }
      if(live){show(rows);omit(turn.missing ?? 0)}
    }
    void load().catch(()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[opened,needsMore,attempt,segment,client,client.online])
  const pictures=useMemo(()=>needsMore && steps ? steps.flatMap(step=>step.images ?? [])
    .map(ref=>processPicture(client,session,turn.id,ref,activity)) : preview,[needsMore,steps,preview])
  return <>
    <Summary items={items} expanded={opened} toggle={()=>set(true)} total={segment.imageCount} images={preview}
      selected={selected} open={select}/>
    {needsMore && !steps && !failed && <Text style={s.caption}>正在读取图片…</Text>}
    {(opened || needsMore && failed) && <Sheet multiline
      title={formatCounts(segment.counts.map(c=>({...c,failed:0}))).map(i=>i.text).join('，')} modal={modal} close={()=>{set(false);select(undefined)}}>
      {failed ? <Button quiet title="读取失败，点按重试" onPress={()=>retry(n=>n+1)}/> :
        missing ? <Text style={s.caption}>更早的 {missing} 步未显示</Text> :
        (earlier ? missing==null : !steps) && <Text style={[s.caption,!steps && {minHeight:44}]}>
          {steps?.length ? '正在读取更早的步骤…' : '正在读取…'}
        </Text>}
      {steps?.map(step=>!(turn.checklist && step.category==='plan') && <Step key={step.id} item={step} turn={turn} client={client} session={session}
        agent={agent && step.agentId ? ()=>dismiss(()=>{set(false);agent(step.agentId!)}):undefined}/>)}
    </Sheet>}
    {selected!=null && pictures[selected] && (!needsMore || steps) &&
      <Gallery pictures={pictures} start={selected} close={()=>select(undefined)}/>}
  </>
}

function Files({client,session,turn}:Props) {
  const [open,set]=useState(false)
  useReadingModal(open)
  const title='已修改 '+turn.fileCount+' 个文件'
  const changed=turn.files.some(f=>f.additions!=null || f.deletions!=null)
  return <>
    <Pressable style={[s.row,s.file,{gap:10,paddingHorizontal:14,marginTop:4}]} accessibilityRole="button" accessibilityLabel={title}
      accessibilityState={{expanded:open}} onPress={()=>set(true)}>
      <Text style={[s.text,{flex:1,fontSize:15,fontWeight:'500'}]}>{title}</Text>
      {changed && counts(turn.files)}
      <Icon name="chevron.right" size={12} color={colors.muted}/>
    </Pressable>
    {open && <Sheet multiline title="文件改动" close={()=>set(false)}>
      <FileChanges files={turn.files} total={turn.fileCount} client={client} session={session} turn={turn.id}/>
    </Sheet>}
  </>
}

function heading(turn:ConversationTurn) {
  const ms=turn.durationMs ?? (turn.startedAt!=null && turn.endedAt!=null ? turn.endedAt-turn.startedAt : undefined)
  const counts:ProcessCount[]=[]
  for(const category of ['delete','push','publish','stop'] as const) {
    let count=0
    for(const part of turn.segments)count+=part.counts.find(c=>c.category===category)?.count ?? 0
    if(count)counts.push({category,count,failed:0})
  }
  return [{category:'time',text:processHeading(ms)},...formatCounts(counts)]
}

export const Process=memo(function Process(data:Props) {
  const {turn,client,session,menu,onLink,activity}=data
  const live=turn.status==='running' || turn.status==='waiting'
  const [open,toggle]=useDisclosure()
  const plan=!live && turn.checklist
  const fold=turn.collapsible || !!plan && turn.status==='completed' && !turn.error && turn.finalStart===0 && !!turn.result.length
  const round=useRound(turn.id,live,fold)
  const groups=detailGroups(turn.segments)
  const body=turn.segments.map((part,i)=>{
    const exchange=part.exchange
    const indices=groups.get(i)
    if(!indices && !exchange && !part.text && !part.truncated)return null
    return <View key={i} style={{gap:6}}>
      {exchange && ('kind' in exchange ? <Exchange client={client} session={session} item={exchange}/> :
        <View style={{gap:8}}>
          {!!data.headings?.get(exchange.messageId) && <Text style={s.text}>{data.headings.get(exchange.messageId)}</Text>}
          <Attachments client={client} input activity={client.inputs(exchange.messageId)} onMenu={menu}/>
          <Prompt text={data.bubbles?.get(exchange.messageId) ?? exchange.prompt.replace(/^(?:照片附件|附件) · .*$/gm,'').trim()} onMenu={menu}/>
          <SteerLabel/>
        </View>)}
      {!!part.text && <Response onMenu={menu} onLink={onLink} text={part.text} activity={activity}/>}
      {part.truncated && <Button title="读取完整正文" quiet onPress={()=>client.read(part.ref?.replace(/^segment\//,'body/') ?? 'body/'+i+'/'+turn.id)}/>}
      {indices && <Section data={data} index={i} indices={indices}/>}
    </View>
  })
  const text=turn.result.join('\n\n')
  const end=turn.finalStart
  return <View style={{gap:6,marginTop:round.heading?4:6}}>
    {round.heading && <Summary items={heading(turn)} expanded={round.expanded} toggle={round.toggle}/>}
    {round.expanded && body.slice(0,end)}
    {round.expanded && data.decisions}
    {plan && fold && round.expanded && <ChecklistRows plan={plan} still/>}
    <View collapsable={false} ref={round.result} style={{gap:12}}>
      {body.slice(end)}
      {plan && !fold && <>
        <Summary items={[{category:'plan',text:'任务清单 · 已完成 '+plan.steps.filter(s=>s.status==='done').length+'/'+plan.steps.length}]}
          expanded={open} toggle={toggle}/>
        {open && <ChecklistRows plan={plan} still/>}
      </>}
      {turn.fileCount>0 && <Files {...data}/>}
      <Attachments client={client} activity={activity} body={text}/>
      {turn.status==='stopped' && <View style={[s.row,{marginTop:-6}]}><View style={{flex:1}}><Entry name="stop.fill" label="已停止"/></View>{data.tail}</View>}
      {turn.status==='failed' && <Failure text={turn.error} onMenu={menu} reason={failureReason(turn.error)}>{data.tail}</Failure>}
      {data.reply && !live && (text && turn.status==='completed' ? <ReplyFooter text={text} onMenu={menu}>{data.tasks}</ReplyFooter> : data.tasks)}
    </View>
  </View>
})
