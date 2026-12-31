import { useState } from 'react'
import { FlatList, Pressable, Text, TextInput, View } from 'react-native'
import type { Client } from './client'
import type { Direct } from './direct'
import { bookmarks, categories, findBookmarks, updateBookmark, type Bookmark, type Category } from './bookmarks'
import { timeDivider } from './conversation'
import { Copy } from './MessageTools'
import { Sheet, MenuItem, Option } from './Sheet'
import { colors } from './theme'
import { EmptyState, Icon, s, Tap } from './ui'

const icons={代码:'chevron.left.forwardslash.chevron.right',方案:'doc.text',指令:'terminal',笔记:'note.text'} as const
const source={mac:'Mac 会话',direct:'本机聊天',external:'外部会话'}

function Excerpt({item}:{item:Bookmark}){
  const code=item.category==='代码'
  const text=item.text.trim().slice(0,300)
  const first=text.split('\n',1)[0]
  const heading=first.length<=32 && !first.startsWith('```') && (!code || text.includes('\n'))
  const body=(heading?text.slice(first.length).trim():text).replace(/^```\w*\n|\n```$/g,'')
  return <>
    {heading && <Text numberOfLines={1} style={s.responseTitle}>{first.replace(/^#+ /,'')}</Text>}
    {!!body && <Text numberOfLines={heading?2:3} style={code?[s.mono,{backgroundColor:colors.rail,padding:8,borderRadius:6}]:[s.muted,{color:colors.soft}]}>{body}</Text>}
  </>
}

function BookmarkList({rows,choose}:{rows:Bookmark[],choose(item:Bookmark):void}){
  const [query,search]=useState('')
  const [category,select]=useState<Category>()
  const [focused,focus]=useState(false)
  return <>
    <View>
      <TextInput style={[s.search,{marginHorizontal:0,paddingLeft:32}]} value={query} onChangeText={search} clearButtonMode="while-editing"
        accessibilityLabel="搜索收藏" onFocus={()=>focus(true)} onBlur={()=>focus(false)}/>
      <View pointerEvents="none" style={[s.searchHint,{left:10,right:10},(focused || !!query) && {justifyContent:'flex-start'}]}>
        <Icon name="magnifyingglass" size={16} color={colors.dim}/>
        {!focused && !query && <Text style={[s.text,{color:colors.dim}]}>搜索</Text>}
      </View>
    </View>
    <View style={[s.row,{gap:4,paddingVertical:10}]}>
      {[undefined,...categories].map(c=><Pressable key={c ?? '全部'} accessibilityState={{selected:c===category}} onPress={()=>select(c)}
        style={{flex:1,alignItems:'center',borderRadius:16,paddingVertical:6,backgroundColor:c===category?colors.active:undefined}}>
        <Text style={[s.muted,{fontWeight:'500',color:c===category?colors.green:colors.soft}]}>{c ?? '全部'}</Text>
        {c===category && <View style={{height:2,width:30,backgroundColor:colors.green,position:'absolute',bottom:0}}/>}
      </Pressable>)}
    </View>
    <FlatList data={findBookmarks(rows,query,category)} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      ListEmptyComponent={<EmptyState icon="star" title={rows.length?'没有匹配的收藏':'暂无收藏'}/>}
      renderItem={({item:b})=><Pressable onPress={()=>choose(b)} style={[s.card,{padding:14,gap:8,marginBottom:10}]}>
        <View style={[s.row,{gap:6}]}>
          <Icon name={icons[b.category]} size={16} color={colors.blue}/>
          <Text style={[s.muted,{color:colors.blue,flex:1}]}>{b.category}</Text>
          <Text style={s.caption}>{timeDivider(b.createdAt)}</Text>
        </View>
        <Excerpt item={b}/>
        <View style={[s.row,{gap:5}]}><Icon name="bubble.left" size={13} color={colors.muted}/>
          <Text style={[s.caption,{flex:1}]} numberOfLines={1}>{b.sourceTitle || source[b.sourceKind]}</Text>
        </View>
      </Pressable>}/>
  </>
}

export function BookmarkPicker({insert}:{insert(text:string):void}){
  const [rows]=useState(bookmarks)
  return <BookmarkList rows={rows} choose={item=>insert(item.text)}/>
}

export function BookmarksScreen({client,direct,back,go}:{client:Client,direct:Direct,back():void,go(id:string,turn?:string):void}){
  const [rows,set]=useState(bookmarks)
  const [item,choose]=useState<Bookmark>()
  const id=item?.sourceSessionId
  const chat=item?.sourceKind==='direct' && (direct.temporary?.id===id?direct.temporary:direct.chats.find(c=>c.id===id))
  const mac=item?.sourceKind!=='direct' && client.visibleSummary.sessions.find(r=>r.session===id)
  return <View style={{flex:1,paddingHorizontal:14}}>
    <View style={s.top}>
      <Tap accessibilityLabel="返回" style={s.navButton} onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={[s.navTitle,{flex:1}]}>收藏</Text><View style={s.navButton}/>
    </View>
    <BookmarkList rows={rows} choose={choose}/>
    {item && <Sheet title="收藏详情" close={()=>choose(undefined)}>
      <Text selectable style={[s.response,{padding:10}]}>{item.text}</Text>
      <Copy text={item.text} label="复制全文"/>
      {(chat || mac) && <Option next icon="bubble.left" title="返回来源会话" detail={item.sourceTitle} onPress={()=>{
        choose(undefined)
        if(chat)direct.open(chat,item.sourceTurnId)
        else if(mac)go(mac.session,item.sourceTurnId)
      }}/>}
      {categories.map(c=><Option key={c} title={c} icon={icons[c]} selected={item.category===c} onPress={()=>{
        set(updateBookmark(item.id,c));choose({...item,category:c})
      }}/>)}
      <MenuItem danger icon="trash" title="删除收藏" onPress={()=>{set(updateBookmark(item.id));choose(undefined)}}/>
    </Sheet>}
  </View>
}
