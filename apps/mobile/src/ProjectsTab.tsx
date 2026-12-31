import { useMemo, useState } from 'react'
import { Alert, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { Client } from './client'
import { randomId } from './crypto'
import { homeSections, labels, sessionList } from './session-list'
import { policy } from './tasks'
import { colors } from './theme'
import { Icon, s, Tap, type SymbolName } from './ui'
import { ChatList, type Scope } from './ChatList'
import { ViewOptions } from './DrawerMenu'
import { Option, Sheet } from './Sheet'

const projectColors=['#409C85','#7160DD','#319DED']
const styles=StyleSheet.create({
  tile:{width:38,height:38,borderRadius:6,alignItems:'center',justifyContent:'center'},
  label:{height:28,lineHeight:28,paddingLeft:16,fontSize:13,backgroundColor:colors.page,color:colors.secondary},
  detail:{fontSize:13,lineHeight:19,color:colors.subtitle},
  policy:{lineHeight:18,color:colors.muted,backgroundColor:colors.policy},
})

export function ProjectsTab({client,go,create}:{client:Client,go(id:string):void,create(project?:string):void}){
  const {local}=client
  const {projects}=local.catalog
  const {ids,name,groups,view,hidden}=useMemo(()=>sessionList(local,client.visibleSummary,'',false,new Date()),
    [client.summary,local,projects,client.listRevision,local.listView])
  const folders=local.folders ?? {}
  const [query,search]=useState('')
  const [focused,focus]=useState(false)
  const searching=focused || !!query
  const [scope,enter]=useState<Scope>()
  const [menu,show]=useState('')
  const [choice,choose]=useState(view)
  const [collapse,toggle]=useState(true)
  const [target,select]=useState('')
  const [text,type]=useState('')
  const readOnly=client.device?.access==='readOnly'
  const close=()=>show('')
  const display=()=>{
    choose(view)
    toggle(local.autoCollapse!==false)
    show('分类与显示')
  }
  function apply(){
    local.autoCollapse=collapse
    if(choice.mode!==view.mode || choice.sort!==view.sort){
      local.listView={...view,mode:choice.mode,sort:choice.sort}
      client.organize({mode:choice.mode,sort:choice.sort})
    }
    client.persist()
    close()
  }
  function add(){select('');type('');show('新建分类分组')}
  function options(id:string){select(id);show('分组选项')}
  function update(changes:NonNullable<typeof local.folders>){
    for(const [id,change] of Object.entries(changes))folders[id]={...folders[id],...change}
    local.folders=folders
    client.organize({folders:changes})
    close()
  }
  const category=(id:string)=>id.startsWith('local/') || id==='other'
  const siblings=ids.filter(id=>category(id)===category(target) && !!folders[id]?.pinned===!!folders[target]?.pinned)
  const index=siblings.indexOf(target)
  function move(offset:number){
    siblings.splice(index,1)
    siblings.splice(index+offset,0,target)
    update(Object.fromEntries(siblings.map((id,order)=>[id,{order}])))
  }
  function remove(){
    Alert.alert('移除分组？','组内会话会恢复原归属，项目文件会保留。',[
      {text:'取消',style:'cancel'},{text:'移除分组',style:'destructive',onPress:()=>{
        const chats=Object.entries(local.chats ?? {}).filter(([,item])=>item.folder===target)
        for(const [,entry] of chats)delete entry.folder
        delete folders[target]
        client.organize({folders:{[target]:{removed:true}},chats:Object.fromEntries(chats.map(([id])=>[id,{folder:'clef:original'}]))})
        close()
      }},
    ])
  }
  const archive=()=>enter({title:'已归档会话',archived:true})
  const strategy=view.mode==='none'?'不分组':'按'+labels[view.mode]+(local.autoCollapse===false?' · 全部展开':' · >3 自动收缩')
  const sections=homeSections(groups,view.mode,local.autoCollapse,new Date())
  const counts=new Map<string,number>()
  for(const group of groups)for(const item of group.rows)if(!item.row.discovered)counts.set(item.project,(counts.get(item.project)??0)+1)
  const action=(title:string,icon:SymbolName,press:()=>void,color?:typeof colors.green,detail='')=>
    <Pressable style={s.listRow} onPress={press}>
      {color && <View style={s.rowLine}/>}
      <View style={[styles.tile,{backgroundColor:color}]}>
        <Icon name={icon} color={color?'white':colors.green} size={20} weight="regular"/>
      </View>
      <Text style={[s.text,{flex:1}]}>{title}</Text>
      {!!detail && <Text style={styles.detail}>{detail}</Text>}
      {!color && <Icon name="chevron.right" size={12} color={colors.dim}/>}
    </Pressable>
  const visible=ids.filter(id=>name(id).toLowerCase().includes(query.trim().toLowerCase()))
  const custom=visible.filter(category)
  function item(id:string,index:number){
    const slot=projects.findIndex(p=>p.id===id)
    const project=projects[slot]
    const collapsed=sections.some(g=>g.project===id && g.collapsed)
    const clef=project && (slot===0 || project.name.toLowerCase()==='clef')
    return <View style={[s.listRow,{paddingRight:8,gap:3}]} key={id}>
      {index>0 && <View style={s.rowLine}/>}
      <Pressable style={[s.row,{flex:1,height:56,gap:13}]} onPress={()=>enter({project:id,title:name(id)})}
        onLongPress={readOnly?undefined:()=>options(id)}>
        {clef ? <Image source={require('../icon.png')} style={styles.tile}/> :
          <View style={[styles.tile,slot>0 && {backgroundColor:projectColors[(slot-1)%projectColors.length]}]}>
            <Icon name={project?'doc.text.fill':'folder'} size={20} color={project?'white':colors.blue} weight="regular"/>
          </View>}
        <View style={[s.row,{flex:1,gap:6}]}>
          <Text style={[s.text,{flexShrink:1}]} numberOfLines={1}>{name(id)}{folders[id]?.pinned?' · 置顶':''}</Text>
          {project && <Text accessibilityLabel={policy(project)} style={[s.badge,styles.policy]} numberOfLines={1}>
            {project.isolation && project.isolation!=='auto'?policy(project):'自动'}
          </Text>}
        </View>
        <Text style={styles.detail}>{counts.get(id)??0} 个会话{collapsed?' · 已收缩':''}</Text>
      </Pressable>
      {project?<Tap accessibilityLabel={'在'+name(id)+'新建聊天'} style={s.navButton} onPress={()=>create(id)}>
        <Icon name="plus.bubble" color={colors.blue} weight="regular"/>
      </Tap>:!readOnly && <Tap accessibilityLabel={'管理'+name(id)} style={s.navButton} onPress={()=>options(id)}><Icon name="ellipsis" color={colors.blue}/></Tap>}
    </View>
  }
  const form=menu==='重命名' || menu==='新建分类分组'
  return <View style={{flex:1}}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <View style={{width:88}}/><Text style={s.navTitle}>项目</Text>
      <View style={{flexDirection:'row'}}>
        <Tap accessibilityLabel="分类与显示" style={s.navButton} onPress={display}><Icon name="slider.horizontal.3"/></Tap>
        <Tap accessibilityLabel="添加" style={s.navButton} onPress={()=>show('添加')}><Icon name="plus.circle"/></Tap>
      </View>
    </View>
    <View>
      <TextInput style={[s.search,{paddingLeft:33}]} placeholderTextColor={colors.dim} placeholder={searching?'搜索':''}
        accessibilityLabel="搜索项目" onFocus={()=>focus(true)} onBlur={()=>focus(false)} value={query} onChangeText={search}/>
      <View pointerEvents="none" style={[s.searchHint,searching && {justifyContent:'flex-start'}]}>
        <Icon name="magnifyingglass" size={15} color={colors.dim} weight="regular"/>
        {!searching && <Text style={[s.text,{color:colors.dim}]}>搜索</Text>}
      </View>
    </View>
    <ScrollView keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled">
      {action('分类与显示','slider.horizontal.3',display,undefined,strategy)}
      {action('临时工作区','folder',()=>enter({title:'临时工作区',temporary:true}),colors.amber)}
      {action('发现的外部会话','arrow.up.right.square',()=>enter({title:'发现的外部会话',discovered:true}),colors.classify)}
      {action('已归档会话','archivebox',archive,colors.accent,hidden?String(hidden):'')}
      <Text style={styles.label}>项目</Text>
      {visible.filter(id=>!category(id)).map(item)}
      <Text style={styles.label}>自定义分类</Text>
      {custom.map(item)}
      {!readOnly && <Pressable style={s.listRow} onPress={add}>
        {custom.length>0 && <View style={s.rowLine}/>}
        <View style={styles.tile}><Icon name="plus" color={colors.green}/></View>
        <Text style={[s.text,{color:colors.green}]}>新建分类分组</Text>
      </Pressable>}
    </ScrollView>
    {scope && <View style={[StyleSheet.absoluteFill,{backgroundColor:colors.page}]}>
      <ChatList scope={scope} back={()=>enter(undefined)} client={client} go={go} create={create}/>
    </View>}
    {!!menu && <Sheet title={menu} close={close} disabled={form && !text.trim()}
      done={form?()=>update({[target || 'local/'+randomId()]:{name:text.trim()}}):menu==='分类与显示'?apply:undefined}>
      {menu==='分类与显示' && <ViewOptions view={choice} setView={change=>choose({...choice,...change})}
        collapse={collapse} toggle={toggle} archive={()=>{apply();archive()}}
        edit={readOnly?undefined:()=>{apply();enter({title:'调整顺序',editing:true})}}
        manage={()=>{apply();show('管理项目与自定义分组')}}/>}
      {menu==='添加' && <>
        {!readOnly && <Option icon="folder.badge.plus" title="新建分组" onPress={add}/>}
        <Option icon="bubble.left" title="新建聊天" onPress={()=>{close();create()}}/>
      </>}
      {menu==='管理项目与自定义分组' && <>
        {ids.map(id=><Option key={id} next icon="folder" title={name(id)} onPress={()=>readOnly?(close(),enter({project:id,title:name(id)})):options(id)}/>)}
        {!readOnly && <Option icon="plus" title="新建分类分组" onPress={add}/>}
      </>}
      {menu==='分组选项' && <>
        <Option title={folders[target]?.pinned?'取消置顶':'置顶'} onPress={()=>update({[target]:{pinned:!folders[target]?.pinned}})}/>
        <Option title="重命名" onPress={()=>{type(name(target));show('重命名')}}/>
        {index>0 && <Option title="上移" onPress={()=>move(-1)}/>}
        {index<siblings.length-1 && <Option title="下移" onPress={()=>move(1)}/>}
        {target.startsWith('local/') && <Option title="移除分组并恢复原归属" onPress={remove}/>}
      </>}
      {form && <TextInput style={s.input} autoFocus selectTextOnFocus maxLength={80} value={text} onChangeText={type} placeholder="输入名称"/>}
    </Sheet>}
  </View>
}
