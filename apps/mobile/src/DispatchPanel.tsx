import { Acknowledgement } from './Acknowledgement'
import { useDismissal, easeLayout } from './Motion'
import { useEffect, useRef, useState } from 'react'
import { useWindowDimensions, FlatList, KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Client } from './client'
import { Response } from './Markdown'
import { Prompt } from './MessageTools'
import { Reader, useDisclosure } from './Reader'
import { Attachments, ReplyFooter } from './Activity'
import { current, elapsed, filters, filterTasks, compactTokens, type Dispatch, type TaskList } from './dispatch'
import { colors } from './theme'
import { Button, Icon, s } from './ui'

const blue = colors.blue
function useTime(running: boolean) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    set(Date.now())
    const timer = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return now
}
function Clock({task}:{task:Dispatch}){
  const now=useTime(current(task))
  return <Text style={[s.caption,{fontVariant:['tabular-nums']}]}>{elapsed(task,now)}</Text>
}
function State({ task }: { task: Dispatch }) {
  const state = task.state
  const color = state === '待处理' ? colors.amber : state === '进行中' ? blue : state === '已完成' ? colors.green : colors.red
  return <View style={[s.row, { gap: 4 }]}>
    <Icon name={state === '进行中' ? 'circle.dotted' : state === '已完成' ? 'checkmark.circle' : 'exclamationmark.circle'} color={color} size={14}/>
    <Text style={[s.caption, { color, fontWeight: '500' }]}>{state}</Text>
  </View>
}

export function DispatchButton({ tasks, open }: { tasks: Dispatch[], open(): void }) {
  const running = tasks.filter(t => t.state === '进行中').length
  const waiting = tasks.filter(t => t.state === '待处理').length
  if (!tasks.length) return null
  const badge = waiting || running
  return <Pressable accessibilityLabel={'子会话，' + waiting + ' 个待处理，' + running + ' 个进行中'} style={s.tap} onPress={open}>
    <Icon name="arrow.triangle.branch" size={21}/>
    {badge > 0 && <View style={{ position: 'absolute', right: -1, top: 0, minWidth: 17, height: 17, borderRadius: 10,
      backgroundColor: waiting ? colors.amber : blue, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: colors.surface, fontSize: 11, fontWeight: '600' }}>{badge > 99 ? '99+' : badge}</Text>
    </View>}
  </Pressable>
}

