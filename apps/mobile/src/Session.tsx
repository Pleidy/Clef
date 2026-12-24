import { TurnTasks, useAgents } from './TurnTasks'
import { turnChildren, type Dispatch } from './dispatch'
import { Process } from './Process'
import { attentionFor, reminderId, failureId } from '@clef/contracts'
import { Outgoing } from './Outgoing'
import { Acknowledgement } from './Acknowledgement'
import { replyContext, splitTurn, timeDivider } from './conversation'
import { anchorAt } from './Sheet'
import type { ToolsPage } from './ChatTools'
import { Response } from './Markdown'
import { messageActions, Prompt, ReplyFooter, type MessageMenu } from './MessageTools'
import { groupFiles, stopReceipt } from './reading'
import { Reader, useDisclosure } from './Reader'
import { Attachments } from './Activity'
import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Decision, MessageBlock } from '@clef/contracts'
import { choice, decisionKey, reviewState, type Client } from './client'
import { Decide } from './Decide'
import { approval } from './approval'
import type { Timeline } from './timeline'
import { active, type Session } from './tasks'
import { colors } from './theme'
import { Button, Icon, s, Status, type SymbolName } from './ui'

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

function Entry({ name, label, text }: { name: SymbolName, label: string, text?: string }) {
  return <View style={[s.row, { gap: 8 }]}>
    <Icon name={name} size={14} color={name === 'exclamationmark.circle' ? colors.red : colors.muted}/>
    <Text selectable style={[s.caption, { flex: 1 }, name === 'exclamationmark.circle' && { color: colors.red }]}>
      {label}{text ? ' · ' + text : ''}
    </Text>
  </View>
}

function Failure({ text,onMenu }: { text?: string,onMenu:MessageMenu }) {
  const [open, toggle] = useDisclosure()
  const long = text && (text.length > 75 || text.includes('\n'))
  return <View style={{ gap: 8 }}>
    {!!text && <Text {...messageActions(e=>onMenu(text,e))} style={s.text} numberOfLines={open || !long ? undefined : 2}>{text}</Text>}
    {!!long && <Pressable onPress={toggle} accessibilityRole="button" hitSlop={8} style={s.activityRow}><Text style={s.caption}>{open ? '收起' : '查看失败详情'}</Text></Pressable>}
  </View>
}

function LiveAnswer({history,turn,render}:{history:Timeline,turn:string,render(blocks:MessageBlock[]):ReactNode}) {
  useSyncExternalStore(history.subscribe,history.streamVersion)
  return <View style={{gap:12}}>{render([...history.blocks.values()].filter(b=>b.turnId===turn))}</View>
}

function Answer({client,turn,body,menu,onLink,bubbles,headings}:{
  client:Client,turn:string,body?:string,menu:MessageMenu,onLink(id:string,turn?:string):void,
  bubbles:Map<string,string>,headings:Map<string,string>
}) {
  const history=client.timeline!
  const activity=history.activity.get(turn)
  const steers=history.steers.get(turn) ?? []
  const messages=new Map(steers.map(({messageId,prompt})=>{
    const text=prompt.replace(/^(?:照片附件|附件) · .*$/gm,'').trim()
    return [messageId,<View key={messageId} style={{gap:8}}>
      {headings.has(messageId) && <Text style={s.text}>{headings.get(messageId)}</Text>}
      {!!text && <Prompt text={bubbles.get(messageId) ?? text} onMenu={menu}/>}
      <Attachments client={client} activity={client.inputs(messageId)} onMenu={menu} input/>
      <Text style={[s.caption,{alignSelf:'flex-end'}]}>插话</Text>
    </View>]
  }))
  const render=(live?:MessageBlock[])=>splitTurn(body ?? '',steers,live,activity?.messageBreaks).map((part,i)=>
    part.kind==='answer' ? <Response key={i} onLink={onLink} text={part.text} onMenu={menu} activity={activity}/> :
      messages.get(part.message.messageId))
  return body===undefined ? <LiveAnswer history={history} turn={turn} render={render}/> : <>{render()}</>
}

