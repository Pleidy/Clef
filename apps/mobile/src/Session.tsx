import { useTurnTasks } from './TurnTasks'
import { type Dispatch } from './dispatch'
import { ThinkingBubble } from './Running'
import { Process } from './Process'
import { reminderId } from '@clef/contracts'
import { Outgoing } from './Outgoing'
import { Acknowledgement } from './Acknowledgement'
import { turnOptions, type TurnInfo, replyContext, bodyTurns, streamingTurn, timeDivider, type ConversationTurn } from './conversation'
import { anchorAt } from './Sheet'
import type { ToolsPage } from './ChatTools'
import { Response } from './Markdown'
import { Entry, Turn, Prompt, type MessageMenu, type ReplyActions } from './MessageTools'
import { ChatPreview } from './ChatPreview'
import { Reader, type Bars } from './Reader'
import { Attachments } from './Activity'
import { Fragment, memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Alert, Pressable, Text, View } from 'react-native'
import type { Decision } from '@clef/contracts'
import { choice, decisionKey, reviewState, type Client } from './client'
import { Decide } from './Decide'
import { approval } from './approval'
import type { Timeline } from './timeline'
import { active, routeName, type Session } from './tasks'
import { colors } from './theme'
import { Button, EmptyState, Icon, s, Status } from './ui'

export function Decisions({ client }: { client: Client }) {
  const {requests,blocked}=client.needs
  if (!requests.length && !blocked.length) return <EmptyState icon="checkmark.circle" title="暂时没有待处理的请求"/>
  return <>{blocked.map(({row:r,text})=><View style={s.card} key={r.session}><Pressable style={s.option}
    onPress={()=>client.view(r.continuation ? r.parentSessionId ?? r.session : r.session)}>
    <Text style={[s.text,{flex:1}]} numberOfLines={2}>{client.local.chats?.[r.session]?.name||r.title}</Text>
    <Text style={s.caption}>{text}</Text><Icon name="chevron.right" size={13}/>
  </Pressable></View>)}{requests.map(({ decision, sessionId: id }) =>
    <View key={JSON.stringify(decisionKey(decision))} style={[s.card,{gap:8}]}>
      <Pressable onPress={() => client.view(id)} style={s.row}>
        <Text style={s.kicker}>{client.local.chats?.[id]?.name||client.summary.sessions.find(row => row.session === id)?.title}</Text><Icon name="chevron.right" size={13}/>
      </Pressable>
      <Decide client={client} request={decision}/>
      <Acknowledgement client={client} id={reminderId(decision)}/>
    </View>)}</>
}

function MissingBody({ client, id }: { client: Client, id: string }) {
  if (!client.online) return <Text style={s.caption}>等待重新连接…</Text>
  return client.timeline?.failedItems.has(id)
    ? <Button quiet title="加载失败，重试" onPress={() => client.read(id)}/>
    : <Text style={s.caption}>正在加载消息…</Text>
}

type Row=ReturnType<Timeline['rows']['get']> & {}
function notice(row:Row,client:Client,menu:MessageMenu,onLink:TaskProps['onLink'],decisions:ReactNode[],history:string[]){
  if(row.kind==='check'){
    if(row.state==='failed')history.push('检查记录 · '+(row.text || '有检查未通过，详情见本轮执行步骤'))
    return null
  }
  if(row.ref && row.text===undefined)return <MissingBody client={client} id={row.ref}/>
  if(row.state==='question'){
    let question:Decision
    try {question=JSON.parse(row.text!)} catch {return <Entry label="请求内容不完整" name="exclamationmark.circle"/>}
    if(!question?.prompt || !question.state)return null
    const {state,prompt}=question
    if(state.status==='pending')return null
    if(state.status==='void'){
      if(state.reason==='merged-externally')history.push('已通过其他方式合入')
      else if(prompt.kind!=='worktree' && state.reason!=='stopped')history.push('请求已失效')
      return null
    }
    const review=client.timeline!.reviews.get(question.turnId)
    if(prompt.kind==='worktree' && review==='rejected')return null
    const label=prompt.kind==='worktree'?reviewState(review ?? 'pending'):prompt.kind==='approval'?approval(prompt.text).title:'回答问题'
    decisions.push(<Entry key={row.id} name="checkmark.shield" label={label} text={choice(state.result,client.current?.deviceId)}/>)
    return null
  }
  return row.state!=='completion' && row.kind!=='error' && row.text ? <Response text={row.text} onMenu={menu} onLink={onLink}/> : null
}

