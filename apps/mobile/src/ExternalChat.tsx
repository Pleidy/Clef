import { Component, type ReactNode, useEffect, useRef, useState, useSyncExternalStore, useMemo } from 'react'
import { Keyboard, Pressable, FlatList, Text, TextInput, View } from 'react-native'
import type { PhoneExternal } from '@clef/contracts'
import type { Client } from './client'
import { active, type Session } from './tasks'
import { Decisions } from './Session'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { Prompt } from './MessageTools'
import { Response } from './Markdown'
import { Button, Icon, s } from './ui'

// The recent-history cursor counts messages before this page, not a page number.
// Only retain the previous prefix if the overlap proves this was an append.
function mergeLatest(last:PhoneExternal|undefined,page:PhoneExternal):PhoneExternal {
  if (!last) return page
  if (page.unchanged) return {...page,messages:last.messages,next:last.next}
  if (!page.revision || !last.revision || !page.next) return page
  const start=page.next-(last.next??0)
  if(start<0 || start>=last.messages.length || start+page.messages.length<last.messages.length)return page
  const overlap=last.messages.length-start
  for(let i=0;i<overlap;i++){
    const cached=last.messages[start+i], fresh=page.messages[i]
    if(cached.role!==fresh.role || cached.text!==fresh.text) return page
  }
  return {...page,next:last.next,messages:last.messages.concat(page.messages.slice(overlap))}
}

