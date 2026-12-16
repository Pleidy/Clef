import { parseSystemNotification } from '@clef/contracts'
import { Component, type ReactNode, useEffect, useRef, useState, useSyncExternalStore, useMemo } from 'react'
import { ActivityIndicator, Keyboard, Pressable, FlatList, Text, TextInput, View } from 'react-native'
import { duration, mergeLatest } from './reading'
import type { ExternalLive, ExternalMessageMeta, ExternalStep, ExternalFileChange, PhoneExternal } from '@clef/contracts'
import type { Client } from './client'
import { active, type Session } from './tasks'
import { Decisions } from './Session'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { Prompt } from './MessageTools'
import { Response } from './Markdown'
import { Button, Icon, s } from './ui'

class MessageBoundary extends Component<{text:string,children:ReactNode}> {
  override state={failed:false}
  static getDerivedStateFromError(){ return {failed:true} }
  override render(){ return this.state.failed ? <Text selectable style={s.response}>{this.props.text}</Text> : this.props.children }
}
type Props = { client: Client; session: Session; onLink(id: string, turn?: string): void }
export function ExternalChat(props: Props) {
  return <MessageBoundary text="原会话显示失败，请重新打开。未接管原会话。"><ExternalBody {...props}/></MessageBoundary>
}
function ExternalBody({ client, session, onLink }: Props) {
  const id = session.session
  const key = 'external/' + id
  const [history, setHistory] = useState<PhoneExternal|undefined>(()=>client.recentExternal.get(id))
  const [revision, refresh] = useState(0)
  const [confirmation, ask] = useState<{ticket:string,draft:string}>()
  const [failed, failure] = useState('')
  const [sending, send] = useState(false)
  const [problem, report] = useState('')
  const [older,loading] = useState(false)
  const running = useRef(history?.live?.active)
  const version = useRef(history?.driver === 'agy' ? undefined : history?.revision)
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
  const own = client.summary.sessions.find(row => row.continuation && row.parentSessionId === id && active(row))
  const agy = history?.driver === 'agy'
  const blocked = agy || !client.canDecide || sending || !!own || !!problem || history?.state !== 'available' || !history.ticket
  useEffect(() => {
    if (!client.online || sending) return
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
  const label = !client.online ? '已离线' : own || sending ? 'Clef 处理中' : agy || busy ? driverName + ' 占用中' :
    !client.canDecide ? '设备只读' : blocked ? '检查中…' : '发送前需确认'
  const placeholder = !client.online ? '本机引擎已断开' : own || sending ? 'Clef 正在处理中…' :
    agy ? live?.active ? 'Antigravity 处理中，当前会话已占用' : 'Antigravity 占用中，请在原客户端继续' :
    busy ? driverName + ' 占用中，释放后可继续' : blocked ? '仅可查看' : '继续外部会话…'
  const rows=useMemo(()=>history?.messages?.filter(m=>typeof m?.text==='string').reverse() ?? [],[history?.messages])
  return <View style={{ flex: 1 }}>
    <FlatList inverted data={rows} maintainVisibleContentPosition={{minIndexForVisible:0,autoscrollToTopThreshold:32}} initialNumToRender={5}
      maxToRenderPerBatch={4} windowSize={5} contentContainerStyle={{ padding: 12, gap: 8 }} keyboardDismissMode="on-drag"
      keyExtractor={(item,i)=>id+'/'+String(rows.length+(history?.next??0)-i)+'/'+item.role}
      ListFooterComponent={history?.next!=null ? <Button quiet title={older?'加载中…':'加载更多记录'} disabled={older} onPress={earlier}/> : undefined}
      ListEmptyComponent={<Text style={s.muted}>{problem || (history ? '暂无可显示的对话' : '正在读取原会话…')}</Text>}
      ListHeaderComponent={<>
        {live?.active && <Progress live={live}/>}
        {own && <Decisions client={client} sessionId={own.session}/>}
      </>}
      renderItem={({item:m})=><MessageBoundary text={m.text}>{m.role==='user' ?
        <ExternalPrompt text={m.text} images={m.meta?.images?.length}/> :
        <View style={{gap:6}}>
          {m.meta && <Execution meta={m.meta}/>}
          {m.text.length>16000 ? <Text selectable style={s.response}>{m.text}</Text> : <Response text={m.text} onLink={onLink}/>}
          {!!m.meta?.files?.length && <Changes files={m.meta.files}/>}
        </View>}</MessageBoundary>}/>
    <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 4 }}>
      <View style={s.row}>
        <Text numberOfLines={1} style={[s.caption, { flex: 1 }]}>{problem || label}</Text>
        <Pressable accessibilityLabel="刷新原会话" style={s.tap} onPress={() => { version.current=undefined; refresh(r => r + 1) }}><Icon name="arrow.clockwise" size={17}/></Pressable>
      </View>
      {!!failed&&<Text style={[s.caption,{color:colors.red}]}>{failed}</Text>}
      <View style={[s.row,{paddingHorizontal:10,backgroundColor:colors.rail,borderRadius:26}]}>
        <TextInput style={[s.input, { flex: 1, maxHeight: 112 }, blocked && { fontSize: 14, paddingHorizontal: 4 }]} multiline
          placeholder={placeholder} placeholderTextColor={colors.soft} value={draft} editable={!blocked} maxLength={32000} onChangeText={change}/>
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

const card = { borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface }
function ExternalPrompt({ text, images }: { text: string; images?: number }) {
  const [open, toggle] = useState(false)
  const note = parseSystemNotification(text)
  if (!note) return <View style={{ marginTop: 12, marginBottom: 4 }}>
    <Prompt text={images ? ['[' + images + ' 张图片]', text].filter(Boolean).join('\n') : text}/>
  </View>
  const { status, kind, outputFile, raw } = note
  const label = status === 'completed' ? '已完成' : status === 'failed' ? '失败' :
    status ?? (kind === 'task' ? '任务通知' : '代理通知')
  return <View>
    <Pressable style={s.activityRow} accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => toggle(!open)}>
      <Icon name={status === 'completed' ? 'checkmark.circle' : status === 'failed' ? 'exclamationmark.circle' : 'info.circle'} size={14} color={colors.muted}/>
      <Text style={summary}>{label}</Text>
      <Text numberOfLines={1} style={[summary, { flex: 1 }]}>{note.summary}</Text>
      <Icon name={open ? 'chevron.down' : 'chevron.right'} size={11} color={colors.muted}/>
    </Pressable>
    {open && <>
      {!!outputFile && <Text selectable style={s.caption}>{outputFile}</Text>}
      <Text selectable style={summary}>{raw}</Text>
    </>}
  </View>
}

