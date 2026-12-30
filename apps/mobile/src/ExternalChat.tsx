import { useTurnTasks } from './TurnTasks'
import type { Dispatch } from './dispatch'
import { ChatPreview } from './ChatPreview'
import { MessageBoundary, Recorded } from './Recorded'
import { useEffect, useRef, useState, useSyncExternalStore, useMemo, type ReactNode } from 'react'
import { Keyboard, Pressable, Text, View } from 'react-native'
import { externalStatus, historyTurns, mergeLatest } from './reading'
import type { PhoneExternal } from '@clef/contracts'
import type { Client } from './client'
import type { Session } from './tasks'
import { ComposerCard, confirmStop } from './ComposerCard'
import { ComposerStatus } from './ComposerStatus'
import { Dock } from './Reader'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { Button, Icon, s } from './ui'

type Props = { tasks:Dispatch[], top:number, own?:Session; parentButton:ReactNode; connection():void; client: Client; session: Session; onLink(id: string, turn?: string): void }

export function ExternalChat(props: Props) {
  return <MessageBoundary text="原会话显示失败，请重新打开。未接管原会话。"><ExternalBody key={props.session.session} {...props}/></MessageBoundary>
}
export function ForkOrigin({original,open}:{original:boolean,open():void}) {
  return <Pressable accessibilityRole="button" onPress={open} style={{paddingVertical:8}}>
    <Text style={s.caption}>{original?'原会话 · 返回分叉会话':'分叉自原会话 · 打开原会话'}</Text>
  </Pressable>
}

