import { useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native'
import { attentionFor, reminderId, type Decision } from '@clef/contracts'
import { elapsed } from '@clef/product/process'
import { ChecklistLine } from './Checklist'
import { currentStep, sessionTurns, type ConversationTurn } from './conversation'
import { Acknowledgement } from './Acknowledgement'
import { decisionKey, type Client } from './client'
import { liveQuestionBody, questionText, type Question } from './conversation'
import { Decide } from './Decide'
import { Questions } from './Questions'
import { Queue, queueEntries } from './Queue'
import { Receipt } from './Outgoing'
import { Sheet } from './Sheet'
import { active, type Session } from './tasks'
import { colors, sizes } from './theme'
import { Fade, Glass, Icon, s } from './ui'

export function Running({label,startedAt,queued,stop,plan,title,busy}:{
  plan?:ConversationTurn['checklist'],title?:string,busy?:boolean,label?:string,startedAt?:number,queued?:boolean,stop?:ReactNode}) {
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    if (queued || startedAt==null) return
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[queued,startedAt])
  const index=queued || !title ? -1 : currentStep(plan)
  return <>
    {plan && title && <ChecklistLine plan={plan} index={index} title={title} busy={busy} stop={stop}
      ms={startedAt==null?undefined:Math.max(0,now-startedAt)}/>}
    {!busy && index<0 && <View style={[s.row,{height:44,marginVertical:-8,paddingLeft:sizes.modelInset}]}>
      <Fade running/>
      <Text style={[s.caption,{flex:1,marginBottom:6}]} numberOfLines={1}>{queued?'排队中':(label || '正在处理')+
        (startedAt==null?'':' · '+elapsed(Math.max(0,now-startedAt)))}</Text>
      {stop}
    </View>}
  </>
}

function Request({client,request,session}:{client:Client,request:Decision,session:Session}) {
  const [review, show] = useState(false)
  const prompt = request.prompt
  const ack = <Acknowledgement client={client} id={reminderId(request)}/>
  if (prompt.kind === 'worktree') return <>
    <Pressable style={[s.row,{minHeight:48,paddingHorizontal:12,gap:8}]} accessibilityRole="button" onPress={()=>show(true)}>
      <Icon name="arrow.triangle.branch" size={16}/>
      <Text style={[s.caption,{flex:1}]}>变更待审阅{prompt.preview.files && ' · '+prompt.preview.files.length+' 个文件'}</Text>
      <Text style={[s.text,{color:colors.blue}]}>审阅</Text>
    </Pressable>
    {review && <Sheet full title={session.title} close={()=>show(false)}>
      <Decide client={client} request={request}/>
      {ack}
    </Sheet>}
  </>
  if (client.busy(request)) return <Text style={[s.caption,{padding:12}]}>等待电脑确认</Text>
  return <View style={{paddingHorizontal:4}}>
    <Decide client={client} request={request}>{ack}</Decide>
  </View>
}

export type Quick = Question & { key: string }
function QuickQuestion({client,session,quick}:{client:Client,session:Session,quick:Quick}) {
  const {key,group,turnId} = quick
  const history = client.timeline!
  const body = useSyncExternalStore(history.subscribe,()=>liveQuestionBody(history,turnId,group)) || quick.body
  const {error} = client.replyState(key)
  return <Questions fields={group.items.map((item,i)=>({
    label:questionText(item,body) || '问题 '+(i+1), options:item.options,required:true,
  }))} disabled={!client.canReply(session,key)} direct={group.items.length===1} submit={answers=>{
    const indices = group.items.map(({options},i)=>options.indexOf(answers[i]))
    const prompt = group.items.map(({title},i)=>group.items.length===1 ? answers[i] :
      (title || '问题 '+(i+1))+' '+answers[i]).join('\n')
    client.quickReply(session,key,indices,prompt)
  }}>
    {!!error && <Text accessibilityRole="alert" style={[s.caption,{color:colors.red}]}>{error}</Text>}
  </Questions>
}

export function ComposerStatus({client,session,id,quick,stop,external,connection,standalone}:{
  client:Client,session?:Session,id:string,quick?:Quick,stop?:ReactNode,standalone?:boolean,external?:ReactElement,connection():void
}) {
  const {height} = useWindowDimensions()
  const requests = client.summary.decisions.filter(r=>session && r.sessionId===session.session &&
    (client.showQuestions(session) || !['form','question'].includes(r.decision.prompt.kind)))
  const queue = external ? [] : queueEntries(client,id,session)
  const readOnly = client.device?.access==='readOnly'
  const waiting = !!requests.length || !!quick
  const rows:ReactElement[]=[]
  if (!client.online && !external) rows.push(<Pressable key="offline" style={[s.row,{gap:8,minHeight:44}]}
    accessibilityRole="button" accessibilityHint="查看连接状态或重试" onPress={connection}>
    <Icon name="wifi.slash" size={16} color={colors.muted}/>
    <Text style={[s.caption,{flex:1}]}>{readOnly?'连接中断':'连接中断，连上后发送'}</Text><Icon name="chevron.right" size={12} color={colors.muted}/>
  </Pressable>)
  if (external) rows.push(external)
  else if (readOnly) rows.push(<Text key="access" style={[s.caption,{padding:12}]}>这台手机仅可查看</Text>)
  else if (client.online && !client.local.catalog.routes) rows.push(<Text key="legacy" style={[s.caption,{padding:8}]}>连接新版电脑端可查看完整模型、执行过程和附件。</Text>)
  let running:ReactElement|undefined
  if (session) {
    if (!external && client.online && active(session) && (!waiting || stop)) {
      const turn=client.timeline && sessionTurns(client.timeline,session,client.local.prompts).findLast(t=>t.status!=='queued')
      running=<Running key={session.currentTurn} label={turn?.running} plan={turn?.checklist} title={session.title} queued={session.state==='queued'}
        startedAt={turn?.startedAt ?? session.startedAt} stop={stop}/>
    }
    for (const {decision} of requests) rows.push(<Request key={JSON.stringify(decisionKey(decision))} client={client} request={decision} session={session}/>)
    if (!requests.length && !quick && client.showQuestions(session) && session.state==='waiting') rows.push(<Acknowledgement key="waiting" client={client} id={attentionFor(session,client.local.noted).key}/>)
    if (quick) rows.push(<QuickQuestion key={quick.key} client={client} session={session} quick={quick}/>)
    for (const receipt of client.receiptsFor(session)) rows.push(<Receipt key={receipt} id={receipt} client={client}/>)
  }
  if (queue.length) rows.push(<Queue key="queue" entries={queue} online={client.online}/>)
  if (!rows.length) return running ?? null
  return <><Glass style={{zIndex:1,flexShrink:1,maxHeight:height/2,marginBottom:standalone?0:10}}>
    <ScrollView style={{flexGrow:0,flexShrink:1,borderRadius:sizes.status}} contentContainerStyle={s.statusBar} keyboardShouldPersistTaps="handled"
    keyboardDismissMode="interactive" nestedScrollEnabled>
    {rows.map((row,i)=><View key={row.key ?? i}>{row}{i<rows.length-1 && <View style={s.line}/>}</View>)}
  </ScrollView></Glass>{running}</>
}
