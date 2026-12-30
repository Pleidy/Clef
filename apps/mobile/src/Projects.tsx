import { confirmDelete } from './delete'
import { useEffect, useRef, useState, useMemo, useDeferredValue } from 'react'
import { ActivityIndicator, Alert, Pressable, Text, TextInput, View, type GestureResponderEvent } from 'react-native'
import { FlashList } from '@shopify/flash-list'
import type { SearchHit } from '@clef/contracts'
import { SearchHits } from './SearchHits'
import { useLookup } from './useLookup'
import type { Client } from './client'
import { routeName, type Session } from './tasks'
import { randomId } from './crypto'
import { colors, sizes } from './theme'
import { Button, Icon, s } from './ui'
import { Option, Sheet, MenuItem, MenuBreak, anchorAt, type Anchor } from './Sheet'
import { ViewOptions } from './DrawerMenu'
import { groupHits, activityLabel, filters, labels, stamp, moveChat, sessionList, type ListChat, type ListView, type Section } from './session-list'

type GroupEntry = { group: Section, chat?: ListChat, snippets?:SearchHit[] }
type Entry = GroupEntry | { heading: string } | { hits: SearchHit[], title: string }
const headingStyle = { fontSize: 13, fontWeight: '600' as const, color: colors.muted, lineHeight: 19 }
const rowHeight = sizes.drawerRow