const summary = { fontSize: 12.5, lineHeight: 20, color: colors.muted }

function Steps({ steps, live }: { steps: ExternalStep[]; live?: boolean }) {
  return <View style={{ gap: 8 }}>
    {steps.map(({ title, status }, i) => <View key={i} style={s.row}>
      {live && status === 'in_progress' ? <ActivityIndicator size="small" color={colors.blue}/> :
        <Text style={{ width: 20, textAlign: 'center', color: status === 'done' ? colors.green : status === 'failed' ? colors.red : colors.muted }}>
          {{ done: '✓', failed: '×', pending: '○', in_progress: '○', skipped: '–' }[status]}
        </Text>}
      <Text style={[s.caption, { flex: 1, color: colors.ink }]}>{title}</Text>
    </View>)}
  </View>
}

function Progress({ live }: { live: ExternalLive }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const focus = live.focus || live.tools?.findLast(tool => tool.status === 'running')?.summary
  return <View style={[card, { padding: 12, gap: 9 }]}>
    {!!live.steps?.length && <>
      {live.steps.some(s => s.status === 'done' || s.status === 'failed') &&
        <Text style={summary}>{live.steps.filter(s => s.status === 'done').length}/{live.steps.length} 步骤</Text>}
      <Steps steps={live.steps} live/>
    </>}
    {!!focus && <Text style={s.response}>{focus}</Text>}
    <View style={s.row}><ActivityIndicator size="small" color={colors.blue}/>
      <Text style={[s.caption, { flex: 1 }]}>{live.phase === 'thinking' ? '思考中' : '处理中'}
        {live.startedAt != null && ' · ' + duration(Math.max(0, Math.floor((now - live.startedAt) / 1000)))}
        {!!live.backgroundTasks && ' · ' + live.backgroundTasks + ' 个后台任务运行中'}
      </Text>
    </View>
  </View>
}