function Expand({ title, details }: { title: string, details: string[] }) {
  const [open, toggle] = useDisclosure()
  return <View style={{ gap: 6 }}>
    <Pressable style={s.activityRow} hitSlop={{ top: 7, bottom: 7 }} onPress={toggle}>
      <Icon name="list.bullet" color={colors.muted} size={15}/>
      <Text style={s.muted}>{title}</Text>
      <Icon name={open ? 'chevron.down' : 'chevron.right'} size={11} color={colors.muted}/>
    </Pressable>
    {open && details.map((line, i) => <Text selectable style={[s.muted, { paddingLeft: 20 }]} key={i}>{line}</Text>)}
  </View>
}
export function NativeChat({ task, parent, back, close, client }: { client: Client, task: Dispatch, parent: string, back(): void, close(): void }) {
  const now = useTime(current(task))
  const { info, lines: messages, activity } = task.native!
  const lines: NonNullable<typeof info.line>[] = []
  const grouped = new Map<string, NonNullable<typeof info.line>>()
  for (const line of messages.values()) {
    const id = line.id.replace(/\/\d+$/, '')
    const previous = grouped.get(id)
    if (previous && previous.kind === line.kind) previous.text += line.text
    else {
      const entry = { ...line }
      grouped.set(id, entry)
      lines.push(entry)
    }
  }
  const latest = lines.at(-1)
  useEffect(() => {
    if (!client.subscribed(info.subscriptionId)) return
    const id = requestAnimationFrame(()=>client.requestChildAssets(info))
    return () => cancelAnimationFrame(id)
  }, [client, info.subscriptionId, info.turnId, info.childId, info.state, latest?.id, latest?.text])
  const prompt = lines[0]?.kind === 'prompt' ? lines.shift()?.text : task.title
  const blocks: { key: string, kind: typeof lines[number]['kind'], values: string[] }[] = []
  for (const line of lines) {
    const last = blocks.at(-1)
    if (last && last.kind === line.kind && (line.kind === 'summary' || line.kind === 'step')) last.values.push(line.text)
    else blocks.push({ key: line.id, kind: line.kind, values: [line.text] })
  }
  return <SafeAreaView style={s.root}>
    <View style={[s.top, { paddingHorizontal: 9 }]}>
      <Pressable accessibilityLabel="返回子会话" onPress={back} style={s.tap}><Icon name="chevron.left" size={21}/></Pressable>
      <Pressable style={{ flex: 1, alignItems: 'center' }} onPress={close}>
        <Text numberOfLines={1} style={s.title}>{task.title}</Text>
        <Text numberOfLines={1} style={s.caption}>{parent} · 子会话</Text>
      </Pressable>
      <Pressable accessibilityLabel="关闭子会话" onPress={close} style={s.tap}><Icon name="xmark" size={17}/></Pressable>
    </View>
    <Reader position={task.native!.position} latest={[latest?.id, latest?.text.length].join('/')}>
      <View style={{ gap: 5 }}><Text style={[s.caption, { alignSelf: 'flex-end' }]}>主会话派发</Text>
        {!!prompt && <Prompt text={prompt}/>}</View>
      <View style={[s.row, { gap: 7 }]}>{task.state !== '已完成' && <State task={task}/>}<Text style={[s.caption, { flexShrink: 1 }]}>{elapsed(task, now)} · {[task.route, task.model, task.effort, compactTokens(task.tokens)].filter(Boolean).join(' · ')}</Text></View>
      {blocks.map(({ key, kind, values }) => kind === 'text' ? <Response key={key} text={values.join('')}/> :
        kind === 'prompt' ? <Prompt key={key} text={values.join('')}/> :
        <Expand key={key} title={kind === 'summary' ? '思考摘要' : values.length + ' 项操作'} details={values}/>)}
      <Attachments client={client} activity={activity} body={blocks.filter(b=>b.kind==='text').flatMap(b=>b.values).join('\n')}/>
      {task.state === '已完成' && <ReplyFooter endedAt={task.endedAt}
        text={blocks.slice(blocks.findLastIndex(b => b.kind === 'prompt') + 1).filter(b => b.kind === 'text').map(b => b.values.join('')).join('\n\n')}/>}
      {current(task) && <Text style={s.muted}>正在执行…</Text>}
    </Reader>
    <View style={{ paddingHorizontal: 20, paddingBottom: 9, gap: 10 }}>
      <Text style={[s.caption, { textAlign: 'center' }]}>{current(task) ? '原生子会话由主会话控制' : '原生子会话已结束，可回看记录'}</Text>
      <Acknowledgement client={client} id={task.noteId}/>
      <Button title="回到主会话" icon="bubble.left" quiet onPress={close}/>
    </View>
  </SafeAreaView>
}