export function Task({ client, session, tools, onLink, tasks }: { tasks:Dispatch[], client: Client, session: Session, tools(page:ToolsPage):void, onLink(id:string,turn?:string):void }) {
  const history = client.timeline!
  const {rows,files,passed,latest,completed,status,lastReply}=useMemo(()=>{
    const rows=[...history.rows.values()]
    const completed=new Set<string>()
    const status=new Map<string,'失败'|'已停止'>()
    const passed=new Set<string>()
    let latest='',lastReply=''
    for(const row of rows){
      if(row.kind==='state')latest=row.id
      else if(row.kind==='error')status.set(latest,stopReceipt(row)?'已停止':'失败')
      else if(row.kind==='check'){
        if(row.state==='passed')passed.add(row.id.slice(6))
        if(row.state==='failed')status.set(row.id.slice(6),'失败')
      }else if(row.state==='completion'){
        completed.add(latest)
        if(row.text?.trim())lastReply=row.id
      }
    }
    return {rows,files:groupFiles(rows),passed,latest,completed,status,lastReply}
  },[history,history.revision])
  const currentTurn = active(session) ? session.currentTurn ?? latest : undefined
  const streaming = currentTurn && !completed.has(currentTurn) ? currentTurn : undefined
  const tree=useAgents(client,session.session,active(session),tasks.length)
  const { bubbles, headings } = useMemo(()=>replyContext(history),[history,history.revision,history.activityVersion])
  const menuFor=useMemo(()=>(turn:string):MessageMenu=>(text,e)=>tools({kind:'turn',session,turn,text,
    hasFiles:!!(files.get(turn)?.size || history.activity.get(turn)?.files?.length),anchor:e ? anchorAt(e) : {x:280,y:180}}),
    [tools,session,files,history])
  const answer=useMemo(()=>(turn:string,body?:string)=><Answer key={turn} client={client} turn={turn} body={body}
    menu={menuFor(turn)} onLink={onLink} bubbles={bubbles} headings={headings}/>,[client,onLink,bubbles,headings,menuFor])
  const cells=useMemo(()=>{
    const children=turnChildren(tasks,tree,rows.filter(r=>r.kind==='state').map(r=>({id:r.id,startedAt:history.activity.get(r.id)?.startedAt})))
    let previous: number | undefined
    let turnId=''
    return rows.map((row, index) => {
        if (row.kind === 'state') {
          turnId = row.id
          if (history.queue.some(m=>m.messageId===row.id)) return null
          const activity = history.activity.get(row.id)
          const at = activity?.startedAt ?? activity?.endedAt
          const divider = at != null && timeDivider(at,previous)
          previous = activity?.endedAt ?? at ?? previous
          const changes = files.get(row.id)
          const prompt = (client.local.prompts[row.id] ?? row.text ?? '').replace(/^(?:照片附件|附件) · .*$/gm, '').trim()
          const menu=menuFor(row.id)
          const phase=status.get(row.id) ?? (latest===row.id ?
            session.state==='failed'?'失败':session.state==='stopped'?'已停止':undefined : undefined)
          return <View key={row.id} style={{gap:8,marginTop:index ? 12 : 0}}>
            {divider && <Text style={[s.caption,{alignSelf:'center'}]}>{divider}</Text>}
            {client.jump===row.id&&<Text style={[s.caption,{alignSelf:'flex-end'}]}>已定位</Text>}
            {session.parentSessionId && !client.local.prompts[row.id] && <Text style={[s.caption, { alignSelf: 'flex-end' }]}>主会话派发</Text>}
            {!prompt && row.text === undefined && <MissingBody client={client} id={row.id}/>}
            {headings.has(row.id) && <Text style={s.text}>{headings.get(row.id)}</Text>}
            {!!prompt && <Prompt text={bubbles.get(row.id) ?? prompt} onMenu={menu}/>}
            <Attachments client={client} activity={client.inputs(row.id)} onMenu={menu} input/>
            {row.id!==streaming && <Process client={client} session={session.session} turn={row.id}
              activity={activity} paths={changes} status={phase} passed={passed.has(row.id)}/>}
            {row.id!==streaming && !completed.has(row.id) && answer(row.id,'')}
            {children.has(row.id) && <TurnTasks client={client} session={session.session} items={children.get(row.id)!}/>}
          </View>
        }
        const menu=menuFor(turnId)
        if (row.kind==='check') return row.state==='failed' ?
          <View key={row.id}><Entry label="检查失败" name="exclamationmark.circle"/>
            <Acknowledgement client={client} id={failureId(row.id.slice(6))}/></View> : null
        if (stopReceipt(row)) return history.activity.get(turnId)?.assets.some(a=>!a.input && a.purpose!=='process') ?
          <Attachments key={row.id} client={client} activity={history.activity.get(turnId)}/> : null
        if (row.ref && row.text === undefined) return <View key={row.id} style={{ gap: 12 }}>
          <MissingBody client={client} id={row.ref}/>
        </View>
        if (row.state === 'question') {
          let question: Decision
          try { question = JSON.parse(row.text!) } catch { return <Entry key={row.id} label="请求内容不完整" name="exclamationmark.circle"/> }
          if(!question?.prompt || !question.state)return null
          const { state, prompt } = question
          if (state.status === 'pending') return null
          if (state.status === 'void') return prompt.kind === 'worktree' || state.reason === 'stopped' ? null :
            <Entry key={row.id} name="info.circle" label="请求已失效"/>
          if (prompt.kind === 'worktree' && history.reviews.get(question.turnId) === 'rejected') return null
          const label = prompt.kind === 'worktree' ? reviewState(history.reviews.get(question.turnId) ?? 'pending')
            : prompt.kind === 'approval' ? approval(prompt.text).title : '回答问题'
          return <Entry key={row.id} name="checkmark.shield" label={label} text={choice(state.result, client.current?.deviceId)}/>
        }
        if (row.kind === 'file') return null
        return <View key={row.id} style={{ gap: 12 }}>
          {row.kind === 'error' ? <><Failure text={row.text} onMenu={menu}/><Acknowledgement client={client} id={failureId(turnId)}/></> : row.state === 'completion' ? answer(turnId,row.text ?? '') : <Response onMenu={menu} onLink={onLink} text={row.text ?? ''}/>}
          {(row.state === 'completion' || row.kind === 'error') && <Attachments client={client} body={row.text} activity={history.activity.get(turnId)}/>}
          {row.id===lastReply && row.text && <ReplyFooter text={row.text} onMenu={menu}/>}
        </View>
    })
  },[rows,completed,answer,headings,bubbles,tasks,tree,streaming,history.queue,client.listRevision,history.activityVersion,session,client.jump,client.online,client.enhanced,lastReply,status,menuFor,client,history,latest,files,passed,onLink])
  return <Reader key={client.jump} jump={client.jump} position={history.position} stream={streaming?history:undefined} latest={[rows.at(-1)?.id, rows.at(-1)?.text?.length, latest && history.steers.get(latest)?.at(-1)?.messageId, client.local.messages.findLast(m=>m.key===session.session)?.id].join('/')}>
      {files.has('') && <Process client={client} paths={files.get('')}/>}
      {cells}
      {history.more && <Text style={s.caption}>{client.online ? '正在加载记录…' : '等待重新连接…'}</Text>}
      {streaming && <View key={'stream/'+streaming}>{answer(streaming)}</View>}
    {!active(session) && !['succeeded', 'ended', 'stopped', 'archived'].includes(session.state) &&
      !(session.state === 'failed' && rows.at(-1)?.kind === 'error') && <View style={{ alignSelf: 'flex-start' }}>{session.state!=='failed' && <Status value={session.state}/>}{session.state === 'failed' && <Acknowledgement client={client} id={attentionFor(session, client.local.noted).key}/>}</View>}
    <Outgoing key="outgoing" client={client} session={session} id={session.session}/>
  </Reader>
}
