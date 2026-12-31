import { confirmDelete } from './delete'
import { useCallback, useEffect, useRef, useState, useMemo, useDeferredValue } from 'react'
import { Alert, Keyboard, Modal, ScrollView, useWindowDimensions, StyleSheet, Pressable, Text, TextInput, View, type GestureResponderEvent } from 'react-native'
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
import { Avatar } from './Avatar'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Receipt } from './Outgoing'
import { computerName } from './transport'
import { groupHits, activityLabel, canClassify, filters, homeSections, calendar, moveChat, sessionList, type ListChat, type ListView, type Section } from './session-list'

type GroupEntry = { group: Section, chat?: ListChat, snippets?:SearchHit[] }
type Entry = GroupEntry | { heading: string } | { hits: SearchHit[], title: string }
const headingStyle = { fontSize: 13, fontWeight: '600' as const, color: colors.muted, lineHeight: 19 }
const rowHeight = sizes.drawerRow

export type Scope={title:string,project?:string,group?:string,archived?:boolean,editing?:boolean,temporary?:boolean,discovered?:boolean}
type Props={
  client:Client, scope?:Scope, back?():void, go(id:string,turn?:string):void, create?(project?:string):void,
  pair?():void, remote?():void, path?:string, connection?():void
}

function Swipe({children,pinned,pin,move,archive,openRowRef}:{
  children:React.ReactNode,pinned:boolean,pin():void,move():void,archive():void,openRowRef:React.RefObject<(()=>void)|undefined>
}){
  const scroll=useRef<React.ComponentRef<typeof ScrollView>>(null)
  const {width}=useWindowDimensions()
  const close=useCallback(()=>scroll.current?.scrollTo({x:0,animated:true}),[])
  return <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} bounces={false}
    snapToOffsets={[0,192]} decelerationRate="fast" directionalLockEnabled nestedScrollEnabled keyboardShouldPersistTaps="handled"
    onScrollBeginDrag={()=>{
      if(openRowRef.current!==close)openRowRef.current?.()
      openRowRef.current=close
    }}>
    <View style={{width}}>{children}</View>
    {([[pinned?'取消置顶':'置顶',colors.pin,pin],['分类',colors.classify,move],['归档',colors.amber,archive]] as const).map(([label,color,press])=>
      <Pressable key={label} style={[s.tap,{backgroundColor:color,width:64}]} onPress={()=>{close();openRowRef.current=undefined;press()}}>
        <Text style={{fontSize:15,color:'white'}}>{label}</Text>
      </Pressable>)}
  </ScrollView>
}

