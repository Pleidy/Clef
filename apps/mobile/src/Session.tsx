import { attentionFor, reminderId, failureId } from '@clef/contracts'
import { Acknowledgement } from './Acknowledgement'
import { anchorAt } from './Sheet'
import type { GestureResponderEvent } from 'react-native'
import type { ToolsPage } from './ChatTools'
import { Response } from './Markdown'
import { Changes, Copy, Prompt } from './MessageTools'
import { groupFiles, stopReceipt } from './reading'
import { Reader, useDisclosure } from './Reader'
import { Activity, Attachments, ReplyFooter } from './Activity'
import { useMemo, useState, useSyncExternalStore, useDeferredValue } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import type { Decision } from '@clef/contracts'
import { choice, decisionKey, reviewState, type Client } from './client'
import { Decide } from './Decide'
import { approval } from './approval'
import { checkLabel } from './timeline'
import { active, type Session } from './tasks'
import { colors } from './theme'
import { Button, Icon, s, Status, type SymbolName } from './ui'

export function Decisions({ client, sessionId }: { client: Client, sessionId?: string }) {
  const requests = client.summary.decisions.filter(row => sessionId ? row.sessionId === sessionId :
    !client.local.noted?.includes(reminderId(row.decision)))
  const extra = sessionId ? [] : client.summary.sessions.filter(r => attentionFor(r, client.local.noted).phase === 'waiting' &&
    !requests.some(d => d.sessionId === r.session))
  if (!sessionId && !requests.length && !extra.length) return <View style={s.panel}><Text style={s.text}>暂时没有待处理的请求</Text></View>
  return <>{extra.map(r=><View key={r.session}><Pressable style={s.option} onPress={()=>client.view(r.session)}>
    <Text style={[s.text,{flex:1}]} numberOfLines={2}>{client.local.chats?.[r.session]?.name||r.title}</Text>
    <Text style={s.caption}>待处理</Text><Icon name="chevron.right" size={13}/>
  </Pressable><Acknowledgement client={client} id={attentionFor(r, client.local.noted).key}/></View>)}{requests.map(({ decision, sessionId: id }) =>
    <View key={JSON.stringify(decisionKey(decision))} style={{ gap: 9 }}>
      {!sessionId && <Pressable onPress={() => client.view(id)} style={s.row}>
        <Text style={s.kicker}>{client.local.chats?.[id]?.name||client.summary.sessions.find(row => row.session === id)?.title}</Text><Icon name="chevron.right" size={13}/>
      </Pressable>}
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
  return <View style={[s.row, { gap: 6 }]}>
    <Icon name={name} size={14} color={name === 'exclamationmark.circle' ? colors.red : colors.muted}/>
    <Text selectable style={[s.caption, { flex: 1 }, name === 'exclamationmark.circle' && { color: colors.red }]}>
      {label}{text ? ' · ' + text : ''}
    </Text>
  </View>
}

function Failure({ text }: { text?: string }) {
  const [open, toggle] = useDisclosure()
  const long = text && (text.length > 75 || text.includes('\n'))
  return <View style={{ gap: 6 }}>
    <View style={s.row}>
      <Icon name="exclamationmark.circle" size={16} color={colors.red}/>
      <Text style={[s.kicker, { flex: 1, color: colors.red }]}>执行失败</Text>
      {!!text && <Copy text={text} label="复制错误信息"/>}
    </View>
    {!!text && <Text selectable style={s.muted} numberOfLines={open || !long ? undefined : 2}>{text}</Text>}
    {!!long && <Pressable onPress={toggle} style={s.activityRow}><Text style={s.caption}>{open ? '收起' : '查看失败详情'}</Text></Pressable>}
  </View>
}

export function Task({ client, session, tools }: { client: Client, session: Session, tools(page:ToolsPage):void }) {
  const [review, setReview] = useState(false)
  const history = client.timeline!
  const stream=useSyncExternalStore(history.subscribe,history.streamVersion)
  const {rows,files,passed,latest}=useMemo(()=>{
    const rows=[...history.rows.values()]
    return {rows,files:groupFiles(rows),latest:rows.findLast(r=>r.kind==='state')?.id,
      passed:new Set(rows.filter(r=>r.kind==='check' && r.state==='passed').map(r=>r.id.slice(6)))}
  },[history,history.revision])
  const blocks = useMemo(()=>[...history.blocks.values()],[history,stream,history.revision])
  const liveText = blocks.filter(b => b.kind === 'text' && b.text.trim()).map(b => b.text).join('\n\n')
  const partial = useDeferredValue(liveText)
  const publicSummary = blocks.filter(b => b.kind === 'reasoningSummary').map(b => b.text).join('\n')
  const requests = client.summary.decisions.filter(row => row.sessionId === session.session)
  const branch = requests.find(r => r.decision.prompt.kind === 'worktree')
  const cells=useMemo(()=>{
    let turnId=''
    return rows.map((row, index) => {
        if (row.kind === 'state') {
          turnId = row.id
          const activity = history.activity.get(row.id)
          const changes = files.get(row.id)
          const prompt = (client.local.prompts[row.id] ?? row.text ?? '').replace(/^(?:照片附件|附件) · .*$/gm, '').trim()
          const menu = (e?:GestureResponderEvent)=>tools({kind:'turn',session,turn:row.id,text:prompt,
            hasFiles:!!changes?.size,anchor:e ? anchorAt(e) : {x:280,y:180}})
          return <View key={row.id} style={{ gap: 9, marginTop: index ? 7 : 0 }}>
            {client.jump===row.id&&<Text style={[s.caption,{alignSelf:'flex-end'}]}>已定位</Text>}
            {session.parentSessionId && !client.local.prompts[row.id] && <Text style={[s.caption, { alignSelf: 'flex-end' }]}>主会话派发</Text>}
            {!prompt && row.text === undefined && <MissingBody client={client} id={row.id}/>}
            {!!prompt && <Prompt text={prompt} onMenu={menu}/>}
            <Attachments client={client} activity={activity} input/>
            {history.steers.get(row.id)?.map(message => <View key={message.messageId} style={{gap:4}}>
              <Text style={[s.caption,{alignSelf:'flex-end'}]}>插话</Text>
              <Prompt text={message.prompt}/>
            </View>)}
            {!prompt && !activity && <Pressable onPress={menu} accessibilityLabel="消息选项" style={[s.drawerTap,{alignSelf:'flex-end'}]}><Icon name="ellipsis" size={16}/></Pressable>}
            {(activity || changes) && <View>
              {activity && <Activity onMore={menu} key={activity.endedAt == null ? 'live' : 'done'} value={activity}
                passed={passed.has(row.id)} summary={latest === row.id ? publicSummary : undefined}/>}
              {changes && <Changes paths={changes}/>}
            </View>}
          </View>
        }
        if (row.kind === 'check' && (!checkLabel(row.state) ||
          row.state === 'passed' && history.activity.has(row.id.slice(6)))) return null
        if (row.kind === 'check') return <View key={row.id}><Entry label={checkLabel(row.state)}
          name={row.state === 'failed' ? 'exclamationmark.circle' : row.state === 'passed' ? 'checkmark.circle.fill' : 'clock'}/>
          {row.state === 'failed' && <Acknowledgement client={client} id={failureId(row.id.slice(6))}/>}</View>
        if (stopReceipt(row)) {
          const activity = history.activity.get(turnId)
          if (!activity?.endedAt && !activity?.assets.length) return null
          return <View key={row.id} style={{ gap: 4 }}>
            <Attachments client={client} activity={activity}/>
            <ReplyFooter endedAt={activity?.endedAt}/>
          </View>
        }
        if (row.ref && row.text === undefined) return <View key={row.id} style={{ gap: 10 }}>
          <MissingBody client={client} id={row.ref}/>
          {(row.state === 'completion' || row.kind === 'error') && <Attachments client={client} activity={history.activity.get(turnId)}/>}
          {row.state === 'completion' && <ReplyFooter endedAt={history.activity.get(turnId)?.endedAt}/>}
        </View>
        if (row.state === 'question') {
          let question: Decision
          try { question = JSON.parse(row.text!) } catch { return <Entry key={row.id} label="请求内容不完整" name="exclamationmark.circle"/> }
          if(!question?.prompt || !question.state)return null
          const { state, prompt } = question
          if (state.status === 'pending') return null
          if (state.status === 'void') return prompt.kind === 'worktree' || state.reason === 'stopped' ? null :
            <Entry key={row.id} name="clock" label="请求已失效"/>
          if (prompt.kind === 'worktree' && history.reviews.get(question.turnId) === 'rejected') return null
          const label = prompt.kind === 'worktree' ? reviewState(history.reviews.get(question.turnId) ?? 'pending')
            : prompt.kind === 'approval' ? approval(prompt.text).title : '回答问题'
          return <Entry key={row.id} name="checkmark.shield" label={label} text={choice(state.result, client.current?.deviceId)}/>
        }
        if (row.kind === 'file') return null
        return <View key={row.id} style={{ gap: 10 }}>
          {row.kind === 'error' ? <><Failure text={row.text}/><Acknowledgement client={client} id={failureId(turnId)}/></> : <Response text={row.text ?? ''}/>}
          {(row.state === 'completion' || row.kind === 'error') && <Attachments client={client} activity={history.activity.get(turnId)}/>}
          {row.state === 'completion' && <ReplyFooter text={row.text} endedAt={history.activity.get(turnId)?.endedAt}/>}
        </View>
    })
  },[rows,client.listRevision,history.activityVersion,session,client.jump,client.online,client.enhanced,publicSummary,tools,client,history,latest,files,passed])
  if (branch && review) return <ScrollView contentContainerStyle={s.content}>
    <Pressable style={s.row} onPress={() => setReview(false)}><Icon name="arrow.left" size={16}/>
      <Text style={s.kicker}>{session.title}</Text></Pressable>
    <Decide client={client} key={branch.decision.revision} request={branch.decision}/>
    <Acknowledgement client={client} id={reminderId(branch.decision)}/>
  </ScrollView>
  return <Reader key={client.jump} jump={client.jump} position={history.position} latest={[rows.at(-1)?.id, rows.at(-1)?.text?.length, liveText.length, requests.length].join('/')}>
      {files.has('') && <Changes paths={files.get('')!}/>}
      {cells}
      {history.more && <Text style={s.caption}>{client.online ? '正在加载记录…' : '等待重新连接…'}</Text>}
      {active(session) && !!liveText && (partial.length>4000 ?
        <Text key="stream" selectable style={s.response}>{partial}</Text>:<Response key="stream" text={partial}/>)}
      {active(session) && !liveText && !history.activity.has(latest ?? '') && <Text style={s.muted}>{
        session.state === 'queued' ? '排队中…' : session.state === 'waiting' ? '需要你确认' : '正在处理…'}</Text>}
    {branch ? <View style={s.panel}>
      <View style={s.row}><Icon name="arrow.triangle.branch"/><Text style={s.title}>变更待审阅</Text></View>
      {!!checkLabel(branch.checks) && <Text style={s.kicker}>{checkLabel(branch.checks)}</Text>}
      <Text style={s.caption}>{branch.decision.prompt.kind === 'worktree' && branch.decision.prompt.preview.files ? branch.decision.prompt.preview.files.length + ' 个文件变更' : '请在电脑上核对完整清单'} · 电脑将在收到决定后复核</Text>
      <Button title="审阅分支" onPress={() => setReview(true)}/>
      <Acknowledgement client={client} id={reminderId(branch.decision)}/>
    </View> : <Decisions client={client} sessionId={session.session}/>}
    {!active(session) && !['succeeded', 'ended', 'stopped', 'archived'].includes(session.state) &&
      !(session.state === 'failed' && rows.at(-1)?.kind === 'error') && <View style={{ alignSelf: 'flex-start' }}><Status value={session.state}/>{session.state === 'failed' && <Acknowledgement client={client} id={attentionFor(session, client.local.noted).key}/>}</View>}
    {!requests.length && session.state === 'waiting' && <Acknowledgement client={client} id={attentionFor(session, client.local.noted).key}/>}
    {branch && <Text style={[s.caption, { color: colors.soft }]}>手机只提交决定，合并或放弃由电脑执行。</Text>}
  </Reader>
}