type TaskProps={bars:Bars,tasks:Dispatch[],client:Client,session:Session,tools(page:ToolsPage):void,onLink(id:string,turn?:string):void}
type CellProps=Pick<TaskProps,'client'|'session'|'tools'|'onLink'> & {
  actions?:ReplyActions; running:boolean; turn:ConversationTurn; divider?:string|false; spaced:boolean; current:boolean; located:boolean;
  messages:ReturnType<typeof replyContext>; notices?:Row[]; agent(id:string):void; indicator?:ReactNode; online:boolean
}
const idle=()=>()=>{}
function RetryTask({client,session}:{client:Client,session:Session}){
  const [busy,setBusy]=useState(false)
  async function retry(){
    const row=client.summary.sessions.find(r=>r.session===session.session)
    if(!client.canDecide || row?.state!=='failed' || row.closed || row.attempt!==session.attempt || row.currentTurn!==session.currentTurn)return
    setBusy(true)
    try {
      const result=await client.tool({kind:'retry',session:row.session,attempt:row.attempt})
      if(result.sessionId)client.openWhenReady(result.sessionId)
    }catch(e){client.issue(e instanceof Error?e.message:'重试未送达，请核对任务状态。')}
    finally{setBusy(false)}
  }
  return <Button quiet title={busy?'正在重试…':'重试任务'} disabled={busy} onPress={()=>Alert.alert('重试失败任务？','将重新执行上次失败的任务。',[
    {text:'取消',style:'cancel'},{text:'确认',onPress:retry}])}/>
}

const Cell=memo(function Cell({client,session,running,turn,divider,spaced,current,located,messages,notices,tools,onLink,agent,indicator,actions}:CellProps) {
  const {id,user}=turn
  const history=client.timeline!
  const live=current && (turn.status==='running' || turn.status==='waiting')
  useSyncExternalStore(live ? history.subscribe : idle,history.streamVersion)
  if(live && history.blocks.size)turn=streamingTurn(history,turn)
  const menu:MessageMenu=(text,e,bubble)=>tools({kind:'turn',session,turn:id,text,hasFiles:turn.fileCount>0,
    anchor:{message:e?anchorAt(e):{x:280,y:180},bubble}})
  const decisions:ReactNode[]=[]
  const historyNotes:string[]=[]
  const tail=notices?.map(row=><Fragment key={row.id}>{notice(row,client,menu,onLink,decisions,historyNotes)}</Fragment>)
  const stopped=current && session.canContinue && client.canDecide && !client.stopping(session)
  return <Turn divider={divider} spaced={spaced}>
    {located && <Text style={[s.caption,{alignSelf:'flex-end'}]}>已定位</Text>}
    {session.parentSessionId && !client.local.prompts[id] && <Text style={[s.caption,{alignSelf:'flex-end'}]}>主会话派发</Text>}
    {user==null && <MissingBody client={client} id={id}/>}
    {messages.headings.has(id) && <Text style={s.text}>{messages.headings.get(id)}</Text>}
    <Attachments client={client} activity={client.inputs(id)} onMenu={menu} input/>
    {!!user && <Prompt id={id} text={messages.bubbles.get(id) ?? user} onMenu={menu}/>}
    <Process client={client} session={session.session} turn={turn} running={running} startedAt={session.startedAt} agent={agent} actions={actions} tasks={indicator} decisions={decisions}
      menu={menu} onLink={onLink} activity={client.timeline!.activity.get(id)} bubbles={messages.bubbles} headings={messages.headings}
      historyNotes={historyNotes} historical={!current}
      tail={turn.status==='failed' && current && session.state==='failed' && !session.closed && !session.continuation && client.enhanced && client.canDecide ?
        <RetryTask client={client} session={session}/> : stopped ?
        <Pressable style={s.tap} accessibilityRole="button" onPress={()=>client.continueSession(session)}><Text style={[s.text,{color:colors.blue}]}>继续</Text></Pressable>:null}/>
    {tail}
  </Turn>
},(a,b)=>a.turn===b.turn && a.running===b.running && a.actions===b.actions && a.current===b.current && a.located===b.located &&
  a.divider===b.divider && a.spaced===b.spaced && a.notices===b.notices && a.indicator===b.indicator &&
  a.online===b.online && a.messages.bubbles.get(a.turn.id)===b.messages.bubbles.get(b.turn.id) &&
  a.messages.headings.get(a.turn.id)===b.messages.headings.get(b.turn.id) && (!a.current || a.session===b.session))