export function Projects({ client, search, go, displayRequest }: { displayRequest:number, client: Client, search: string, go(id?: string, turn?: string): void }) {
  const [menu, setMenu] = useState('')
  const [target, select] = useState('')
  const [archived, archive] = useState<boolean>(false)
  const readOnly = client.device?.access === 'readOnly'
  const [editing, edit] = useState(false)
  const [filter,selectFilter]=useState<typeof filters[number]>('全部')
  const [drag, setDrag] = useState<{ id: string, to: string, after: boolean }>()
  const start = useRef(0)
  const [, tick] = useState(0)
  const { local, summary } = client
  const { projects } = local.catalog
  const folders = local.folders ?? {}
  const chats = local.chats ?? {}
  const getTitle = (row: Session) => row.external && chats[row.session]?.name || row.title
  const getProvider = (row: Session) => routeName(local.catalog, row.execution?.routeId ?? row.provider)
  const query=useDeferredValue(search)
  const now = new Date()
  const minute=Math.floor(now.getTime()/60000)
  const { ids, name, counts, groups, matching, view, sort, order, hidden, hint } = useMemo(
    ()=>sessionList(local, summary, query, archived, now, filter,client.device?.access==='readOnly'),
    [local,summary,local.listView,client.device?.access,client.listRevision,projects,query,archived,minute,filter,local.folded])
  const { mode } = view
  const [anchor, setAnchor] = useState<Anchor>()
  const [choice, choose] = useState(view)
  const [form, setForm] = useState<{title:string, value:string, accept:(value:string)=>void}>()
  const previousRequest = useRef(displayRequest)
  useEffect(()=>{
    if (previousRequest.current === displayRequest) return
    previousRequest.current = displayRequest
    choose(view)
    setMenu('会话显示')
  },[displayRequest, view])
  function applyDisplay() {
    if(choice.mode!==mode || choice.sort!==view.sort) {
      setView({mode:choice.mode, sort:choice.sort})
      edit(false)
    }
    close()
  }
  useEffect(() => {
    const timer = setInterval(() => tick(n => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [mode])
  const parents = new Map(summary.sessions.map(row => [row.session, row.parentSessionId]))
  let selected = client.selected
  const seen = new Set<string>()
  while (selected && parents.get(selected) && !seen.has(selected)) {
    seen.add(selected)
    selected = parents.get(selected)
  }
  const searching = !!query
  const pins = groups.find(g => g.pinned)
  const flat = mode === 'status' || mode === 'time' || mode === 'none'
  const fullText = searching && client.online && client.enhanced && !editing
  const { hits, note, more, loadMore } = useLookup(client, fullText ? query : '')
  const list = useMemo(()=>{
  const list: Entry[] = []
  const bySession=groupHits(hits)
  let firstGroup = true
  for (const group of groups) {
    if (!searching && !group.pinned) {
      if (firstGroup && !flat) list.push({ heading: labels[mode] })
      if (mode === 'none' && pins) list.push({ heading: '全部会话' })
      if (mode !== 'none') list.push({ group })
      firstGroup = false
    }
    if (!group.collapsed) for (const chat of group.rows) {
      const snippets=bySession.get(chat.row.session)?.filter(h=>h.source!=='title')
      list.push({ group, chat, snippets })
      bySession.delete(chat.row.session)
    }
  }
  if (fullText && hits.length) {
    const sessions = new Map(summary.sessions.map(row => [row.session, row]))
    let firstHit = true
    for (const [id,hits] of bySession) {
      const row = sessions.get(id)
      if (!row || row.continuation) continue
      let root = row
      const visited = new Set<string>()
      while (root.parentSessionId && !visited.has(root.session)) {
        visited.add(root.session)
        const parent = sessions.get(root.parentSessionId)
        if (!parent) break
        root = parent
      }
      const prefs = chats[root.session]
      if (!matching.has(root.session) || (!!prefs?.archived) !== archived) continue
      if (firstHit) list.push({ heading: '会话内容' })
      firstHit = false
      list.push({ hits, title: getTitle(row) })
    }
  }
  return list
  },[groups, matching, searching, flat, mode, pins, fullText, hits, summary, archived,client.listRevision])
  function setView(change: Partial<ListView>) {
    if (readOnly && change.order) return
    local.listView = { ...view, ...change }
    if (change.mode || change.sort || change.order)
      client.organize({ mode: change.mode, sort: change.sort, order: change.order })
    client.persist()
  }
  function fold(group: Section) {
    const next=new Set(local.folded)
    if(next.has(group.key))next.delete(group.key)
    else next.add(group.key)
    local.folded=[...next]
    client.persist()
  }
  function move(group: Section, id: string, to: string) {
    const next = moveChat(order, group.rows.map(c => c.row.session), id, to)
    if (next !== order) setView({ order: next })
  }
  function grip(group: Section, item: ListChat) {
    const id = item.row.session
    const index = group.rows.indexOf(item)
    const at = (offset: number) => group.rows[Math.max(0, Math.min(group.rows.length - 1, index + offset))].row.session
    const delta = (e: GestureResponderEvent) => Math.round((e.nativeEvent.pageY - start.current) / rowHeight)
    return <View style={s.drawerTap} accessible accessibilityLabel={'调整顺序，' + item.title} accessibilityRole="adjustable"
      accessibilityActions={[{ name: 'increment', label: '下移' }, { name: 'decrement', label: '上移' }]}
      onAccessibilityAction={e => move(group, id, at(e.nativeEvent.actionName === 'increment' ? 1 : -1))}
      onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
      onResponderGrant={e => { start.current = e.nativeEvent.pageY; setDrag({ id, to: id, after: false }) }}
      onResponderMove={e => {
        const offset = delta(e), to = at(offset)
        setDrag(last => last?.to === to ? last : { id, to, after: offset > 0 })
      }}
      onResponderRelease={e => { setDrag(undefined); move(group, id, at(delta(e))) }}
      onResponderTerminate={() => setDrag(undefined)}>
      <Icon name="line.3.horizontal" size={15} color={colors.muted}/>
    </View>
  }
  function save() {
    Object.assign(local, { folders, chats })
    client.persist()
  }
  const close = () => { setForm(undefined); setMenu('') }
  function folder(id: string, changes: typeof folders[string]) {
    client.organize({ folders: { [id]: changes } })
    folders[id] = { ...folders[id], ...changes }
    save()
  }
  function chat(changes: typeof chats[string]) {
    chats[target] = { ...chats[target], ...changes }
    client.organize({ chats: { [target]: changes } })
    save()
    close()
  }
  function rename(title: string, initial: string, accept: (value: string) => void) {
    setForm({title, value:initial, accept})
  }
  function reorder(offset: number) {
    const sorted = [...ids]
    const i = sorted.indexOf(target)
    sorted.splice(i, 1)
    sorted.splice(i + offset, 0, target)
    client.organize({folders:Object.fromEntries(sorted.map((id,order)=>[id,{order}]))})
    sorted.forEach((id, order) => { folders[id] = { ...folders[id], order } })
    save()
    setMenu('管理项目')
  }
  const row = summary.sessions.find(r => r.session === target)
  const selectedGroup = !searching && sort === 'manual' && !archived && groups.find(g => g.rows.some(c => c.row.session === target))
  const index = selectedGroup ? selectedGroup.rows.findIndex(c => c.row.session === target) : -1
  function render(entry: Entry) {
    if ('heading' in entry) return <Text accessibilityRole="header" style={[headingStyle, {
      marginTop: pins || entry.heading === '会话内容' ? 14 : 3, marginBottom: 4,
    }]}>{entry.heading}</Text>
    if ('hits' in entry) return <SearchHits key={query+'/'+entry.hits[0].sessionId} hits={entry.hits} title={entry.title}
      choose={hit=>go(hit.sessionId,hit.turnId)}/>
    const {group, chat} = entry
    const id = group.project
    if (!chat) return <View style={s.row}>
      <Pressable style={[s.row, { flex: 1, gap: 6, minHeight: 44 }]} accessibilityRole="button"
        accessibilityState={{ expanded: !group.collapsed }} onPress={() => fold(group)}>
        <View style={[s.row, { flexShrink: 1, gap: id ? 0 : 6 }]}>
          {!flat && <Icon name={id ? 'folder' : mode === 'repo' ? 'externaldrive' : 'desktopcomputer'} color={colors.soft} size={15}/>}
          <Text numberOfLines={1} style={[flat ? headingStyle : s.drawerLabel, { flexShrink: 1, fontWeight: '500', color: colors.soft }]}>{group.name}</Text>
        </View>
        {id && folders[id]?.pinned && <Icon name="pin.fill" size={11}/>}
        <Icon name={group.collapsed ? 'chevron.right' : 'chevron.down'} size={10} color={colors.muted}/>
      </Pressable>
      {!editing && id && projects.some(p => p.id === id) &&
        <Pressable accessibilityLabel={'在' + group.name + '新建聊天'} style={s.drawerTap} onPress={() => { client.project(id); go() }}>
          <Icon name="square.and.pencil" size={16}/></Pressable>}
    </View>
    const { session, external } = chat.row
    const subtitle=[projects.find(p=>p.id===chat.row.projectId)?.name ?? (chat.row.temporary?'临时工作区':'未关联项目'),
      getProvider(chat.row),activityLabel(chat)].filter(Boolean).join(' · ')
    const topLevel = searching || flat || group.pinned
    const options = (event?:GestureResponderEvent) => { if(chat.row.discovered)return; setAnchor(event ? anchorAt(event) : undefined); select(session); setMenu('聊天选项') }
    return <><View style={[s.row,s.chatRow,{paddingLeft:topLevel ? 0 : 18},
      selected === session && { backgroundColor: colors.selection }, drag?.id === session && { backgroundColor: colors.active }]}>
      {external && <View style={{ position: 'absolute', left: topLevel ? 0 : 5, width: 2.5, height: 16, borderRadius: 2, backgroundColor: colors.blue }}/>}
      <Pressable accessibilityLabel={chat.title + '，'+subtitle + (external ? '，外部主会话' : '') + (chat.waiting ? '，待处理' : chat.running ? '，进行中' : '')}
        style={[s.row, { flex: 1, minHeight: rowHeight, gap: 6, paddingLeft: topLevel ? 8 : 0, paddingRight:selected===session?0:8 }]} onPress={editing && !chat.row.discovered ? options : () => go(session)} onLongPress={chat.row.discovered?undefined:options} accessibilityHint={group.pinned ? '长按查看聊天选项' : undefined}
        accessibilityActions={chat.row.discovered?[]:[{ name: 'showMenu', label: '聊天选项' }]} onAccessibilityAction={()=>options()}>
        <View style={{flex:1,gap:2,paddingVertical:5}}>
          <Text style={[s.drawerTitle,selected===session && {fontWeight:'600',color:colors.blue}]} numberOfLines={1}>{chat.title}</Text>
          <Text style={s.drawerSubtitle} numberOfLines={2}>{subtitle}</Text>
        </View>
        {chat.running && !chat.waiting ? <ActivityIndicator color={colors.muted} size="small"/> :
        <Text numberOfLines={1} style={[s.time, chat.waiting && { fontWeight: '500', color: colors.blue }]}>
          {chat.waiting ? '待处理' : stamp(chat.at, now, mode === 'time' && !group.pinned)}
        </Text>}
      </Pressable>
      {chat.row.discovered ? null : editing && !searching && group.rows.length > 1 ? grip(group, chat) : selected !== session ? null :
        <Pressable accessibilityLabel={chat.title + '的聊天选项'} style={s.drawerTap} onPress={options}>
          <Icon name="ellipsis" size={15} color={colors.muted}/></Pressable>}
      {drag?.to === session && drag.id !== session && <View pointerEvents="none" style={{ position: 'absolute',
        left: 0, right: 0, height: 2, backgroundColor: colors.accent, ...(drag.after ? { bottom: 0 } : { top: 0 }) }}/>}
    </View>
    {!!entry.snippets?.length && <SearchHits key={query+'/'+session} hits={entry.snippets} choose={hit=>go(hit.sessionId,hit.turnId)}/>}
    </>
  }
  return <View style={{ flex: 1 }}>
    {(archived || editing) && <View style={s.row}>
      <Text style={[headingStyle, { flex: 1 }]}>{archived ? '已归档聊天' : '调整顺序'}</Text>
      <Pressable style={s.drawerTap} onPress={() => archived ? archive(false) : edit(false)}>
        <Text style={s.kicker}>{archived ? '返回' : '完成'}</Text>
      </Pressable>
    </View>}
    {!editing && <View style={s.row}>{filters.map(value=><Pressable key={value} accessibilityRole="button"
      accessibilityState={{selected:value===filter}} style={[s.tap,s.drawerFilter,value===filter && {backgroundColor:colors.selection}]} onPress={()=>selectFilter(value)}>
      <Text style={[s.muted,value===filter && {color:colors.blue,fontWeight:'600'}]}>{value}</Text>
    </Pressable>)}</View>}
    <FlashList refreshing={client.refreshing} onRefresh={()=>client.refreshList()} key={mode + '/' + sort + '/' + archived + '/' + searching} data={list} keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag" scrollEnabled={!drag} maintainVisibleContentPosition={{ disabled: true }}
      getItemType={entry => 'heading' in entry ? 'heading' : 'hits' in entry ? 'hit' : entry.chat ? 'chat' : 'header'}
      keyExtractor={entry => 'heading' in entry ? 'label/' + entry.heading : 'hits' in entry ?
        'hit/' + entry.hits[0].sessionId :
        entry.chat ? 'chat/' + entry.chat.row.session : 'header/' + entry.group.key}
      ListHeaderComponent={<>
        {!archived && !editing && (searching || !!pins || mode==='none') && <View style={[s.row, { minHeight: 38 }]}>
          <Text accessibilityRole="header" style={[headingStyle, { flex: 1 }]}>{searching ? '搜索结果' : pins ? '置顶' : '会话'}</Text>
        </View>}
        {!!hint && !searching && !!list.length && <Text style={[s.caption, { paddingVertical: 6 }]}>{hint}</Text>}
      </>}
      ListEmptyComponent={!note && !more ? <Text style={s.muted}>{searching ? '没有匹配结果' : '暂无聊天'}</Text> : null}
      ListFooterComponent={note ? <Text style={[s.caption, { paddingVertical: 8 }]}>{note}</Text> :
        more ? <Button quiet title="更多结果" onPress={loadMore}/> : null}
      renderItem={({ item }) => render(item)}/>
    {!!menu && <Sheet title={form?.title ?? menu} close={close}
      anchor={!form && menu==='聊天选项' && !readOnly ? anchor : undefined}
      back={form ? ()=>setForm(undefined) : menu==='项目选项' ? ()=>setMenu('管理项目') : menu==='移动到项目' ? ()=>setMenu('聊天选项') : undefined}
      disabled={form ? !form.value.trim() || readOnly : false}
      done={form ? ()=>{form.accept(form.value.trim()); setForm(undefined)} : menu==='会话显示' ? applyDisplay : undefined}>
      {form ? <View style={{gap:12,paddingBottom:16}}>
        <TextInput autoFocus selectTextOnFocus maxLength={80} style={s.input} value={form.value}
          placeholder="输入名称" onChangeText={value=>setForm({...form,value})}/>
        <Text style={s.caption}>名称会与电脑同步，工作目录保持不变。</Text>
      </View> : <>
      {menu === '会话显示' && <ViewOptions view={choice} setView={change => choose({...choice,...change})}
        edit={readOnly || searching || !!archived ? undefined : () => { applyDisplay(); edit(true) }}
        manage={() => { applyDisplay(); setMenu('管理项目') }}/>}
      {menu === '管理项目' && <>
        <Text style={s.muted}>{readOnly?'此设备仅可查看。分组和排序调整仅在本机临时生效。':'名称、置顶、归档、删除和分组与电脑同步。收起的分组会保留在这台手机上。'}</Text>
        {!readOnly && ids.map(id => <Option next key={id} icon="folder" title={name(id)} detail={(counts.get(id) ?? 0) + ' 个聊天'} onPress={() => { select(id); setMenu('项目选项') }}/>)}
        {!readOnly && <Button quiet title="＋ 添加项目分组" onPress={() => rename('添加项目分组', '', value => folder('local/' + randomId(), { name: value }))}/>}
        <Option title="已归档聊天" detail={String(hidden)} onPress={() => { archive(true); close() }}/>
        <Button title="完成" onPress={close}/>
      </>}
      {menu === '项目选项' && !readOnly && <>
        <Option title={folders[target]?.pinned ? '取消置顶' : '置顶'} onPress={() => { folder(target, { pinned: !folders[target]?.pinned }); setMenu('管理项目') }}/>
        <Option title="重命名" onPress={() => rename('重命名项目', name(target), value => { folder(target, { name: value }); setMenu('管理项目') })}/>
        {ids.indexOf(target) > 0 && <Option title="上移" onPress={() => reorder(-1)}/>}
        {ids.indexOf(target) < ids.length - 1 && <Option title="下移" onPress={() => reorder(1)}/>}
        {target.startsWith('local/') && <Option title="移除分组并恢复原归属" onPress={() => Alert.alert('移除项目分组？','组内聊天会恢复原归属，项目文件会保留。',[
          {text:'取消',style:'cancel'},{text:'移除分组',style:'destructive',onPress:()=>{
          client.organize({folders:{[target]:{removed:true}},chats:Object.fromEntries(Object.entries(chats).filter(([,v])=>v.folder===target).map(([id])=>[id,{folder:'clef:original'}]))})
          delete folders[target]
          for (const entry of Object.values(chats)) if (entry.folder === target) delete entry.folder
          save()
          setMenu('管理项目')
        }}])}/>}
      </>}
      {menu === '聊天选项' && row && <>
        {readOnly ? <Text style={s.muted}>{getTitle(row)} · {getProvider(row)} · 设备只读</Text> : <>
        <MenuItem icon={chats[target]?.pinned ? 'pin.slash' : 'pin'} title={chats[target]?.pinned ? '取消置顶' : '置顶'} onPress={() => chat({ pinned: !chats[target]?.pinned })}/>
        <MenuItem icon="pencil" title="重命名" onPress={() => rename('重命名聊天', getTitle(row), value => {
          close()
          void client.tool({kind:'rename',session:row.session,title:value,external:row.external})
            .catch(e=>Alert.alert('重命名失败',e.message))
        })}/>
        <MenuItem icon="folder" title="移动到项目" onPress={() => setMenu('移动到项目')}/>
        {selectedGroup && index > 0 && <MenuItem icon="arrow.up" title="上移" onPress={() => { move(selectedGroup, target, selectedGroup.rows[index - 1].row.session); close() }}/>}
        {selectedGroup && index < selectedGroup.rows.length - 1 && <MenuItem icon="arrow.down" title="下移" onPress={() => { move(selectedGroup, target, selectedGroup.rows[index + 1].row.session); close() }}/>}
        <MenuBreak/><MenuItem icon="archivebox" title={archived ? '取消归档' : '归档聊天'} onPress={() => {client.archive(target,!archived);close()}}/>
        <MenuItem danger icon="trash" title="永久删除" onPress={()=>confirmDelete(client,row,close)}/>
        </>}
      </>}
      {menu === '移动到项目' && !readOnly && <>
        <Text style={s.muted}>同步调整会话分组，执行目录保持不变。</Text>
        <Option title="恢复原归属" onPress={()=>chat({folder:"clef:original"})}/>
        {ids.map(id => <Option key={id} title={name(id)} onPress={() => chat({ folder: id })}/>)}
      </>}
      </>}
    </Sheet>}
  </View>
}