export function ChatList({client,scope,back,go,create,pair,remote,path,connection}:Props){
  const openRowRef=useRef<(()=>void)|undefined>(undefined)
  const [sub,enter]=useState<Scope>()
  const [plus,showPlus]=useState(false)
  const [receipts,showReceipts]=useState(false)
  const unconfirmed=client.local.unconfirmed?.filter(id=>client.local.pending[id]) ?? []
  useEffect(()=>{if(!unconfirmed.length)showReceipts(false)},[unconfirmed.length])
  const safe=useSafeAreaInsets()
  const [search,setSearch]=useState('')
  const [searching,showSearch]=useState(false)
  const [menu, setMenu] = useState('')
  const [target, select] = useState('')
  const archived=!!scope?.archived
  const readOnly = client.device?.access === 'readOnly'
  const editing=!!scope?.editing
  const [filter,selectFilter]=useState<typeof filters[number]>('全部')
  const [drag, setDrag] = useState<{ id: string, to: string, after: boolean }>()
  const start = useRef(0)
  const [, tick] = useState(0)
  const { local } = client
  const summary=client.visibleSummary
  const teams=useMemo(()=>new Set(summary.sessions.filter(r=>r.parentSessionId && !r.continuation).map(r=>r.parentSessionId)),[summary])
  const { projects } = local.catalog
  const folders = local.folders ?? {}
  const chats = local.chats ?? {}
  const getTitle = (row: Session) => row.external && chats[row.session]?.name || row.title
  const getProvider = (row: Session) => routeName(local.catalog, row.execution?.routeId ?? row.provider)
  const query=useDeferredValue(search)
  const now = new Date()
  const minute=Math.floor(now.getTime()/60000)
  const { ids, name, groups, matching, view, sort, order } = useMemo(
    ()=>sessionList(local, summary, query, archived, now, filter,client.device?.access==='readOnly'),
    [local,summary,local.listView,client.device?.access,client.listRevision,projects,query,archived,minute,filter,local.folded])
  const { mode } = view
  const [anchor, setAnchor] = useState<Anchor>()
  const [form, setForm] = useState<{title:string, value:string, accept:(value:string)=>void}>()
  useEffect(() => {
    const timer = setInterval(() => tick(n => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [mode])
  const fullText = searching && client.online && client.enhanced && !editing
  const { hits, note, more, loadMore } = useLookup(client, fullText ? query : '')
  const list = useMemo(()=>{
  const list: Entry[] = []
  const bySession=groupHits(hits)
  const home=!searching && (!scope || !!scope.group)
  const sections=homeSections(groups,mode,home && local.autoCollapse!==false,home?now:undefined)
  const shown=scope?.group ? homeSections(sections.filter(g=>g.key===scope.group),mode,false) : sections
  for (const group of shown) {
    if (group.collapsed || !searching && !group.pinned && mode!=='none' && (!scope || editing))list.push({group})
    if (!group.collapsed) for (const chat of group.rows) {
      if(scope?.project && (chat.project!==scope.project || chat.row.discovered))continue
      if(scope?.discovered && !chat.row.discovered)continue
      if(scope?.temporary && !chat.row.temporary)continue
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
  },[groups, matching, searching, mode, fullText, hits, summary, scope,local.autoCollapse,client.listRevision])
  function setView(change: Partial<ListView>) {
    if (readOnly && change.order) return
    local.listView = { ...view, ...change }
    if (change.mode || change.sort || change.order)
      client.organize({ mode: change.mode, sort: change.sort, order: change.order })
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
  const row = summary.sessions.find(r => r.session === target)
  const selectedGroup = !searching && sort === 'manual' && !archived && groups.find(g => g.rows.some(c => c.row.session === target))
  const index = selectedGroup ? selectedGroup.rows.findIndex(c => c.row.session === target) : -1
  function render(entry: Entry, index:number) {
    if ('heading' in entry) return <Text accessibilityRole="header" style={[headingStyle, {
      paddingHorizontal:16, paddingVertical:4,
    }]}>{entry.heading}</Text>
    if ('hits' in entry) return <SearchHits key={query+'/'+entry.hits[0].sessionId} hits={entry.hits} title={entry.title}
      choose={hit=>go(hit.sessionId,hit.turnId)}/>
    const {group, chat} = entry
    const next=list[index+1]
    const divider=next && 'group' in next && next.group===group
    if(!chat && !group.collapsed)return <Text style={[s.caption,{paddingLeft:16,lineHeight:26}]}>{group.name} · {group.rows.length}</Text>
    const latest=chat ?? group.rows.reduce((a,b)=>a.at>=b.at?a:b)
    const {session,external}=latest.row
    const pinned=!!chats[session]?.pinned
    const title=chat?.title ?? group.name
    const subtitle=[!chat && latest.title,activityLabel(latest),chat && projects.find(p=>p.id===latest.row.projectId)?.name].filter(Boolean).join(' · ')
    const options = (event?:GestureResponderEvent) => {
      setAnchor(event ? anchorAt(event) : undefined)
      select(session)
      setMenu('聊天选项')
    }
    const changeable=chat && canClassify(chat.row) && !readOnly
    const content=<View style={[s.row,{gap:0,paddingLeft:16,backgroundColor:drag?.id===session?colors.active:group.pinned?colors.rail:colors.surface}]}>
      <Pressable accessibilityLabel={title+'，'+subtitle} style={[s.row,{flex:1,gap:12}]}
        onPress={()=>!chat ? enter({title,group:group.key}) : editing && changeable ? options() : go(session)}
        onLongPress={changeable?options:undefined} accessibilityActions={changeable?[{name:'showMenu',label:'聊天选项'}]:[]}
        onAccessibilityAction={changeable?()=>options():undefined}>
        <Avatar size={48} route={getProvider(latest.row)} group={!chat && group.key!=='external'} external={external}
          team={!!chat && !external && teams.has(session)}
          dot={chat?chat.waiting:group.rows.some(r=>r.waiting)}/>
        <View style={{flex:1,height:rowHeight,gap:4,justifyContent:'center',paddingRight:16,borderColor:colors.line,borderBottomWidth:divider ? .5 : 0}}>
          <View style={[s.row,{gap:6}]}>
            <Text numberOfLines={1} style={[s.text,{flexShrink:1,fontSize:16.5,lineHeight:23,fontWeight:'500'}]}>{title}</Text>
            <Text numberOfLines={1} style={s.badge}>
              {chat?external?'外部':getProvider(chat.row):group.rows.length+' 个会话'}
            </Text>
            <Text style={[s.time,{marginLeft:'auto',color:colors.dim}]}>{calendar(latest.at,now).stamp}</Text>
            {!chat && <Icon name="chevron.right" size={12} color={colors.muted}/>}
          </View>
          <Text style={{fontSize:13.5,lineHeight:19,color:colors.subtitle}} numberOfLines={1}>{subtitle}</Text>
        </View>
      </Pressable>
      {editing && changeable && group.rows.length>1 && grip(group,chat)}
      {drag?.to===session && drag.id!==session && <View style={{position:'absolute',left:0,right:0,height:2,backgroundColor:colors.accent,...(drag.after?{bottom:0}:{top:0})}}/>}
    </View>
    return <>
      {changeable && !editing && !archived ? <Swipe key={session} openRowRef={openRowRef} pinned={pinned} pin={()=>client.pin(session,!pinned)}
        move={()=>{select(session);setMenu('移动到分组')}} archive={()=>client.archive(session,true)}>{content}</Swipe>:content}
      {!!entry.snippets?.length && <SearchHits key={query+'/'+session} hits={entry.snippets} choose={hit=>go(hit.sessionId,hit.turnId)}/>}
    </>
  }
  return <View style={{flex:1}}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <Pressable accessibilityLabel={scope?'返回':'临时会话，用后即焚'} style={s.navButton} onPress={scope?back:()=>client.beginEphemeral()}>
        <Icon name={scope?'chevron.left':'ellipsis'}/>
      </Pressable>
      <Text numberOfLines={1} style={[s.navTitle,{flex:1}]}>{scope?.title ?? 'Clef'}</Text>
      {scope?<Pressable style={s.navButton} onPress={editing?back:scope.temporary?()=>create?.('clef:temporary'):undefined}>
        {editing?<Text style={s.kicker}>完成</Text>:scope.temporary?<Icon name="plus"/>:null}
      </Pressable>:<Pressable accessibilityLabel="添加" style={s.navButton} onPress={()=>showPlus(true)}><Icon name="plus.circle" size={23}/></Pressable>}
    </View>
    {!scope && <>
      <View style={[s.row,{gap:0}]}>
        <View style={{flex:1}}>
          <TextInput style={[s.search,{paddingLeft:33}]} value={search} onChangeText={setSearch}
            placeholderTextColor={colors.dim} placeholder={searching?'搜索':''} accessibilityLabel="搜索会话和消息" clearButtonMode="while-editing"
            autoCapitalize="none" autoCorrect={false} maxLength={512} onFocus={()=>showSearch(true)}/>
          <View pointerEvents="none" style={[s.searchHint,searching && {justifyContent:'flex-start'}]}>
            <Icon name="magnifyingglass" size={15} color={colors.dim} weight="regular"/>
            {!searching && <Text style={[s.text,{color:colors.dim}]}>搜索</Text>}
          </View>
        </View>
        {searching && <Pressable style={[s.tap,{marginRight:10}]} onPress={()=>{Keyboard.dismiss();setSearch('');selectFilter('全部');showSearch(false)}}>
          <Text style={[s.text,{color:colors.blue}]}>取消</Text>
        </Pressable>}
      </View>
      {searching?<View style={s.row}>{filters.map(value=><Pressable key={value} accessibilityRole="button"
        accessibilityState={{selected:value===filter}} style={[s.tap,s.drawerFilter,value===filter && {backgroundColor:colors.selection}]} onPress={()=>selectFilter(value)}>
        <Text style={[s.muted,value===filter && {color:colors.green,fontWeight:'600'}]}>{value}</Text>
      </Pressable>)}</View>:<>
        <View style={[s.row,{height:46,paddingHorizontal:20,gap:14,borderBottomWidth:.5,borderColor:colors.line}]}>
          <Pressable onPress={connection} style={[s.row,{flex:1,minHeight:44,gap:14}]}>
            <Icon name="desktopcomputer" size={18} color={colors.soft} weight="regular"/>
            <Text numberOfLines={1} style={[s.caption,{flex:1,fontSize:14,color:colors.soft}]}>{client.online && client.current?
              '已连接 '+computerName(client.current,client.computers)+' · '+path+' · '+(readOnly?'只读':'可控制'):
              client.connectionInfo[0]+(client.reconnecting?' · 自动重连中':'')}</Text>
          </Pressable>
          {client.canRetry && <Pressable style={s.tap} onPress={()=>client.retryNow()}><Text style={s.kicker}>重试</Text></Pressable>}
        </View>
        {unconfirmed.length>0 && <Pressable style={s.tap} onPress={()=>unconfirmed.length===1?client.checkReceipt(unconfirmed[0]):showReceipts(true)}>
          <Text style={s.kicker}>{unconfirmed.length===1 && client.checking(unconfirmed[0])?'正在核对…':unconfirmed.length+' 项操作未确认，点按核对'}</Text>
        </Pressable>}
      </>}
    </>}
    {receipts && unconfirmed.length>0 && <Sheet title="核对操作" close={()=>showReceipts(false)}>
      {unconfirmed.map(id=><Receipt key={id} client={client} id={id}/>)}
    </Sheet>}
    {plus && <Modal transparent animationType="fade" onRequestClose={()=>showPlus(false)}>
      <Pressable style={StyleSheet.absoluteFill} onPress={()=>showPlus(false)}/>
      <View style={{position:'absolute',top:safe.top+46,right:10,width:158,backgroundColor:'#4C4C4C',borderRadius:7}}>
        <View style={[s.tail,{width:12,height:12,top:-5,right:14,backgroundColor:'#4C4C4C'}]}/>
        {([['新建聊天','bubble.left',()=>create?.()],['扫一扫配对','viewfinder',pair],['控制电脑','desktopcomputer',remote]] as const).map(([name,icon,press],i)=>
          <Pressable key={name} style={[s.row,{height:51,paddingHorizontal:16,gap:12}]}
            onPress={()=>{showPlus(false);press?.()}}>
            {i>0 && <View style={[s.rowLine,{left:48,backgroundColor:'rgba(255,255,255,.14)'}]}/>}
            <Icon name={icon} color="white" weight="regular"/><Text style={[s.text,{color:'white'}]}>{name}</Text>
          </Pressable>)}
      </View>
    </Modal>}
    <FlashList refreshing={client.refreshing} onRefresh={()=>client.refreshList()} key={mode + '/' + sort + '/' + archived + '/' + searching} data={list} keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag" scrollEnabled={!drag} maintainVisibleContentPosition={{ disabled: true }}
      getItemType={entry => 'heading' in entry ? 'heading' : 'hits' in entry ? 'hit' : entry.chat ? 'chat' : 'header'}
      keyExtractor={entry => 'heading' in entry ? 'label/' + entry.heading : 'hits' in entry ?
        'hit/' + entry.hits[0].sessionId :
        entry.chat ? 'chat/' + entry.chat.row.session : 'header/' + entry.group.key}
      ListEmptyComponent={!note && !more ? <Text style={s.muted}>{searching ? '没有匹配结果' : '暂无聊天'}</Text> : null}
      ListFooterComponent={note ? <Text style={[s.caption, { paddingVertical: 8 }]}>{note}</Text> :
        more ? <Button quiet title="更多结果" onPress={loadMore}/> : null}
      renderItem={({ item,index }) => render(item,index)}/>
    {sub && <View style={[StyleSheet.absoluteFill,{backgroundColor:colors.page}]}><ChatList client={client} scope={sub} go={go} back={()=>enter(undefined)}/></View>}
    {!!menu && <Sheet title={form?.title ?? (menu==='移动到分组' && row?'移动「'+getTitle(row)+'」到分组':menu)} close={close}
      anchor={!form && menu==='聊天选项' && !readOnly ? anchor : undefined}
      back={form ? ()=>setForm(undefined) : menu==='移动到分组' ? ()=>setMenu('聊天选项') : undefined}
      disabled={form ? !form.value.trim() || readOnly : false}
      done={form ? ()=>{form.accept(form.value.trim()); setForm(undefined)} : undefined}>
      {form ? <View style={{gap:12,paddingBottom:16}}>
        <TextInput autoFocus selectTextOnFocus maxLength={80} style={s.input} value={form.value}
          placeholder="输入名称" onChangeText={value=>setForm({...form,value})}/>
        <Text style={s.caption}>名称会与电脑同步，工作目录保持不变。</Text>
      </View> : <>
      {menu === '聊天选项' && row && <>
        {readOnly ? <Text style={s.muted}>{getTitle(row)} · {getProvider(row)} · 设备只读</Text> : <>
        <MenuItem icon={chats[target]?.pinned ? 'pin.slash' : 'pin'} title={chats[target]?.pinned ? '取消置顶' : '置顶'} onPress={() => chat({ pinned: !chats[target]?.pinned })}/>
        <MenuItem icon="pencil" title="重命名" onPress={() => rename('重命名聊天', getTitle(row), value => {
          close()
          void client.tool({kind:'rename',session:row.session,title:value,external:row.external})
            .catch(e=>Alert.alert('重命名失败',e.message))
        })}/>
        <MenuItem icon="folder" title="移动到分组" onPress={() => setMenu('移动到分组')}/>
        {selectedGroup && index > 0 && <MenuItem icon="arrow.up" title="上移" onPress={() => { move(selectedGroup, target, selectedGroup.rows[index - 1].row.session); close() }}/>}
        {selectedGroup && index < selectedGroup.rows.length - 1 && <MenuItem icon="arrow.down" title="下移" onPress={() => { move(selectedGroup, target, selectedGroup.rows[index + 1].row.session); close() }}/>}
        <MenuBreak/><MenuItem icon="archivebox" title={archived ? '取消归档' : '归档聊天'} onPress={() => {client.archive(target,!archived);close()}}/>
        <MenuItem danger icon="trash" title="永久删除" onPress={()=>confirmDelete(client,row,close)}/>
        </>}
      </>}
      {menu === '移动到分组' && row && !readOnly && <>
        <Text style={s.muted}>同步调整会话分组，执行目录保持不变。</Text>
        <Option icon="arrow.counterclockwise" detail={name(row.projectId ?? 'other')} title="恢复原归属" onPress={()=>chat({folder:"clef:original"})}/>
        {ids.map(id => <Option key={id} icon="folder" title={name(id)} detail={id===(row.projectId ?? 'other')?'原归属':id.startsWith('local/')?'自定义分组':''}
          selected={id===(ids.includes(chats[target]?.folder ?? '')?chats[target].folder:row.projectId ?? 'other')} onPress={() => chat({ folder: id })}/>)}
        <Option title="＋ 新建分组并移入" onPress={()=>rename('新建分组','',value=>{
          const id='local/'+randomId()
          folder(id,{name:value})
          chat({folder:id})
        })}/>
      </>}
      </>}
    </Sheet>}
  </View>
}
