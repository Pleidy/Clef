import { Avatar } from './Avatar'
import { routeName } from './tasks'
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
import { parseMessage } from './reading'
import { Failure, Entry, Prompt, ReplyFooter, SteerLabel, type MessageMenu } from './MessageTools'
import { Running } from './Running'
import { ChecklistCard, ChecklistRows } from './Checklist'
import { useRound, useReadingModal, useDisclosure } from './Reader'
import { Exchange, Step } from './Steps'
import { useDismissal } from './Motion'
import { Sheet } from './Sheet'
import { colors,sizes } from './theme'
import { Button, Icon, s } from './ui'

type Props={
  client:Client
  session:string
  routeId?:string
  model?:string
  turn:ConversationTurn
  activity?:PhoneActivity
  menu?:MessageMenu
  onLink?(id:string,turn?:string):void
  earlier?(indices:number[],display:(steps:ProcessStep[])=>boolean):Promise<number>
  agent?(id:string):void
  running?:boolean
  startedAt?:number
  reply?:boolean
  tasks?:ReactNode
  decisions?:ReactNode
  deliveries?:ReactNode
  historyNotes?:string[]
  historical?:boolean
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
    const file=entry(client.mediaKey,turn,0,asset,!!legacy && small)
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

function Summary({items,expanded,toggle,images=[],total=0,open,selected,running}:{
  running?:ReactNode
  items:{category:string,text:string}[],expanded:boolean,toggle():void,images?:Picture[],total?:number,open?(i:number):void,selected?:number
}) {
  const {width,fontScale}=useWindowDimensions()
  const [measured,measure]=useState<number>()
  const available=measured ?? width-sizes.margin*2
  const line=compactLine(items,total,available,fontScale)
  const visible=running ? Math.min(total,available>=380?3:2) : line.visible
  return <View style={[s.row,{gap:0,marginVertical:fontScale>1?3:-6}]} onLayout={e=>measure(e.nativeEvent.layout.width)}>
    <Pressable style={[s.row,{flexGrow:1,flexShrink:1,minHeight:44,gap:4}]} accessibilityRole="button"
      accessibilityLabel={running ? undefined : items.map(i=>i.text).join('，')} accessibilityState={{expanded}} onPress={toggle}>
      {running ?? <>
      <Text numberOfLines={line.lines} adjustsFontSizeToFit={fontScale<=1} style={[s.summary,{flexShrink:1}]}>{line.text}{line.lines===2 && (expanded?' ⌄':' ›')}</Text>
      {line.lines===1 && <Icon name={expanded?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>}
      </>}
    </Pressable>
    {images.slice(0,visible).map((p,i)=><Thumb picture={p} key={i} index={i} expanded={selected===i}
      extra={i===visible-1?total-visible:0} open={()=>open!(i)}/>)}
  </View>
}

function Section({data,index,indices,running}:{data:Props,index:number,indices:number[],running?:ReactNode}) {
  const {client,session,turn,activity,earlier,agent}=data
  const segment=turn.segments[index]
  const items=formatCounts(segment.counts,false,false)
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
    <Summary running={running} items={items} expanded={opened} toggle={()=>set(true)} total={segment.imageCount} images={preview}
      selected={selected} open={select}/>
    {needsMore && !steps && !failed && <Text style={s.caption}>正在读取图片…</Text>}
    {(opened || needsMore && failed) && <Sheet multiline
      title={formatCounts(segment.counts).map(i=>i.text).join('，') || turn.running!} modal={modal} close={()=>{set(false);select(undefined)}}>
      {!turn.fileCount && <HistoryNotes notes={data.historyNotes}/>}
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

function HistoryNotes({notes}:{notes?:string[]}) {
  return notes?.map((line,i)=><Text key={i} selectable style={[s.caption,{paddingVertical:5}]}>{line}</Text>)
}

function HistoryDetails({notes}:{notes:string[]}) {
  const [open,toggle]=useDisclosure()
  return <>
    <Pressable style={s.tap} accessibilityRole="button" accessibilityState={{expanded:open}} onPress={toggle}>
      <Text style={s.caption}>{open?'收起执行记录':'查看执行记录'}</Text>
    </Pressable>
    {open && <HistoryNotes notes={notes}/>}
  </>
}

function Files({client,session,turn,historyNotes}:Props) {
  const [open,set]=useState(false)
  useReadingModal(open)
  const title='已修改 '+turn.fileCount+' 个文件'
  const changed=turn.files.some(f=>f.additions!=null || f.deletions!=null)
  return <>
    <Pressable style={[s.row,{gap:6,minHeight:42,borderRadius:8,paddingHorizontal:12,marginTop:8,borderWidth:.5,borderColor:colors.line}]} accessibilityRole="button" accessibilityLabel={title}
      accessibilityState={{expanded:open}} onPress={()=>set(true)}>
      <Text style={[s.text,{flexGrow:1,flexShrink:1,fontSize:14,fontWeight:'500'}]}>{title}</Text>
      {changed && counts(turn.files)}
      <Icon name="chevron.right" size={12} color={colors.muted}/>
    </Pressable>
    {open && <Sheet multiline title="文件改动" close={()=>set(false)}>
      <HistoryNotes notes={historyNotes}/>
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
  const [full,toggleFull]=useDisclosure()
  const [long,setLong]=useState(false)
  const plan=!live && turn.checklist
  const fold=turn.collapsible || !!plan && turn.status==='completed' && !turn.error && turn.finalStart===0 && !!turn.result.length
  const round=useRound(turn.id,live,fold)
  const [selected,select]=useState<number>()
  useReadingModal(selected!=null)
  const refs=turn.segments.slice(0,turn.finalStart).flatMap(segment=>{
    const loaded=segment.steps?.flatMap(step=>step.images ?? [])
    return loaded?.length ? loaded : segment.images ?? []
  })
  const pictures=useMemo(()=>refs.map(ref=>processPicture(client,session,turn.id,ref,activity)),
    [client,session,turn.id,activity,JSON.stringify(refs)])
  const groups=detailGroups(turn.segments)
  const end=turn.finalStart
  const last=turn.segments.length-1
  const active=data.running && turn.status!=='waiting'
  if(active && turn.running && end===last+1 && last>=0 && !groups.has(last))groups.set(last,[last])
  const merged=active && groups.has(last)
  const status=active ? <Running startedAt={turn.startedAt ?? data.startedAt}
    label={turn.running || '思考中'}>
    {merged && <Icon name="chevron.right" size={12} color={colors.muted}/>}
  </Running> : undefined
  const checklist=live && !!turn.checklist?.steps.length && <ChecklistCard plan={turn.checklist}/>
  const text=turn.result.join('\n\n')
  const files=<>
    {turn.fileCount>0 && <Files {...data}/>}
    <Attachments client={client} activity={activity} body={text}/>
  </>
  const records=!turn.fileCount && !groups.size ? [...data.historyNotes ?? []] : []
  if(turn.status==='failed' && data.historical && turn.error)records.push(turn.error)
  const row=client.summary.sessions.find(r=>r.session===session)
  const provider=data.routeId ?? row?.execution?.routeId ?? row?.provider
  const driver=provider && (client.local.catalog.routes?.find(r=>r.id===provider)?.driver ?? provider)
  const nickname=[provider && routeName(client.local.catalog,provider),data.model ?? row?.execution?.model].filter(Boolean).join(' · ')
  const wide=!!(turn.fileCount || turn.checklist || text.includes('```') || activity?.assets.length)
  const {width:screenWidth}=useWindowDimensions()
  const fullWidth=screenWidth-24
  // Rich content needs a fixed width on the first FlashList measurement.
  const short=turn.status==='completed' && !data.tasks && !records.length &&
    !wide && !round.heading && !groups.size && !plan && !data.deliveries &&
    !text.includes('\n') && text.length<=36 && turn.segments.length===1
  const paragraph=short && parseMessage(text)[0]
  const compact=paragraph && paragraph.type==='paragraph' && paragraph.tokens?.every(t=>t.type==='text')
  const blocks:ReactNode[]=[]
  let parts:ReactNode[]=[]
  function bubble(){
    if(!parts.length)return
    blocks.push(<View key={'agent'+blocks.length} style={{gap:6}}>
      <View style={[s.row,{gap:7}]}>
        <Avatar size={26} route={driver}/>
        {!!nickname && <Text numberOfLines={1} style={[s.caption,{fontSize:12,lineHeight:14,flexShrink:1}]}>{nickname}</Text>}
      </View>
      <View style={[{backgroundColor:colors.surface,borderRadius:8,paddingHorizontal:12,paddingVertical:9,gap:6},
        compact?{alignSelf:'flex-start',maxWidth:fullWidth}:{width:fullWidth}]}>
        {parts}
      </View>
    </View>)
    parts=[]
  }
  if(round.heading)parts.push(<Summary key="heading" items={heading(turn)} expanded={round.expanded} toggle={round.toggle}
    total={round.expanded?0:pictures.length} images={round.expanded?[]:pictures} open={select} selected={selected}/>)
  const body=turn.segments.map((part,i)=>{
    const exchange=part.exchange
    const indices=groups.get(i)
    if(!indices && !exchange && !part.text && !part.truncated)return null
    const input=exchange && ('kind' in exchange ? <Exchange client={client} session={session} item={exchange}/> :
        <View style={{gap:8}}>
          {!!data.headings?.get(exchange.messageId) && <Text style={s.text}>{data.headings.get(exchange.messageId)}</Text>}
          <Attachments client={client} input activity={client.inputs(exchange.messageId)} onMenu={menu}/>
          <Prompt text={data.bubbles?.get(exchange.messageId) ?? exchange.prompt.replace(/^(?:照片附件|附件) · .*$/gm,'').trim()} onMenu={menu}/>
          <SteerLabel/>
        </View>)
    return {input,output:<View key={i} style={{gap:6}}>
      {!!part.text && <Response onMenu={menu} onLink={onLink} text={part.text} activity={activity}/>}
      {merged && i===last && <>{data.decisions}{files}{checklist}</>}
      {indices && <Section data={data} index={i} indices={indices} running={merged && i===last ? status : undefined}/>}
    </View>}
  })
  function append(items:typeof body){
    let start=parts.length
    for(const item of items)if(item){
      if(item.input){
        bubble()
        start=0
        blocks.push(<View key={'exchange'+blocks.length}>{item.input}</View>)
      }
      parts.push(item.output)
    }
    return start
  }
  if(round.expanded){
    append(body.slice(0,end))
    if(!merged && data.decisions)parts.push(data.decisions)
    if(plan && fold)parts.push(<ChecklistRows key="plan" plan={plan} still/>)
  }
  const before=append(body.slice(end))
  const result=parts.splice(before)
  const clipped=long && !full
  parts.push(<View key="result" collapsable={false} ref={round.result} style={{gap:8}}>
      {data.deliveries}
      {!live && text && result.length ? <>
        <View style={clipped && {maxHeight:252,overflow:'hidden'}}>
          <View style={{gap:8,flexShrink:0}} onLayout={clipped ? undefined : e=>setLong(e.nativeEvent.layout.height>260)}>
            {result}
          </View>
        </View>
        {long && <Pressable accessibilityRole="button" accessibilityState={{expanded:full}}
          style={[s.row,{gap:4,minHeight:32}]} onPress={toggleFull}>
          <Text style={[s.muted,{color:colors.blue}]}>{full?'收起':'展开全文'}</Text>
          <Icon name={full?'chevron.up':'chevron.down'} size={11} color={colors.blue}/>
        </Pressable>}
      </> : result}
      {plan && !fold && <>
        <Summary items={[{category:'plan',text:'任务清单 · 已完成 '+plan.steps.filter(s=>s.status==='done').length+'/'+plan.steps.length}]}
          expanded={open} toggle={toggle}/>
        {open && <ChecklistRows plan={plan} still/>}
      </>}
      {!merged && files}
      {turn.status==='stopped' && <View style={[s.row,{marginTop:-6}]}><View style={{flex:1}}><Entry name="stop.fill" label="已停止"/></View>{data.tail}</View>}
      {records.length>0 && <HistoryDetails notes={records}/>}
      {turn.status==='failed' && !data.historical && <Failure text={turn.error} onMenu={menu} reason={failureReason(turn.error)}>{data.tail}</Failure>}
      {data.reply && !live && text && turn.status==='completed' && <ReplyFooter text={text} onMenu={menu}/>}
      {data.tasks}
      {!merged && <>{checklist}{status}</>}
    </View>)
  bubble()
  return <View style={{gap:14,marginTop:6}}>
    {blocks}
    {selected!=null && pictures[selected] && <Gallery pictures={pictures} start={selected} close={()=>select(undefined)}/>}
  </View>
})
