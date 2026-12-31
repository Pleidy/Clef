import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, Pressable, Text, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Client } from './client'
import { cached, entry, fetchAttachment, type Picture } from './attachments'
import { deliveries, recentDeliveries, type Deliverable, type Delivery } from './deliverables'
import { sizeLabel } from './documents'
import { timeDivider } from './conversation'
import { PictureView } from './Pictures'
import { preview } from './storage'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { EmptyState, Icon, s, Tap } from './ui'

export function ProjectDeliverables({client,project,title,back,go,children}:{
  children:ReactNode,client:Client,project:string,title:string,back():void,go(id:string,turn:string):void
}){
  const {width}=useWindowDimensions()
  const safe=useSafeAreaInsets()
  const side=Math.floor((width-safe.left-safe.right-28-28-12)/3)
  const [text,show]=useState<{name:string,body:string}>()
  const [loading,load]=useState(true)
  const [controller]=useState(()=>new AbortController())
  const {signal}=controller
  // Session queries and image downloads share the same two concurrent requests.
  const run=useMemo(()=>{
    const lanes=[Promise.resolve(),Promise.resolve()]
    let next=0
    return function enqueue<T>(work:()=>Promise<T>){
      const lane=next++%2
      const result=lanes[lane].then(()=>{
        if(signal.aborted)throw Error('已取消')
        return work()
      })
      lanes[lane]=result.then(()=>{},()=>{})
      return result
    }
  },[signal])
  async function read(group:Delivery,file:Deliverable,small=false,progress=(_:number)=>{}){
    const {session,turn}=group
    if(file.asset){
      const full=entry(client.mediaKey,turn,file.index!,file.asset)
      const thumb=entry(client.mediaKey,turn,file.index!,file.asset,true)
      const hit=small?cached(thumb) ?? cached(full):cached(full) ?? (!file.path && cached(thumb))
      if(hit)return hit
    }
    const value=await client.tool({kind:'preview',session,path:file.path ?? file.name},small,signal)
    if(!value.asset){
      show({name:file.name,body:value.text})
      return ''
    }
    return fetchAttachment(client,'preview',entry(client.mediaKey,session,0,value.asset,small),progress,signal)
  }
  async function open(group:Delivery,file:Deliverable){
    try{
      const uri=await run(()=>read(group,file))
      if(uri && !signal.aborted)await preview().open(uri,false)
    }catch{if(!signal.aborted)Alert.alert('无法读取文件',file.name)}
  }
  function card(group:Delivery){
    const pictures:Picture[]=group.files.filter(f=>f.image).map(file=>({
      name:file.name,path:file.path,load:(small,progress)=>run(()=>read(group,file,small,progress))
    }))
    return {group,pictures,documents:group.files.filter(f=>!f.image)}
  }
  const [{loaded,recent}]=useState(()=>{
    const sessions=client.visibleSummary.sessions.filter(row=>{
      const folder=client.local.chats?.[row.session]?.folder
      return (folder && folder!=='clef:original'?folder:row.projectId)===project
    }).sort((a,b)=>(b.updatedAt ?? b.startedAt ?? 0)-(a.updatedAt ?? a.startedAt ?? 0))
    const loaded=sessions.flatMap(r=>deliveries(r,client.activities(r.session),client.recentExternal.get(r.session)))
    const known=new Set(loaded.map(g=>g.session))
    return {loaded,recent:sessions.filter(r=>!known.has(r.session)).slice(0,5)}
  })
  const [groups,set]=useState(()=>loaded.map(card).sort((a,b)=>b.group.at-a.group.at))
  useEffect(()=>{
    const queries=client.online && client.contentEnabled?recent:[]
    void Promise.allSettled(queries.map(row=>run(async()=>{
      const items=await recentDeliveries(client,row,signal)
      if(!signal.aborted && items.length)set(current=>current.concat(items.map(card)).sort((a,b)=>b.group.at-a.group.at))
    }))).then(()=>{if(!signal.aborted)load(false)})
    return ()=>controller.abort()
  },[client,recent,run,controller,signal])
  return <View style={{flex:1,paddingHorizontal:14}}>
    <View style={s.top}>
      <Tap accessibilityLabel="返回" style={s.navButton} onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={[s.navTitle,{flex:1}]} numberOfLines={1}>{title}</Text><View style={s.navButton}/>
    </View>
    <View style={{marginTop:12}}>{children}</View>
    <View style={[s.row,{paddingVertical:14,paddingLeft:4}]}>
      <Text style={s.responseTitle}>交付物画廊</Text>
      <Text style={s.caption}>{groups.reduce((n,g)=>n+g.group.files.length,0)} 项</Text>
      {loading && <ActivityIndicator color={colors.muted}/>}
    </View>
    <FlatList data={groups} keyExtractor={({group})=>group.session+'/'+group.turn}
      contentContainerStyle={{flexGrow:1,justifyContent:groups.length?'flex-start':'center'}} ListEmptyComponent={loading?undefined:<EmptyState icon="photo.on.rectangle" title="暂无交付物"/>}
      renderItem={({item:{group,pictures,documents}})=><View style={[s.card,{padding:14,gap:10,marginBottom:12}]}>
        <Pressable style={[s.row,{gap:6}]} onPress={()=>go(group.session,group.turn)}>
          <Icon name="bubble.left" color={colors.blue} size={16}/>
          <Text numberOfLines={1} style={[s.drawerLabel,{color:colors.blue,flexShrink:1}]}>{client.local.chats?.[group.session]?.name || group.title}</Text>
          <Icon name="chevron.right" color={colors.dim} size={12}/>
          <Text style={[s.caption,{marginLeft:'auto'}]}>{timeDivider(group.at)}</Text>
        </Pressable>
        {!!pictures.length && <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
          {pictures.map((_,index)=><PictureView key={index} pictures={pictures} index={index} side={side} left/>)}
        </View>}
        {documents.map((file,i)=><Pressable key={i} style={[s.row,{borderTopWidth:.5,borderColor:colors.line,paddingTop:10}]}
          onPress={()=>void open(group,file)}>
          <Icon name="doc.text.fill" color={/\.pdf$/i.test(file.name)?colors.red:colors.blue} size={26}/>
          <Text style={[s.fileName,{flex:1}]} numberOfLines={2}>{file.name}</Text>
          {file.asset && <Text style={s.caption}>{sizeLabel(file.asset.size)}</Text>}
          <Icon name="chevron.right" size={12} color={colors.dim}/>
        </Pressable>)}
      </View>}/>
    {text && <Sheet title={text.name} full close={()=>show(undefined)}><Text selectable style={s.response}>{text.body}</Text></Sheet>}
  </View>
}