export function DispatchPanel({ client, tasks, title, initial, close, enter, more, load, delegate }: {
  delegate?:()=>void
  client: Client, tasks: Dispatch[], title: string, initial: TaskList, close(): void, enter(id: string, list: TaskList): void, more: boolean, load(): void
}) {
  const {modal,dismiss}=useDismissal()
  const {height} = useWindowDimensions()
  const [detail, showDetail] = useState('')
  const [list, update] = useState(initial)
  const [key, select] = useState('')
  const task = tasks.find(t => t.key === key)
  const offset = useRef(initial.offset)
  const bottom = useSafeAreaInsets().bottom
  const now = Date.now()
  const results = filterTasks(tasks, list)
  const rows: (Dispatch | { key: string; heading: typeof filters[number]; count: number })[] = []
  const expanded = list.expanded || !!list.query.trim()
  for (const heading of filters) {
    const group = results.filter(t => t.state === heading)
    if (!group.length) continue
    rows.push({ key: heading, heading, count: group.length })
    if (heading !== '已完成' || expanded) rows.push(...group)
  }
  const panelHeight = Math.min(height*.86, Math.max(210, Math.max(bottom,18)+76+(delegate?62:0)+(more?54:0)+
    rows.reduce((total,row)=>total+('heading' in row?38:row.key===detail?125:55),0)))
  const reset = (patch: Partial<TaskList>) => {
    offset.current = 0
    update({ ...list, ...patch })
  }
  const back = () => select('')
  return <Modal {...modal} transparent animationType="slide" onRequestClose={task ? back : close}>
    {task ? <NativeChat client={client} task={task} parent={title} close={close} back={back}/> :
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable accessibilityLabel="收起子会话" onPress={close} style={{ position: 'absolute', inset: 0, backgroundColor: '#0b112041' }}/>
        <View style={{ backgroundColor: colors.surface, height: list.searching ? '86%' : panelHeight, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: Math.max(bottom, 18) }}>
          <View style={{ alignSelf: 'center', backgroundColor: colors.line, width: 37, height: 5, borderRadius: 6, marginTop: 9 }}/>
          <View style={[s.row, { height: 56, paddingLeft: 20, paddingRight: 11, gap: 2 }]}>
            {list.searching ? <>
              <TextInput autoFocus autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" style={[s.input, { flex: 1, paddingVertical: 9 }]}
                placeholder="搜索任务、执行端或模型" value={list.query} onChangeText={query => reset({ query })}/>
              <Pressable onPress={() => reset({ searching: false, query: '' })} style={s.tap}><Text style={s.text}>取消</Text></Pressable>
            </> : <>
              <Text style={[s.title, { flex: 1, fontSize: 21 }]}>子会话</Text>
              <Pressable style={s.tap} accessibilityLabel="搜索子会话" onPress={() => update({ ...list, searching: true })}><Icon name="magnifyingglass"/></Pressable>
              <Pressable style={s.tap} accessibilityLabel="关闭" onPress={close}><View style={[s.circle, { width: 32, height: 32 }]}><Icon name="xmark" size={14}/></View></Pressable>
            </>}
          </View>
          <FlatList key={list.query} data={rows} extraData={{now,detail}} contentContainerStyle={{ paddingHorizontal: 20 }}
            keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" keyExtractor={row => row.key}
            contentOffset={{ x: 0, y: offset.current }}
            onScroll={e => { offset.current = Math.max(0, e.nativeEvent.contentOffset.y) }} scrollEventThrottle={60}
            ListEmptyComponent={<Text style={[s.muted, { textAlign: 'center', marginTop: 60 }]}>{list.query ? '没有匹配的子会话' : '暂无子会话'}</Text>}
            ListFooterComponent={more ? <Button quiet title="加载更多记录" onPress={load}/> : undefined}
            renderItem={({ item }) => 'heading' in item ?
              <Pressable disabled={item.heading !== '已完成' || !!list.query.trim()} style={[s.row, { height: 38, gap: 6 }]}
                accessibilityState={item.heading === '已完成' ? { expanded } : {}}
                onPress={() => {easeLayout();update({ ...list, expanded: !expanded })}}>
                <Text style={[s.caption, { color: item.heading === '待处理' ? colors.amber : item.heading === '进行中' ? blue : item.heading === '失败' ? colors.red : colors.muted }]}>{item.heading}</Text>
                <Text style={s.caption}>{item.count}</Text>
                {item.heading === '已完成' && <Icon name={expanded ? 'chevron.down' : 'chevron.right'} size={11}/>}
              </Pressable> :
              <View><Pressable style={[s.row, { minHeight: 52, paddingVertical: 5, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line }]}
                onLongPress={()=>showDetail(old=>old===item.key?'':item.key)}
                accessibilityHint="点按打开，长按切换详细用量"
                accessibilityLabel={[item.title, item.issue, item.route, item.model, item.effort, elapsed(item, now), item.tokens == null ? '未提供用量' : item.tokens + ' tokens'].filter(Boolean).join('，')}
                onPress={() => item.session ? enter(item.session.session, { ...list, offset: offset.current }) : select(item.key)}>
                <View style={[s.col, { gap: 2, flex: 1 }]}>
                  <Text numberOfLines={detail===item.key?undefined:1} style={[s.text, { fontSize: 15, fontWeight: '400' }]}>{item.title}{item.issue && ' · ' + item.issue}</Text>
                  <Text numberOfLines={detail===item.key?undefined:1} style={[s.caption, { fontSize: 12 }]}>{[item.route, item.model, item.effort].filter(Boolean).join(' · ')}</Text>
                  {detail===item.key&&<Text selectable style={s.caption}>{item.tokens==null?'未提供用量':item.tokens.toLocaleString()+' tokens'}</Text>}
                </View>
                <View style={{ alignItems: 'flex-end', gap: 3 }}>
                  <Clock task={item}/>
                  <Text style={[s.caption, { fontSize: 12, fontVariant: ['tabular-nums'] }]}>{compactTokens(item.tokens)}</Text>
                </View>
              </Pressable>
              {(item.state === '失败' || item.state === '待处理') && <Acknowledgement client={client} id={item.noteId}/>}</View>}/>
          {delegate&&!list.searching&&<View style={{marginHorizontal:18,paddingTop:8}}><Button quiet title="派发子会话" icon="plus" onPress={()=>dismiss(delegate)}/></View>}
        </View>
      </KeyboardAvoidingView>}
  </Modal>
}