function ExternalBody({ tasks,top, client, session, onLink, own, parentButton, connection }: Props) {
  const id = session.session
  const [bottom,measure]=useState(0)
  const key = 'external/' + id
  const [original,showOriginal]=useState(false)
  const recent=client.recentExternal.get(id)
  const saved=client.savedChat(id)
  const position=useRef<import('./reading').ReadingPosition>(recent?.position ?? {...saved?.position}).current
  const [syncing,setSyncing]=useState(false)
  const [synced,setSynced]=useState(false)
  const [history, setHistory] = useState<(PhoneExternal & {fork?:boolean})|undefined>(recent)
  const [revision, refresh] = useState(0)
  const [confirmation, ask] = useState<{ticket:string,draft:string}>()
  const [failed, failure] = useState('')
  const [sending, send] = useState(false)
  const [problem, report] = useState('')
  const running = useRef(history?.live?.active)
  const version = useRef<string|undefined>(undefined)
  useEffect(()=>{
    if(original || !history?.revision || !client.summary.sessions.some(r=>r.session===id))return
    // Recheck the writer and live activity on entry.
    client.recentExternal.delete(id)
    const drop=position.offset!=null ? 0 : Math.max(0,history.turns ? history.turns.length-10 : history.messages.length-48)
    client.recentExternal.set(id,{...history,position,live:undefined,ticket:undefined,state:'readonly',
      turns:history.turns?.slice(drop),messages:drop?history.messages.slice(drop):history.messages,next:drop?(history.next??0)+drop:history.next})
    if(client.recentExternal.size>4)client.recentExternal.delete(client.recentExternal.keys().next().value!)
  },[client,id,history])
  const draft = useSyncExternalStore(client.subscribeDraft,()=>client.local.drafts[key]?.text || '')
  const agy = history?.driver === 'agy'
  const status = externalStatus(history,client.online,client.canDecide,!!own || sending,!!own && client.stopping(own),problem,client.connectionInfo[0],client.recovering || client.connecting)
  const blocked = !synced || !status.canSend
  useEffect(() => {
    if (!client.online || sending) {setSyncing(false); setSynced(false); return}
    const controller=new AbortController()
    let indicator:ReturnType<typeof setTimeout>
    if(client.contentEnabled)version.current=undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    let pending=false,dirty=false
    function wake(session:string) {
      if(session!==id || cancelled)return
      clearTimeout(timer)
      if(pending)dirty=true
      else void load()
    }
    client.externalUpdates.add(wake)
    async function load() {
      pending=true
      indicator=setTimeout(()=>setSyncing(true),400)
      const page = await client.history(id,0,undefined,version.current,undefined,controller.signal,original)
      clearTimeout(indicator)
      pending=false
      if (cancelled) return
      setSyncing(false)
      if (!page || page.state==='error') report(page?.error || '未能读取原会话，已暂停输入。')
      else {
        running.current = page.live?.active ?? (page.unchanged && running.current)
        version.current = page.revision
        setSynced(true)
        setHistory(last=>mergeLatest(last,page))
        report('')
      }
      const delay=dirty ? 60 : !page || page.state==='error' ? 2500 : running.current || own ? 1800 : 5000
      dirty=false
      timer=setTimeout(load,delay)
    }
    void load()
    return () => { cancelled = true; controller.abort(); clearTimeout(indicator); client.externalUpdates.delete(wake); clearTimeout(timer) }
  }, [id, client.online, own?.attempt, sending, revision, original])
  async function earlier(){
    if (history?.next == null) return
    const page=await client.history(id,history.next,undefined,undefined,undefined,undefined,original)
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
  const retry=()=>{setSyncing(true);version.current=undefined; refresh(r=>r+1)}
  const action = status.action==='connect' ? connection : status.action==='retry' ? retry :
    status.action==='stop' && own && client.canDecide ? () => confirmStop(client,own) : undefined
  const bar = <View key="external" style={{paddingVertical:8}}>
    {!!history?.copyAt && <Text style={s.caption}>原记录已清理，正在查看 Clef 副本</Text>}
    {!!failed && <Text style={[s.caption,{color:colors.red}]}>{failed}</Text>}
    <View style={[s.row,{gap:8}]}>
      <Icon name={status.icon} size={17} color={problem ? colors.red : colors.muted}/>
      <View style={{flex:1,gap:4}}>
        <View style={[s.row,{flexWrap:'wrap',columnGap:6}]}>
          <Text style={[s.caption,{fontWeight:'500',color:colors.ink}]}>{!synced && status.canSend?'正在核对会话':status.label}</Text>
          {client.online && !problem && (syncing || !synced && !!recent) &&
            <Text style={s.caption}>{!synced && recent?'缓存 · 同步中':'同步中…'}</Text>}
        </View>
        {!!status.reason && <Text style={s.caption}>{status.reason}</Text>}
      </View>
      {!!client.online && !sending && status.action!=='retry' &&
        <Pressable style={s.tap} accessibilityLabel="刷新外部会话" accessibilityRole="button" disabled={syncing} onPress={retry}>
          <Icon name="arrow.clockwise" size={16} color={syncing?colors.soft:colors.blue}/>
        </Pressable>}
      {action && <Pressable accessibilityRole="button" style={s.tap} onPress={action}>
        <Text style={[s.caption,{fontWeight:'600',color:status.action==='stop'?colors.red:colors.blue}]}>{status.title}</Text>
      </Pressable>}
    </View>
  </View>
  return <View style={{ flex: 1 }}>
    {children.panel}
    <Recorded pending={!!own && client.summary.decisions.some(d=>d.sessionId===own.session && d.decision.state.status==='pending')} loadingHistory={!history} revision={history?.revision} agent={children.agent} tasks={children.indicator} bars={{top,bottom}} position={position} client={client} session={id} turns={turns} live={history?.live} onLink={onLink}
      note={!turns.length && history?'暂无可显示的对话':undefined}
      more={history?.next!=null?earlier:undefined}
      process={async(processTurn,before)=>{
        const page=await client.history(id,0,undefined,undefined,{processTurn,before},undefined,original)
        if(page?.revision && page.revision!==history?.revision){retry();return}
        return page
      }}
      replace={turn=>setHistory(last=>last && last.revision===history?.revision ?
        {...last,turns:last.turns?.map(t=>t.number===turn.number?turn:t)}:last)}>
      {(original || history?.fork) && <ForkOrigin original={original} open={()=>{
        version.current=undefined
        setHistory(undefined)
        showOriginal(!original)
      }}/>}
      {!history && !original && saved && <ChatPreview key="saved" chat={saved}/>}
    </Recorded>
    <Dock top={top} measure={measure} readOnly={blocked}>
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