function Execution({ meta }: { meta: ExternalMessageMeta }) {
  const { thinking, tools, durationMs, steps } = meta
  const [open, toggle] = useState(false)
  const parts: string[] = []
  if (durationMs != null) {
    const elapsed = durationMs >= 60000 ? Math.floor(durationMs / 60000) + 'm' : Math.floor(durationMs / 1000) + 's'
    parts.push('已处理 ' + elapsed)
  }
  if (tools && tools.length >= 2) parts.push(tools.length + ' 项操作')
  if (steps?.some(s => s.status === 'done' || s.status === 'failed')) parts.push(steps.filter(s => s.status === 'done').length + '/' + steps.length + ' 步骤')
  if (!thinking && !tools?.length && !steps?.length)
    return parts.length ? <Text style={summary}>{parts[0]}</Text> : null
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={4} onPress={() => toggle(!open)}>
      <Text style={summary} numberOfLines={1}>{parts.join(' · ') || '思考过程'} {open ? '⌄' : '›'}</Text>
    </Pressable>
    {open && <View style={[card, { padding: 12, gap: 8 }]}>
      {!!thinking && <Text selectable style={s.caption}>{thinking}</Text>}
      {tools?.map((tool, i) => <Text key={i} style={[s.caption, tool.status === 'failed' && { color: colors.red }]}>
        {{ running: '– ', done: '✓ ', failed: '× ' }[tool.status]}{tool.summary}
        {tool.durationMs != null && ' · ' + duration(Math.floor(tool.durationMs / 1000))}
      </Text>)}
      {!!steps?.length && <Steps steps={steps}/>}
    </View>}
  </View>
}

function Changes({ files }: { files: ExternalFileChange[] }) {
  const [open, toggle] = useState(false)
  const counts = (list: ExternalFileChange[]) => <>
    <Text style={{ color: colors.green }}> +{list.reduce((n, f) => n + f.additions, 0)}</Text>
    <Text style={{ color: colors.red }}> −{list.reduce((n, f) => n + f.deletions, 0)}</Text>
  </>
  return <View style={card}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => toggle(!open)}
      style={[s.row, { minHeight: 34, paddingHorizontal: 12 }]}>
      <Text style={[s.caption, { flex: 1, fontWeight: '500' }]}>{files.length} 个文件变更 {counts(files)}</Text>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} color={colors.muted} size={12}/>
    </Pressable>
    {open && <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 8 }}>
      {files.map(file => <View key={file.path} style={{ gap: 4 }}>
        <Text selectable style={s.caption}>{file.path.split('/').at(-1)} {counts([file])}</Text>
        {file.patch && <Text selectable style={[s.mono, { fontSize: 12 }]}>
          {file.patch.trimEnd().split('\n').slice(2).map((line, i) =>
            <Text key={i} style={{ backgroundColor: line.startsWith('+') ? colors.add : line.startsWith('-') ? colors.remove : undefined }}>
              {line + '\n'}
            </Text>)}
        </Text>}
      </View>)}
    </View>}
  </View>
}
