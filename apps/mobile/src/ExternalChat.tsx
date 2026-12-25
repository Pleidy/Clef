import { useTurnTasks } from './TurnTasks'
import type { Dispatch } from './dispatch'
import { currentStep, externalTurn } from './conversation'
import { MessageBoundary, Recorded } from './Recorded'
import { useEffect, useRef, useState, useSyncExternalStore, useMemo, type ReactNode } from 'react'
import { Keyboard, Pressable, Text, View } from 'react-native'
import { externalStatus, historyTurns, mergeLatest } from './reading'
import type { PhoneExternal } from '@clef/contracts'
import type { Client } from './client'
import type { Session } from './tasks'
import { ComposerCard, confirmStop } from './ComposerCard'
import { ComposerStatus, Running } from './ComposerStatus'
import { Dock } from './Reader'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { Button, Icon, s } from './ui'

type Props = { tasks:Dispatch[], top:number, own?:Session; parentButton:ReactNode; connection():void; client: Client; session: Session; onLink(id: string, turn?: string): void }

export function ExternalChat(props: Props) {
  return <MessageBoundary text="原会话显示失败，请重新打开。未接管原会话。"><ExternalBody {...props}/></MessageBoundary>
}
function ExternalBody({ tasks,top, client, session, onLink, own, parentButton, connection }: Props) {
  const id = session.session
  const [bottom,measure]=useState(0)
  const key = 'external/' + id
  const recent=client.recentExternal.get(id)
  const position=useRef<import('./reading').ReadingPosition>(recent?.position ?? {}).current
  const [history, setHistory] = useState<PhoneExternal|undefined>(recent)
  const [revision, refresh] = useState(0)
  const [confirmation, ask] = useState<{ticket:string,draft:string}>()
  const [failed, failure] = useState('')
  const [sending, send] = useState(false)
  const [problem, report] = useState('')
  const running = useRef(history?.live?.active)
  const version = useRef<string|undefined>(undefined)
  useEffect(()=>{
    if(!history?.revision || !client.summary.sessions.some(r=>r.session===id))return
    // Recheck the writer and live activity on entry.
    client.recentExternal.delete(id)
    const drop=position.offset!=null ? 0 : Math.max(0,history.turns ? history.turns.length-10 : history.messages.length-48)
    client.recentExternal.set(id,{...history,position,live:undefined,ticket:undefined,state:'readonly',
      turns:history.turns?.slice(drop),messages:drop?history.messages.slice(drop):history.messages,next:drop?(history.next??0)+drop:history.next})
    if(client.recentExternal.size>4)client.recentExternal.delete(client.recentExternal.keys().next().value!)
  },[client,id,history])
  const draft = useSyncExternalStore(client.subscribeDraft,()=>client.local.drafts[key]?.text || '')
  const agy = history?.driver === 'agy'
  const status = externalStatus(history,client.online,client.canDecide,!!own || sending,!!own && client.stopping(own),problem)
  const blocked = !status.canSend
  useEffect(() => {
    if (!client.online || sending) return
    if(client.contentEnabled)version.current=undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      const page = await client.history(id,0,undefined,version.current)
      if (cancelled) return
      if (!page || page.state==='error') report(page?.error || '未能读取原会话，已暂停输入。')
      else {
        running.current = page.live?.active ?? (page.unchanged && running.current)
        version.current = page.revision
        setHistory(last=>mergeLatest(last,page))
        report('')
      }
      timer = setTimeout(load, running.current ? 2000 : own ? 2200 : page?.state==='busy' ? 5000 : 12000)
    }
    void load()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [id, client.online, own?.attempt, sending, revision])
  async function earlier(){
    if (history?.next == null) return
    const page=await client.history(id,history.next)
    if(page && page.state!=='error' && page.revision===history.revision) {
      setHistory(last=>last && last.revision===page.revision && last.next===history.next ?
        {...last,next:page.next,turns:page.turns?.concat(last.turns ?? []),messages:[...page.messages,...last.messages]} : last)
    } else {version.current=undefined; refresh(x=>x+1)}
  }
  function change(text: string) { client.draft(key, { text }) }
  async function submit(ticket: string, prompt: string) {
    if (!client.canDecide) return
    const local = client.local
    failure('')
    client.lastSend=Date.now()
    send(true)
    const result = await client.history(id, 0, { ticket, prompt })
    if (client.local !== local) { send(false); return }
    if (result?.sent) {
      if (local.drafts[key]?.text === prompt) change('')
      setHistory(old => old && { ...old, state: 'running', ticket: undefined })
      version.current = undefined
    } else failure(result?.error || '发送未确认，请先核对原会话。草稿已保留。')
    send(false)
  }
  function confirm() {
    const ticket = history?.ticket
    if (blocked || !ticket || !draft.trim()) return
    Keyboard.dismiss()
    ask({ticket,draft})
  }
  const stale = blocked || history?.ticket!==confirmation?.ticket || draft!==confirmation?.draft
  const driverName = agy ? 'Antigravity' : history?.driver === 'gemini' ? 'Gemini CLI' : history?.driver === 'claude' ? 'Claude Code' : 'Codex'
  const turns=useMemo(()=>history?historyTurns(history):[],[history])
  const last=turns.at(-1)
  const active=last?.status==='running' || !!history?.live?.active
  const children=useTurnTasks(client,history && history.driver!=='gemini'?id:'',active,tasks)
  const retry=()=>{version.current=undefined; refresh(r=>r+1)}
  const action = status.action==='connect' ? connection : status.action==='retry' ? retry :
    status.action==='stop' && own && client.canDecide ? () => confirmStop(client,own) : undefined
  const current=active && last ? externalTurn(last) : undefined
  const busy=history?.state==='busy'
  const paired=busy && currentStep(current?.checklist)>=0
  const progress=active && (!busy || current?.checklist) && <Running key={last?.number} busy={busy}
    plan={current?.checklist} title={session.title} label={current?.running} startedAt={last?.startedAt ?? history?.live?.startedAt}/>
  const bar = <View key="external">
    {!!history?.copyAt && <Text style={s.caption}>原记录已清理，正在查看 Clef 副本</Text>}
    {!!failed && <Text style={[s.caption,{color:colors.red}]}>{failed}</Text>}
    <View style={[s.row,{paddingVertical:3,minHeight:paired?28:52,gap:8},paired && {marginTop:8,marginBottom:-12}]}>
      <Icon name={status.icon} size={17} color={problem ? colors.red : colors.muted}/>
      <View style={[s.row,{flex:1,flexWrap:'wrap',gap:6}]}>
        <Text style={[s.caption,{fontWeight:'500',color:colors.ink}]}>{status.label}</Text>
        {!!status.reason && <Text style={[s.caption,{borderLeftWidth:1,borderColor:colors.line,paddingLeft:8,flexShrink:1}]}>{status.reason}</Text>}
      </View>
      {action && <Pressable accessibilityRole="button" style={s.tap} onPress={action}>
        <Text style={[s.caption,{fontWeight:'600',color:status.action==='stop'?colors.red:colors.blue}]}>{status.title}</Text>
      </Pressable>}
    </View>
    {busy && progress}
  </View>
  return <View style={{ flex: 1 }}>
    {children.panel}
    <Recorded agent={children.agent} tasks={children.indicator} bars={{top,bottom}} position={position} client={client} session={id} turns={turns} live={history?.live} onLink={onLink}
      note={!turns.length && history?'暂无可显示的对话':undefined}
      more={history?.next!=null?earlier:undefined}
      process={(processTurn,before)=>client.history(id,0,undefined,undefined,{processTurn,before})}
      replace={turn=>setHistory(last=>last && last.revision===history?.revision ?
        {...last,turns:last.turns?.map(t=>t.number===turn.number?turn:t)}:last)}/>
    <Dock top={top} measure={measure} readOnly={blocked}>
    {!busy && progress}
    {blocked ? <>
      <ComposerStatus client={client} id={key} session={own} connection={connection} standalone external={bar}/>
      {parentButton}
    </> :
      <ComposerCard client={client} id={key} disabled={!draft.trim()} send={confirm} connection={connection}
        field={{placeholder:'继续外部会话…',value:draft,maxLength:32000,onChangeText:change}}
        external={bar}>
        <Text style={[s.caption,{paddingLeft:20,lineHeight:44}]}>{driverName} · 外部会话</Text>
        {parentButton}
      </ComposerCard>}
    </Dock>
    {confirmation&&<Sheet title="在 Clef 中继续对话？" close={()=>ask(undefined)}>
      <View style={{gap:12}}>
        <Text style={s.text}>{session.title} · {session.provider}</Text>
        <Text style={s.caption}>发送前会再次检查并锁定原会话。请勿同时在原客户端操作。回复结束或停止后会自动释放锁。</Text>
        {stale&&<Text style={[s.caption,{color:colors.red}]}>会话状态或草稿已变化，请返回重新确认。</Text>}
        <Button title="确认并发送" disabled={stale} onPress={()=>{
          if(stale)return
          ask(undefined)
          void submit(confirmation.ticket,confirmation.draft)
        }}/>
        <Button quiet title="取消" onPress={()=>ask(undefined)}/>
      </View>
    </Sheet>}
  </View>
}