export function Task({ client, session, tools, onLink, tasks, bars }:TaskProps) {
  const history=client.timeline!
  const messages=useMemo(()=>replyContext(history),[history,history.revision,history.activityVersion])
  const pending=messages.pending
  const waiting=pending && client.showQuestions(session) && !client.replyState(JSON.stringify([session.session,pending.turnId,pending.group.id])).sent
    ? pending.turnId : undefined
  const turns=bodyTurns(history,session,client.local.prompts)
  const {rows,notes}=useMemo(()=>{
    const rows=[...history.rows.values()]
    const notes=new Map<string,Row[]>()
    let id=''
    for(const row of rows){
      if(row.kind==='state'){id=row.id;continue}
      if(row.kind==='file' || ((row.state==='completion'||row.kind==='error') && row.text!=null))continue
      const list=notes.get(id) ?? []
      list.push(row)
      notes.set(id,list)
    }
    return {rows,notes}
  },[history,history.revision])
  const latest=turns.at(-1)?.id
  const running=active(session)
  const last=turns.findLast(t=>t.result.length>0 && t.status!=='running') ?? turns.at(-1)
  const [info,setInfo]=useState<TurnInfo[]>()
  const connected=client.online && client.enhanced
  useEffect(()=>{
    setInfo(undefined)
    if(!connected || running || !last)return
    let live=true
    client.sessionInfo(session).then(value=>{if(live)setInfo(value.turns)},()=>{})
    return ()=>{live=false}
  },[connected,running,session.attempt,session.currentTurn,last?.id,history.revision])
  const actionsFor=useMemo(()=>{
    const cache=new WeakMap<ConversationTurn,ReplyActions>()
    return (turn:ConversationTurn)=>{
      if(turn.status!=='completed')return
      const cached=cache.get(turn)
      if(cached)return cached
      const options=turnOptions(client,session,turn.id,turn.fileCount>0,info)
      const open=(quick:ToolsPage['quick'])=>()=>tools({kind:'turn',session,turn:turn.id,
        text:turn.result.join('\n\n'),hasFiles:options.availableDiff,quick})
      const actions={
        diff:options.availableDiff?open('差异'):undefined,fork:options.fork?open('分支'):undefined,
        rollback:options.undo||options.rewind?open('撤销与回退'):undefined,
      }
      cache.set(turn,actions)
      return actions
    }
  },[client,tools,info,connected,client.canDecide,client.local.catalog,session.session,session.attempt,
    session.state,session.closed,session.continuation,session.external,session.provider,session.execution?.routeId])
  const progress=client.online && running && !waiting && session.state!=='waiting' &&
    !client.summary.decisions.some(d=>d.sessionId===session.session && d.decision.state.status==='pending')
  const provider=session.execution?.routeId ?? session.provider
  const driver=provider && (client.local.catalog.routes?.find(r=>r.id===provider)?.driver ?? provider)
  const nickname=[provider && routeName(client.local.catalog,provider),session.execution?.model].filter(Boolean).join(' · ')
  const current=session.currentTurn ?? latest
  const children=useTurnTasks(client,session.session,running,tasks)
  let previous:number|undefined
  const cells=turns.map((turn,i)=>{
    const at=turn.startedAt ?? turn.endedAt
    const divider=at!=null && timeDivider(at,previous)
    previous=turn.endedAt ?? at ?? previous
    const held=turn.collapsible && (turn.id===waiting || client.summary.decisions.some(d=>d.decision.turnId===turn.id))
    return <Cell key={turn.id} turn={held ? {...turn,collapsible:false} : turn} client={client} session={session} tools={tools} onLink={onLink}
      located={client.jump===turn.id} current={turn.id===current} running={progress && session.state!=='queued' && turn.id===current} spaced={!!i} divider={divider} online={client.online}
      notices={notes.get(turn.id)} messages={messages} actions={actionsFor(turn)}
      agent={children.agent} indicator={turn.id===latest?children.indicator:undefined}/>
  })
  const preview=!turns.length && !history.revision && client.savedChat(session.session)
  return <><Reader loading={history.more || !!preview} activeId={running ? latest : undefined} bars={bars} key={client.jump} jump={client.jump} position={history.position} stream={running?history:undefined}
    latest={[rows.at(-1)?.id,rows.at(-1)?.text?.length,latest && history.steers.get(latest)?.at(-1)?.messageId,client.local.messages.findLast(m=>m.key===session.session)?.id].join('/')}>
    {!!preview && <ChatPreview key="saved" chat={preview}/>}
    {cells}
    {history.more && <Text style={s.caption}>{client.online?'正在加载记录…':'等待重新连接…'}</Text>}
    {session.state && !running && !['succeeded','ended','stopped','archived','failed'].includes(session.state) && <View style={{alignSelf:'flex-start'}}><Status value={session.state}/></View>}
    <Outgoing key="outgoing" client={client} session={session} id={session.session}/>
    {progress && (session.state==='queued' || !turns.some(t=>t.id===current)) &&
      <ThinkingBubble key="running" route={driver} title={nickname} label={session.state==='queued'?'排队中':'正在处理'} startedAt={session.startedAt}/>}
  </Reader>
    {turns.length>=4 && <Pressable accessibilityRole="button" accessibilityLabel={'会话汇总，共'+turns.length+'轮'}
      onPress={()=>tools({kind:'summary',session})}
      style={[s.row,{position:'absolute',right:8,top:'36%',gap:5,backgroundColor:colors.surface,paddingHorizontal:10,
        paddingVertical:5,borderRadius:16,borderWidth:.5,borderColor:colors.line}]}>
      <Text style={s.caption}>{turns.length} 轮</Text><Icon name="line.3.horizontal" size={12} color={colors.muted}/>
    </Pressable>}
    {children.panel}</>
}
