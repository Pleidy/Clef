import { haptic } from './haptic'
import type { Direct } from './direct'
import { deleteDirect } from './DirectChat'
import { confirmDelete } from './delete'
import { useCallback, useEffect, useRef, useState, useMemo, useDeferredValue, type ReactNode } from 'react'
import { ActivityIndicator, Alert, Keyboard, PanResponder, ScrollView, useWindowDimensions, StyleSheet, Pressable, Text, TextInput, View, type GestureResponderEvent } from 'react-native'
import { FlashList } from '@shopify/flash-list'
import type { SearchHit } from '@clef/contracts'
import { SearchHits } from './SearchHits'
import { useLookup } from './useLookup'
import type { Client } from './client'
import { routeName, type Session } from './tasks'
import { colors, sizes } from './theme'
import { Button, EmptyState, Icon, s } from './ui'
import { Option, Sheet, MenuItem, anchorAt, type Anchor } from './Sheet'
import { Avatar } from './Avatar'
import { Receipt } from './Outgoing'
import { computerName } from './transport'
import { groupHits, activityLabel, canClassify, isExternal, isTemporary, filters, homeSections, calendar, moveChat, sessionList, type ListChat, type ListView, type Section } from './session-list'

type GroupEntry = { group: Section, chat?: ListChat, snippets?:SearchHit[] }
type Entry = GroupEntry | { heading: string } | { hits: SearchHit[], title: string }
const headingStyle = { fontSize: 13, fontWeight: '600' as const, color: colors.muted, lineHeight: 19 }
const rowHeight = sizes.drawerRow

export type Scope={title:string,project?:string,group?:string,archived?:boolean,editing?:boolean,temporary?:boolean,external?:boolean}
type Props={
  header?:ReactNode, client:Client, scope?:Scope, back?():void, go(id:string,turn?:string):void, create?(project?:string):void,
  direct:Direct, pending?:number,todo?():void,ephemeral?():void, connection?():void
}

function Swipe({children,pinned,pin,move,archive,openRowRef}:{
  children:React.ReactNode,pinned:boolean,pin():void,move?():void,archive():void,openRowRef:React.RefObject<(()=>void)|undefined>
}){
  const scroll=useRef<React.ComponentRef<typeof ScrollView>>(null)
  const {width}=useWindowDimensions()
  const close=useCallback(()=>scroll.current?.scrollTo({x:0,animated:true}),[])
  useEffect(()=>()=>{if(openRowRef.current===close)openRowRef.current=undefined},[close,openRowRef])
  return <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} bounces={false}
    snapToOffsets={[0,move?192:128]} decelerationRate="fast" directionalLockEnabled nestedScrollEnabled keyboardShouldPersistTaps="handled"
    onScrollBeginDrag={()=>{
      if(openRowRef.current!==close)openRowRef.current?.()
    }} onScrollEndDrag={({nativeEvent:e})=>{
      if((e.targetContentOffset?.x ?? e.contentOffset.x)>0)openRowRef.current=close
      else if(openRowRef.current===close)openRowRef.current=undefined
    }} onMomentumScrollEnd={({nativeEvent:e})=>{
      if(e.contentOffset.x===0 && openRowRef.current===close)openRowRef.current=undefined
    }}>
    <View style={{width}}>{children}</View>
    {([[pinned?'取消置顶':'置顶',colors.pin,pin],['分类',colors.classify,move],['归档',colors.amber,archive]] as const).map(([label,color,press])=>press &&
      <Pressable key={label} style={[s.tap,{backgroundColor:color,width:64}]} onPress={()=>{close();openRowRef.current=undefined;press()}}>
        <Text style={{fontSize:15,color:'white'}}>{label}</Text>
      </Pressable>)}
  </ScrollView>
}

