import { useState, useSyncExternalStore, type ReactElement } from 'react'
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native'
import { reminderId, type Decision } from '@clef/contracts'
import { Acknowledgement } from './Acknowledgement'
import { decisionKey, type Client } from './client'
import { liveQuestionBody, questionText, type Question } from './conversation'
import { Decide } from './Decide'
import { Questions } from './Questions'
import { Queue, queueEntries } from './Queue'
import { Receipt } from './Outgoing'
import { Sheet } from './Sheet'
import type { Session } from './tasks'
import { colors, sizes } from './theme'
import { Icon, s } from './ui'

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

export function ComposerStatus({client,session,id,quick,external,connection}:{
  client:Client,session?:Session,id:string,quick?:Quick,external?:ReactElement,connection():void
}) {
  const {height} = useWindowDimensions()
  const readOnly = client.device?.access==='readOnly'
  const requests = client.summary.decisions.filter(r=>session && !readOnly && !session.closed && !session.external && session.state!=='archived' && r.sessionId===session.session && r.decision.state.status==='pending' &&
    (client.showQuestions(session) || !['form','question'].includes(r.decision.prompt.kind)))
  const queue = external ? [] : queueEntries(client,id,session)
  const rows:ReactElement[]=[]
  if (!client.online && !external) rows.push(<Pressable key="offline" style={[s.row,{gap:8,minHeight:44}]}
    accessibilityRole="button" accessibilityHint="查看连接状态或重试" onPress={connection}>
    <Icon name={client.reconnecting || client.connecting ? 'clock' : 'wifi.slash'} size={16} color={colors.muted}/>
    <Text style={[s.caption,{flex:1}]}>{client.reconnecting && !client.recovering ? '正在重新连接…' : client.connectionInfo[0]}{!readOnly && !client.reconnecting && !client.connecting ? '，连上后发送' : ''}</Text><Icon name="chevron.right" size={12} color={colors.muted}/>
  </Pressable>)
  if (external) rows.push(external)
  else if (readOnly) rows.push(<Text key="access" style={[s.caption,{padding:12}]}>这台手机仅可查看</Text>)
  else if (client.online && !client.local.catalog.routes) rows.push(<Text key="legacy" style={[s.caption,{padding:8}]}>连接新版电脑端可查看完整模型、执行过程和附件。</Text>)
  if (session) {
    for (const {decision} of requests) rows.push(<Request key={JSON.stringify(decisionKey(decision))} client={client} request={decision} session={session}/>)
    if (quick) rows.push(<QuickQuestion key={quick.key} client={client} session={session} quick={quick}/>)
    for (const receipt of client.receiptsFor(session)) rows.push(<Receipt key={receipt} id={receipt} client={client}/>)
  }
  if (queue.length) rows.push(<Queue key="queue" entries={queue} online={client.online}/>)
  if (!rows.length) return null
  return <View style={{marginHorizontal:10,marginVertical:8,backgroundColor:colors.statusCard,borderRadius:sizes.status,
    borderWidth:.5,borderColor:colors.line,zIndex:1,flexShrink:1,maxHeight:height/2}}>
    <ScrollView style={{flexGrow:0,flexShrink:1,borderRadius:sizes.status}} contentContainerStyle={s.statusBar} keyboardShouldPersistTaps="handled"
    keyboardDismissMode="interactive" nestedScrollEnabled>
    {rows.map((row,i)=><View key={row.key ?? i}>{row}{i<rows.length-1 && <View style={s.line}/>}</View>)}
  </ScrollView></View>
}
