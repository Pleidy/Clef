import { Process } from './Process'
import { BottomArrow } from './Reader'
import { parseSystemNotification } from '@clef/contracts'
import { Component, type ReactNode, useEffect, useRef, useState, useSyncExternalStore, useMemo } from 'react'
import { Keyboard, Pressable, FlatList, Text, useWindowDimensions, View } from 'react-native'
import { mergeLatest } from './reading'
import type { ExternalImage, PhoneExternal } from '@clef/contracts'
import type { Client } from './client'
import type { Session } from './tasks'
import { ComposerCard } from './ComposerCard'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { PictureView, remotePicture } from './Pictures'
import { Prompt, ReplyFooter } from './MessageTools'
import { Response } from './Markdown'
import { Button, Icon, s } from './ui'

class MessageBoundary extends Component<{text:string,children:ReactNode}> {
  override state={failed:false}
  static getDerivedStateFromError(){ return {failed:true} }
  override render(){ return this.state.failed ? <Text selectable style={s.response}>{this.props.text}</Text> : this.props.children }
}
type Props = { own?:Session; connection():void; client: Client; session: Session; onLink(id: string, turn?: string): void }
export function ExternalChat(props: Props) {
  return <MessageBoundary text="原会话显示失败，请重新打开。未接管原会话。"><ExternalBody {...props}/></MessageBoundary>
}
function ExternalBody({ client, session, onLink, own, connection }: Props) {
  const {fontScale}=useWindowDimensions()
  const id = session.session
  const key = 'external/' + id
  const [history, setHistory] = useState<PhoneExternal|undefined>(()=>client.recentExternal.get(id))
  const [revision, refresh] = useState(0)
  const [confirmation, ask] = useState<{ticket:string,draft:string}>()
  const [failed, failure] = useState('')
  const [sending, send] = useState(false)
  const [problem, report] = useState('')
  const list=useRef<FlatList<PhoneExternal['messages'][number]>>(null)
  const offset=useRef(0)
  const height=useRef(0)
  const [away,setAway]=useState(false)
  const [seen,markSeen]=useState('')
  const [older,loading] = useState(false)
  const running = useRef(history?.live?.active)
  const version = useRef<string|undefined>(undefined)
  useEffect(()=>{
    if(!history?.revision || !client.summary.sessions.some(r=>r.session===id))return
    // Recheck the writer and live activity on entry.
    client.recentExternal.delete(id)
    const drop=Math.max(0,history.messages.length-48)
    client.recentExternal.set(id,{...history,live:undefined,ticket:undefined,state:'readonly',
      messages:drop?history.messages.slice(drop):history.messages,next:drop?(history.next??0)+drop:history.next})
    if(client.recentExternal.size>4)client.recentExternal.delete(client.recentExternal.keys().next().value!)
  },[client,id,history])
  const draft = useSyncExternalStore(client.subscribeDraft,()=>client.local.drafts[key]?.text || '')
  const agy = history?.driver === 'agy'
  const blocked = agy || !client.canDecide || sending || !!own || !!problem || history?.state !== 'available' || !history.ticket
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
    if (older || history?.next == null) return
    loading(true)
    const page=await client.history(id,history.next)
    if(page && page.state!=='error' && page.revision===history.revision) {
      setHistory(last=>last && last.revision===page.revision && last.next===history.next ?
        {...last,next:page.next,messages:[...page.messages,...last.messages]} : last)
    } else {version.current=undefined; refresh(x=>x+1)}
    loading(false)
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
  const live = history?.live
  const driverName = agy ? 'Antigravity' : history?.driver === 'gemini' ? 'Gemini CLI' : history?.driver === 'claude' ? 'Claude Code' : 'Codex'
  const busy = history?.state === 'busy'
  const label = !client.online ? '连接中断' : own || sending ? 'Clef 处理中' :
    agy ? live?.active ? 'Antigravity 处理中，当前会话已占用' : 'Antigravity 占用中，请在原客户端继续' :
    busy ? driverName + ' 占用中，释放后可继续' :
    !client.canDecide ? '设备只读' : blocked ? '检查中…' : '发送前需确认'
  const placeholder = blocked ? '仅可查看' : '继续外部会话…'
  const rows=useMemo(()=>history?.messages?.filter(m=>typeof m?.text==='string').reverse() ?? [],[history?.messages])
  const latest=[rows.length+(history?.next??0),rows[0]?.text.length].join('/')
  const lastReply=rows.findIndex(m=>m.role==='assistant' && !!m.text.trim())
  const latestFiles=useMemo(()=>{
    const files=rows[lastReply]?.meta?.files
    if(!files?.length)return history?.files
    if(!history?.files?.length)return files
    return [...new Map([...history.files,...files].map(f=>[f.path,f])).values()]
  },[rows,lastReply,history?.files])
  useEffect(()=>{if(!away)markSeen(latest)},[away,latest])
  const focus=live?.focus || live?.tools?.findLast(tool=>tool.status==='running')?.summary
  return <View style={{ flex: 1 }}>
    {!!history?.copyAt && <Text style={s.caption}>原记录已清理，正在查看 Clef 副本</Text>}
    <View style={{flex:1}}>
    <FlatList ref={list} inverted data={rows} onScroll={e=>{
      offset.current=e.nativeEvent.contentOffset.y
      setAway(offset.current>32)
    }}
      onLayout={({nativeEvent:{layout}})=>{
        if(height.current && offset.current>32) list.current?.scrollToOffset({offset:Math.max(0,offset.current+height.current-layout.height),animated:false})
        height.current=layout.height
      }} maintainVisibleContentPosition={{minIndexForVisible:0,autoscrollToTopThreshold:32}} initialNumToRender={5}
      maxToRenderPerBatch={4} windowSize={5} contentContainerStyle={{ paddingHorizontal:16,paddingVertical:12,gap:12 }} keyboardDismissMode="on-drag"
      keyExtractor={(item,i)=>id+'/'+String(rows.length+(history?.next??0)-i)+'/'+item.role}
      ListFooterComponent={history?.next!=null ? <Button quiet title={older?'加载中…':'加载更多记录'} disabled={older} onPress={earlier}/> : undefined}
      ListEmptyComponent={<Text style={s.caption}>{problem || (history ? '暂无可显示的对话' : '正在读取原会话…')}</Text>}
      ListHeaderComponent={lastReply<0 && !!history?.files?.length ?
        <Process client={client} external={{files:history.files}} total={history.fileCount}/> : undefined}
      renderItem={({item:m,index})=><MessageBoundary text={m.text}>{m.role==='user' ?
        <ExternalPrompt text={m.text} images={m.meta?.images} client={client} session={id}/> :
        <View style={{gap:12}}>
          <Process client={client} external={index===lastReply && latestFiles ? {...m.meta,files:latestFiles}:m.meta}
            outputs={m.outputs} total={index===lastReply && latestFiles ? Math.max(latestFiles.length,m.fileCount??0,history?.fileCount??0):m.fileCount}/>
          {!!m.text && <Response text={m.text} onLink={onLink}/>}
          {index===lastReply && <ReplyFooter text={m.text}/>}
        </View>}</MessageBoundary>}/>
    {away && <BottomArrow unread={seen!==latest} onPress={()=>list.current?.scrollToOffset({offset:0,animated:true})}/>}
    </View>
    <ComposerCard client={client} id={key} session={own} disabled={blocked||!draft.trim()} send={confirm} connection={connection}
      field={{placeholder,value:draft,editable:!blocked,maxLength:32000,onChangeText:change}}
      external={<View key="external">
        <View style={[s.row,{paddingLeft:12,gap:8}]}>
          {client.online && live?.active ? <Process client={client} live={live} running={[label,focus].filter(Boolean).join(' · ')}/> :
            <Pressable style={[s.row,{flex:1,minHeight:44}]} accessibilityRole={client.online?'text':'button'}
              disabled={client.online} accessibilityHint={!client.online?'查看连接状态或重试':undefined} onPress={connection}>
              <Text numberOfLines={fontScale>1?2:1} style={[s.caption,{flex:1}]}>{client.online && problem || label}</Text>
            </Pressable>}
          <Pressable accessibilityLabel="刷新原会话" accessibilityRole="button" style={s.tap}
            onPress={()=>{version.current=undefined; refresh(r=>r+1)}}><Icon name="arrow.clockwise" size={17}/></Pressable>
        </View>
        {!!failed && <Text style={[s.caption,{color:colors.red}]}>{failed}</Text>}
      </View>}>
      <Text style={[s.caption,{flex:1,paddingLeft:12}]}>{driverName} · 外部会话</Text>
    </ComposerCard>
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

function ExternalPrompt({ text, images, client, session }: { text:string,images?:ExternalImage[],client:Client,session:string }) {
  const pictures=useMemo(()=>images?.map(i=>({...remotePicture(client,session,i.file,true),name:i.name}))??[],[images,client,session])
  const [open, toggle] = useState(false)
  const note = parseSystemNotification(text)
  if (!note) return <View style={{ marginTop:12,gap:8 }}>
    {!!text && <Prompt text={text}/>}
    {client.contentEnabled ? pictures.map((_,index)=><PictureView key={index} pictures={pictures} index={index}/>) :
      !!pictures.length && <Text style={s.caption}>{pictures.length} 张图片</Text>}
  </View>
  const { status, kind, outputFile, raw } = note
  const label = status === 'completed' ? '已完成' : status === 'failed' ? '失败' :
    status==='stopped'?'已停止':kind === 'task' ? '任务通知' : '代理通知'
  return <View>
    <Pressable style={s.activityRow} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => toggle(!open)}>
      <Icon name={status === 'completed' ? 'checkmark.circle' : status === 'failed' ? 'exclamationmark.circle' : 'info.circle'} size={14} color={colors.muted}/>
      <Text style={s.caption}>{label}</Text>
      <Text style={[s.caption, { flex: 1 }]}>{note.summary}</Text>
      <Icon name={open ? 'chevron.down' : 'chevron.right'} size={11} color={colors.muted}/>
    </Pressable>
    {open && <>
      {!!outputFile && <Text selectable style={s.caption}>{outputFile}</Text>}
      <Text selectable style={s.caption}>{raw}</Text>
    </>}
  </View>
}