class MessageBoundary extends Component<{text:string,children:ReactNode}> {
  override state={failed:false}
  static getDerivedStateFromError(){ return {failed:true} }
  override render(){ return this.state.failed ? <Text selectable style={s.response}>{this.props.text}</Text> : this.props.children }
}
export function ExternalChat(props:{client:Client,session:Session}) {
  return <MessageBoundary text="原会话显示失败，请重新打开。未接管原会话。"><ExternalBody {...props}/></MessageBoundary>
}
function ExternalBody({ client, session }: { client: Client; session: Session }) {
  const id = session.session
  const key = 'external/' + id
  const [history, setHistory] = useState<PhoneExternal|undefined>(()=>client.recentExternal.get(id))
  const [revision, refresh] = useState(0)
  const [confirmation, ask] = useState<{ticket:string,draft:string}>()
  const [failed, failure] = useState('')
  const [sending, send] = useState(false)
  const [problem, report] = useState('')
  const [older,loading] = useState(false)
  const version = useRef<string | undefined>(history?.revision)
  useEffect(()=>{
    if(!history?.revision || !client.summary.sessions.some(r=>r.session===id))return
    // Never retain permission to send across visits. Recheck the current writer on entry.
    client.recentExternal.delete(id)
    const drop=Math.max(0,history.messages.length-48)
    client.recentExternal.set(id,{...history,ticket:undefined,state:'readonly',
      messages:drop?history.messages.slice(drop):history.messages,next:drop?(history.next??0)+drop:history.next})
    if(client.recentExternal.size>4)client.recentExternal.delete(client.recentExternal.keys().next().value!)
  },[client,id,history])
  const draft = useSyncExternalStore(client.subscribeDraft,()=>client.local.drafts[key]?.text || '')
  const own = client.summary.sessions.find(row => row.continuation && row.parentSessionId === id && active(row))
  const blocked = history?.driver==='agy' || !client.canDecide || sending || !!own || !!problem || history?.state !== 'available' || !history.ticket
  useEffect(() => {
    if (!client.online || sending) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      const page = await client.history(id,0,undefined,version.current)
      if (cancelled) return
      if (!page || page.state==='error') report(page?.error || '未能读取原会话，已暂停输入。')
      else {
        version.current = page.revision
        setHistory(last=>mergeLatest(last,page))
        report('')
      }
      timer = setTimeout(load, own ? 2200 : page?.state==='busy' ? 5000 : 12000)
    }
    void load()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [id, client.online, own?.attempt, sending, revision])
  async function earlier(){
    if (older || history?.next == null) return
    loading(true)
    const page=await client.history(id,history.next)
    if(page && page.state!=='error' && page.revision===history.revision) {
      setHistory(last=>last && last.revision===page.revision && last.next===history.next ?
        {...page,messages:[...page.messages,...last.messages]} : last)
    } else {version.current=undefined; refresh(x=>x+1)}
    loading(false)
  }
  function change(text: string) { client.draft(key, { text }) }
  async function submit(ticket: string, prompt: string) {
    if (!client.canDecide) return
    const local = client.local
    failure('')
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
  const label = history?.driver === 'agy' ? 'Antigravity · 仅查看，请在原客户端继续对话' : !client.online ? '已离线，仅可查看' : !client.canDecide ? '设备只读' : own || sending ?
    'Clef 正在处理，结束后自动释放锁' : history?.state === 'busy' ? '原客户端占用中，仅可查看' :
    blocked ? '正在检查占用状态…' : '外部主会话，发送前需确认'
  const rows=useMemo(()=>history?.messages?.filter(m=>typeof m?.text==='string').reverse() ?? [],[history?.messages])
  return <View style={{ flex: 1 }}>
    <FlatList inverted data={rows} maintainVisibleContentPosition={{minIndexForVisible:0,autoscrollToTopThreshold:32}} initialNumToRender={5}
      maxToRenderPerBatch={4} windowSize={5} contentContainerStyle={{padding:16,gap:12}} keyboardDismissMode="on-drag"
      keyExtractor={(item,i)=>id+'/'+String(rows.length+(history?.next??0)-i)+'/'+item.role}
      ListFooterComponent={history?.next!=null ? <Button quiet title={older?'加载中…':'加载更多记录'} disabled={older} onPress={earlier}/> : undefined}
      ListEmptyComponent={<Text style={s.muted}>{problem || (history ? '暂无可显示的对话' : '正在读取原会话…')}</Text>}
      ListHeaderComponent={own ? <Decisions client={client} sessionId={own.session}/> : undefined}
      renderItem={({item:m})=><MessageBoundary text={m.text}>{m.role==='user' ? <Prompt text={m.text}/> :
        m.text.length>5000 ? <Text selectable style={s.response}>{m.text}</Text> : <Response text={m.text}/>}</MessageBoundary>}/>
    <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 8 }}>
      <View style={s.row}>
        <Text style={[s.caption, { flex: 1 }]}>{problem || label}</Text>
        <Pressable accessibilityLabel="刷新原会话" style={s.tap} onPress={() => { version.current=undefined; refresh(r => r + 1) }}><Icon name="arrow.clockwise" size={17}/></Pressable>
      </View>
      {!!failed&&<Text style={[s.caption,{color:colors.red}]}>{failed}</Text>}
      <View style={[s.row,{paddingHorizontal:10,backgroundColor:colors.rail,borderRadius:26}]}>
        <TextInput style={[s.input, { flex: 1, maxHeight: 112, opacity: blocked ? 0.55 : 1 }]} multiline
          placeholder={blocked ? '仅可查看' : '继续外部会话…'} value={draft} editable={!blocked} maxLength={32000} onChangeText={change}/>
        {own && client.canDecide ? <Button title="停止" quiet onPress={() => client.stop(own)}/> :
          <Pressable style={[s.circle,{width:34,height:34,backgroundColor:blocked||!draft.trim()?colors.active:colors.blue}]}
            hitSlop={5} accessibilityLabel="发送" disabled={blocked || !draft.trim()} onPress={confirm}>
            <Icon name="arrow.up" color={blocked||!draft.trim()?colors.muted:colors.surface} size={19}/></Pressable>}
      </View>
    </View>
    {confirmation&&<Sheet title="在 Clef 中继续对话？" close={()=>ask(undefined)}>
      <View style={{gap:14}}>
        <Text style={s.text}>{session.title} · {session.provider}</Text>
        <Text style={s.muted}>发送前会再次检查并锁定原会话。请勿同时在原客户端操作。回复结束或停止后会自动释放锁。</Text>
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
