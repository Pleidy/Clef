import { useTurnTasks } from './TurnTasks'
import { type Dispatch } from './dispatch'
import { Process } from './Process'
import { attentionFor, reminderId, failureId } from '@clef/contracts'
import { Outgoing } from './Outgoing'
import { Acknowledgement } from './Acknowledgement'
import { replyContext, sessionTurns, streamingTurn, timeDivider, type ConversationTurn } from './conversation'
import { anchorAt } from './Sheet'
import type { ToolsPage } from './ChatTools'
import { Response } from './Markdown'
import { Entry, Turn, Prompt, type MessageMenu } from './MessageTools'
import { Reader, type Bars } from './Reader'
import { Attachments } from './Activity'
import { Fragment, memo, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Decision } from '@clef/contracts'
import { choice, decisionKey, reviewState, type Client } from './client'
import { Decide } from './Decide'
import { approval } from './approval'
import type { Timeline } from './timeline'
import { active, type Session } from './tasks'
import { colors } from './theme'
import { Button, Icon, s, Status } from './ui'

export function Decisions({ client }: { client: Client }) {
  const requests = client.summary.decisions.filter(row => !client.local.noted?.includes(reminderId(row.decision)))
  const extra = client.summary.sessions.filter(r => attentionFor(r, client.local.noted).phase === 'waiting' &&
    !requests.some(d => d.sessionId === r.session))
  if (!requests.length && !extra.length) return <View style={s.panel}><Text style={s.text}>暂时没有待处理的请求</Text></View>
  return <>{extra.map(r=><View key={r.session}><Pressable style={s.option} onPress={()=>client.view(r.session)}>
    <Text style={[s.text,{flex:1}]} numberOfLines={2}>{client.local.chats?.[r.session]?.name||r.title}</Text>
    <Text style={s.caption}>待处理</Text><Icon name="chevron.right" size={13}/>
  </Pressable><Acknowledgement client={client} id={attentionFor(r, client.local.noted).key}/></View>)}{requests.map(({ decision, sessionId: id }) =>
    <View key={JSON.stringify(decisionKey(decision))} style={{ gap: 8 }}>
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
function notice(row:Row,client:Client,menu:MessageMenu,onLink:TaskProps['onLink'],decisions:ReactNode[]){
  if(row.kind==='check')return row.state==='failed' ?
    <View><Entry label="检查失败" name="exclamationmark.circle"/>
      <Acknowledgement client={client} id={failureId(row.id.slice(6))}/></View>:null
  if(row.ref && row.text===undefined)return <MissingBody client={client} id={row.ref}/>
  if(row.state==='question'){
    let question:Decision
    try {question=JSON.parse(row.text!)} catch {return <Entry label="请求内容不完整" name="exclamationmark.circle"/>}
    if(!question?.prompt || !question.state)return null
    const {state,prompt}=question
    if(state.status==='pending')return null
    if(state.status==='void')return prompt.kind==='worktree' || state.reason==='stopped'?null:<Entry name="info.circle" label="请求已失效"/>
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
  turn:ConversationTurn; divider?:string|false; spaced:boolean; reply:boolean; current:boolean; located:boolean;
  messages:ReturnType<typeof replyContext>; notices?:Row[]; agent(id:string):void; indicator?:ReactNode; online:boolean
}
const idle=()=>()=>{}
const Cell=memo(function Cell({client,session,turn,divider,spaced,reply,current,located,messages,notices,tools,onLink,agent,indicator}:CellProps) {
  const {id,user}=turn
  const history=client.timeline!
  const live=current && (turn.status==='running' || turn.status==='waiting')
  useSyncExternalStore(live ? history.subscribe : idle,history.streamVersion)
  if(live && history.blocks.size)turn=streamingTurn(history,turn)
  const menu:MessageMenu=(text,e)=>tools({kind:'turn',session,turn:id,text,hasFiles:turn.fileCount>0,anchor:e?anchorAt(e):{x:280,y:180}})
  const decisions:ReactNode[]=[]
  const tail=notices?.map(row=><Fragment key={row.id}>{notice(row,client,menu,onLink,decisions)}</Fragment>)
  const stopped=current && session.canContinue && client.canDecide && !client.stopping(session)
  return <Turn divider={divider} spaced={spaced}>
    {located && <Text style={[s.caption,{alignSelf:'flex-end'}]}>已定位</Text>}
    {session.parentSessionId && !client.local.prompts[id] && <Text style={[s.caption,{alignSelf:'flex-end'}]}>主会话派发</Text>}
    {user==null && <MissingBody client={client} id={id}/>}
    {messages.headings.has(id) && <Text style={s.text}>{messages.headings.get(id)}</Text>}
    <Attachments client={client} activity={client.inputs(id)} onMenu={menu} input/>
    {!!user && <Prompt text={messages.bubbles.get(id) ?? user} onMenu={menu}/>}
    <Process client={client} session={session.session} turn={turn} agent={agent} reply={reply} tasks={indicator} decisions={decisions}
      menu={menu} onLink={onLink} activity={client.timeline!.activity.get(id)} bubbles={messages.bubbles} headings={messages.headings}
      tail={turn.status==='failed' ? <Acknowledgement client={client} id={failureId(id)}/> : stopped ?
        <Pressable style={s.tap} accessibilityRole="button" onPress={()=>client.continueSession(session)}><Text style={[s.text,{color:colors.blue}]}>继续</Text></Pressable>:null}/>
    {tail}
  </Turn>
},(a,b)=>a.turn===b.turn && a.reply===b.reply && a.current===b.current && a.located===b.located &&
  a.divider===b.divider && a.spaced===b.spaced && a.notices===b.notices && a.indicator===b.indicator &&
  a.online===b.online && a.messages.bubbles.get(a.turn.id)===b.messages.bubbles.get(b.turn.id) &&
  a.messages.headings.get(a.turn.id)===b.messages.headings.get(b.turn.id) && (!a.current || a.session===b.session))

export function Task({ client, session, tools, onLink, tasks, bars }:TaskProps) {
  const history=client.timeline!
  const messages=useMemo(()=>replyContext(history),[history,history.revision,history.activityVersion])
  const pending=messages.pending
  const waiting=pending && client.showQuestions(session) && !client.replyState(JSON.stringify([session.session,pending.turnId,pending.group.id])).sent
    ? pending.turnId : undefined
  const turns=sessionTurns(history,session,client.local.prompts).filter(t=>t.status!=='queued')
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
  const children=useTurnTasks(client,session.session,running,tasks)
  let previous:number|undefined
  const cells=turns.map((turn,i)=>{
    const at=turn.startedAt ?? turn.endedAt
    const divider=at!=null && timeDivider(at,previous)
    previous=turn.endedAt ?? at ?? previous
    const held=turn.collapsible && (turn.id===waiting || client.summary.decisions.some(d=>d.decision.turnId===turn.id))
    return <Cell key={turn.id} turn={held ? {...turn,collapsible:false} : turn} client={client} session={session} tools={tools} onLink={onLink}
      located={client.jump===turn.id} current={turn.id===latest} spaced={!!i} divider={divider} online={client.online}
      notices={notes.get(turn.id)} messages={messages} reply={turn===last}
      agent={children.agent} indicator={turn===last?children.indicator:undefined}/>
  })
  return <><Reader activeId={running ? latest : undefined} bars={bars} key={client.jump} jump={client.jump} position={history.position} stream={running?history:undefined}
    latest={[rows.at(-1)?.id,rows.at(-1)?.text?.length,latest && history.steers.get(latest)?.at(-1)?.messageId,client.local.messages.findLast(m=>m.key===session.session)?.id].join('/')}>
    {cells}
    {history.more && <Text style={s.caption}>{client.online?'正在加载记录…':'等待重新连接…'}</Text>}
    {session.state && !running && !['succeeded','ended','stopped','archived','failed'].includes(session.state) && <View style={{alignSelf:'flex-start'}}><Status value={session.state}/></View>}
    <Outgoing key="outgoing" client={client} session={session} id={session.session}/>
  </Reader>{children.panel}</>
}