export function ChatList({client,direct,header,scope,back,go,create,connection,pending=0,todo,ephemeral}:Props){
  const openRowRef=useRef<(()=>void)|undefined>(undefined)
  const [sub,enter]=useState<Scope>()
  const [receipts,showReceipts]=useState(false)
  const unconfirmed=client.local.unconfirmed?.filter(id=>client.local.pending[id]) ?? []
  useEffect(()=>{if(!unconfirmed.length)showReceipts(false)},[unconfirmed.length])
  const [search,setSearch]=useState('')
  const [searching,showSearch]=useState(false)
  const edge=useMemo(()=>{
    let x0=0, opened:(()=>void)|undefined
    return PanResponder.create({
      onStartShouldSetPanResponderCapture:e=>{
        x0=e.nativeEvent.pageX
        opened=openRowRef.current
        return false
      },
      onMoveShouldSetPanResponderCapture:(_,g)=>x0<36 && g.dx>48 && g.dx>Math.abs(g.dy)*1.6,
      onPanResponderRelease:()=>{
        if(opened){opened();openRowRef.current=undefined}
        else ephemeral?.()
      },
    })
  },[ephemeral])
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
  const { projects } = local.catalog
  const chats = local.chats ?? {}
  const getTitle = (row: Session) => row.external && chats[row.session]?.name || row.title
  const getProvider = (row: Session) => routeName(local.catalog, row.execution?.routeId ?? row.provider)
  const query=useDeferredValue(search)
  const now = new Date()
  const minute=Math.floor(now.getTime()/60000)
  const { ids, name, counts, groups, matching, view, sort, order } = useMemo(
    ()=>sessionList(local, summary, query, archived, now, filter,client.device?.access==='readOnly',editing?undefined:direct),
    [local,summary,local.listView,client.device?.access,client.listRevision,projects,query,archived,minute,filter,local.folded,direct.chats,direct.models,editing])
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
    if (group.collapsed || group.name && !searching && !group.pinned && mode!=='none' && (!scope || editing))list.push({group})
    if (!group.collapsed) for (const chat of group.rows) {
      if(scope?.project && (chat.project!==scope.project || chat.row.discovered))continue
      if(scope?.external && !isExternal(chat.row))continue
      if(scope?.temporary && !isTemporary(chat))continue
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
  const close = () => { setForm(undefined); setMenu('') }
  function chat(changes: typeof chats[string]) {
    chats[target] = { ...chats[target], ...changes }
    local.chats=chats
    client.organize({ chats: { [target]: changes } })
    close()
  }
  function rename(title: string, initial: string, accept: (value: string) => void) {
    setForm({title, value:initial, accept})
  }
  const row = summary.sessions.find(r => r.session === target)
  const manualGroup = !searching && sort === 'manual' && !archived && groups.find(g => g.rows.some(c => c.row.session === target))
  const selectedGroup=manualGroup && {...manualGroup,rows:manualGroup.rows.filter(c=>!c.direct)}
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
    const {session}=latest.row
    const external=isExternal(latest.row)
    const phone=chat?.direct
    const badge=!chat ? group.rows.length+' 个会话' : phone ? phone.model : external ? undefined : getProvider(chat.row)
    const idle=!chat && group.key==='idle'
    const pinned=phone?.pinned ?? !!chats[session]?.pinned
    const title=chat?.title ?? group.name
    const running=chat?chat.running:group.rows.some(r=>r.running)
    const activity=activityLabel(latest)
    const status=/^(运行中|进行中|已完成|已结束)$/.test(activity)?undefined:activity
    const model=latest.row.execution?.model
    const summaryText=latest.direct?.preview || status
    const subtitle=(!chat ? [latest.title,summaryText ?? model] :
      [summaryText,projects.find(p=>p.id===chat.row.projectId)?.name,!external && !phone && model]).filter(Boolean).join(' · ')
    const options = (event?:GestureResponderEvent) => {
      if(event)haptic('light')
      if(phone)return deleteDirect(direct,phone)
      if(event){
        const point=anchorAt(event)
        const before=point.y-event.nativeEvent.locationY
        setAnchor({...point,before,after:before+rowHeight})
      } else setAnchor(undefined)
      select(session)
      setMenu('聊天选项')
    }
    const changeable=!!phone || !!chat && canClassify(chat.row) && !readOnly
    const content=<View style={[s.row,{gap:0,paddingLeft:16,backgroundColor:drag?.id===session?colors.active:idle?colors.idleRow:group.pinned?colors.rail:colors.surface}]}>
      <Pressable accessibilityLabel={title+'，'+subtitle} style={[s.row,{flex:1,gap:12}]}
        onPress={()=>!chat ? enter({title,group:group.key,project:group.project}) : phone ? direct.open(phone,chat.match) : editing && changeable ? options() : go(session)}
        onLongPress={changeable?options:undefined} accessibilityActions={changeable?[{name:'showMenu',label:'聊天选项'}]:[]}
        onAccessibilityAction={changeable?()=>options():undefined}>
        {idle?<View style={{width:48,height:48,borderRadius:6,alignItems:'center',justifyContent:'center',backgroundColor:colors.disabled}}>
          <Icon name="tray" color={colors.blue} size={24} weight="regular"/>
        </View>:<Avatar size={48} route={chat && external ? chat.row.provider : undefined}
          dot={chat?chat.waiting:group.rows.some(r=>r.waiting)}/>}
        <View style={{flex:1,height:rowHeight,gap:4,justifyContent:'center',paddingRight:16,borderColor:colors.line,borderBottomWidth:divider ? .5 : 0}}>
          <View style={[s.row,{gap:6}]}>
            <Text numberOfLines={1} style={[s.text,{flexShrink:1,fontSize:16.5,lineHeight:23,fontWeight:'500'}]}>{title}</Text>
            {idle?<Text style={[s.caption,{marginLeft:'auto'}]}>{group.rows.length} 个会话</Text>:<>
            {!!badge && <Text numberOfLines={1} style={[s.badge,{flexShrink:1}]}>{badge}</Text>}
            <Text style={[s.time,{marginLeft:'auto',color:colors.dim}]}>{calendar(latest.at,now).stamp}</Text></>}
            {!chat && <Icon name="chevron.right" size={12} color={colors.muted}/>}
          </View>
          <View style={[s.row,{gap:5,height:19}]}>
            {running && <ActivityIndicator accessibilityLabel="运行中" size="small" color={colors.green} style={{width:16,transform:[{scale:.75}]}}/>}
            <Text style={{flex:1,fontSize:13.5,lineHeight:19,color:colors.subtitle}} numberOfLines={1}>{subtitle}</Text>
          </View>
        </View>
      </Pressable>
      {editing && chat && changeable && group.rows.length>1 && grip(group,chat)}
      {drag?.to===session && drag.id!==session && <View style={{position:'absolute',left:0,right:0,height:2,backgroundColor:colors.accent,...(drag.after?{bottom:0}:{top:0})}}/>}
    </View>
    return <>
      {changeable && !editing && !archived ? <Swipe key={session} openRowRef={openRowRef} pinned={pinned} pin={()=>{if(phone){phone.pinned=!pinned;direct.save(phone)}else client.pin(session,!pinned)}}
        move={phone?undefined:()=>{select(session);setMenu('移动到分组')}}
        archive={()=>{if(phone){phone.archived=true;direct.save(phone)}else client.archive(session,true)}}>{content}</Swipe>:content}
      {!!entry.snippets?.length && <SearchHits key={query+'/'+session} hits={entry.snippets} choose={hit=>go(hit.sessionId,hit.turnId)}/>}
    </>
  }
  const project=projects.find(p=>p.id===scope?.project)
  return <View style={{flex:1}} {...(!scope && !sub && !searching?edge.panHandlers:{})}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <View style={{width:scope?44:88}}>
        <Pressable accessibilityLabel={scope?'返回':'临时会话'} style={s.navButton} onPress={scope?back:ephemeral}>
          <Icon name={scope?'chevron.left':'ellipsis'}/>
        </Pressable>
      </View>
      <Text numberOfLines={1} style={[s.navTitle,{flex:1}]}>{scope?.title ?? 'Clef'}</Text>
      <View style={{flexDirection:'row',width:scope?44:88}}>
        {!scope && <Pressable accessibilityLabel={'待办，'+pending+'项'} style={s.navButton} onPress={todo}>
          <Icon name="checkmark.square" size={21} weight="regular"/>
          {pending>0 && <Text style={{position:'absolute',top:3,right:1,color:'white',fontSize:11,fontWeight:'600',height:17,
            textAlign:'center',lineHeight:17,minWidth:17,paddingHorizontal:4,borderRadius:9,overflow:'hidden',backgroundColor:colors.red}}>{pending}</Text>}
        </Pressable>}
        {editing?<Pressable style={s.navButton} onPress={back}><Text style={s.kicker}>完成</Text></Pressable>:
          !archived && <Pressable accessibilityLabel="新建聊天" style={s.navButton}
            onPress={()=>create?.(scope?.temporary?'clef:temporary':project?.id)}><Icon name="plus.circle" size={23}/></Pressable>}
      </View>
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
              '已连接 '+computerName(client.current,client.computers):
              !client.current?'未配对电脑 · 去配对':client.connectionInfo[0]+(client.reconnecting?' · 自动重连中':'')}</Text>
          </Pressable>
          {client.current && client.canRetry && <Pressable style={s.tap} onPress={()=>client.retryNow()}><Text style={s.kicker}>重试</Text></Pressable>}
        </View>
        {unconfirmed.length>0 && <Pressable style={s.tap} onPress={()=>unconfirmed.length===1?client.checkReceipt(unconfirmed[0]):showReceipts(true)}>
          <Text style={s.kicker}>{unconfirmed.length===1 && client.checking(unconfirmed[0])?'正在核对…':unconfirmed.length+' 项操作未确认，点按核对'}</Text>
        </Pressable>}
      </>}
    </>}
    {receipts && unconfirmed.length>0 && <Sheet title="核对操作" close={()=>showReceipts(false)}>
      {unconfirmed.map(id=><Receipt key={id} client={client} id={id}/>)}
    </Sheet>}
    {header}
    <FlashList refreshing={client.refreshing} onRefresh={()=>client.refreshList()} key={mode + '/' + sort + '/' + archived + '/' + searching} data={list} keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag" scrollEnabled={!drag} maintainVisibleContentPosition={{ disabled: true }}
      getItemType={entry => 'heading' in entry ? 'heading' : 'hits' in entry ? 'hit' : entry.chat ? 'chat' : 'header'}
      keyExtractor={entry => 'heading' in entry ? 'label/' + entry.heading : 'hits' in entry ?
        'hit/' + entry.hits[0].sessionId :
        entry.chat ? 'chat/' + entry.chat.row.session : 'header/' + entry.group.key}
      ListEmptyComponent={!note && !more ? <EmptyState icon={searching?'magnifyingglass':'bubble.left.and.bubble.right'}
        title={searching?'没有匹配结果':'暂无聊天'}/> : null}
      ListFooterComponent={note ? <Text style={[s.caption, { paddingVertical: 8 }]}>{note}</Text> :
        more ? <Button quiet title="更多结果" onPress={loadMore}/> : null}
      renderItem={({ item,index }) => render(item,index)}/>
    {sub && <View style={[StyleSheet.absoluteFill,{backgroundColor:colors.page}]}><ChatList client={client} direct={direct} create={create} scope={sub} go={go} back={()=>enter(undefined)}/></View>}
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
        <MenuItem icon="folder" title="移动到分组" short="分类" onPress={() => setMenu('移动到分组')}/>
        {selectedGroup && index > 0 && <MenuItem icon="arrow.up" title="上移" onPress={() => { move(selectedGroup, target, selectedGroup.rows[index - 1].row.session); close() }}/>}
        {selectedGroup && index < selectedGroup.rows.length - 1 && <MenuItem icon="arrow.down" title="下移" onPress={() => { move(selectedGroup, target, selectedGroup.rows[index + 1].row.session); close() }}/>}
        <MenuItem icon="archivebox" short={archived?'取消归档':'归档'} title={archived ? '取消归档' : '归档聊天'} onPress={() => {client.archive(target,!archived);close()}}/>
        <MenuItem danger icon="trash" title="永久删除" short="删除" onPress={()=>confirmDelete(client,row,close)}/>
        </>}
      </>}
      {menu === '移动到分组' && row && !readOnly && <>
        <Text style={s.muted}>同步调整会话分组，执行目录保持不变。</Text>
        <Option icon="arrow.counterclockwise" detail={row.projectId && projects.some(p=>p.id===row.projectId)?name(row.projectId):undefined} title="恢复原归属" onPress={()=>chat({folder:"clef:original"})}/>
        {ids.filter(id=>id!=='other' && counts.get(id)).map(id => <Option key={id} icon="folder" title={name(id)} detail={id===row.projectId?'原归属':id.startsWith('local/')?'自定义分组':''}
          selected={id===(ids.includes(chats[target]?.folder ?? '')?chats[target].folder:row.projectId ?? 'other')} onPress={() => chat({ folder: id })}/>)}
      </>}
      </>}
    </Sheet>}
  </View>
}
