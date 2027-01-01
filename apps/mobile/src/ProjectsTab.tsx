import { useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import type { Client } from './client'
import type { Direct } from './direct'
import { homeSections, isExternal, labels, moveChat, sessionList } from './session-list'
import { policy } from './tasks'
import { colors } from './theme'
import { EmptyState, Icon, s, Tap, type SymbolName } from './ui'
import { ProjectDeliverables } from './ProjectDeliverables'
import { projectMemo, saveMemo } from './project-memos'
import { Transition } from './Transitions'
import { ChatList, type Scope } from './ChatList'
import { ViewOptions } from './DrawerMenu'
import { Option, Sheet } from './Sheet'

const styles=StyleSheet.create({
  tile:{width:38,height:38,borderRadius:6,alignItems:'center',justifyContent:'center'},
  label:{height:28,lineHeight:28,paddingLeft:16,fontSize:13,backgroundColor:colors.page,color:colors.secondary},
  detail:{fontSize:13,lineHeight:19,color:colors.subtitle},
  policy:{lineHeight:18,color:colors.muted,backgroundColor:colors.policy},
})

function ProjectMemo({project}:{project:string}){
  const [memo,set]=useState(()=>projectMemo(project))
  const [expanded,expand]=useState(true)
  const [text,edit]=useState<string>()
  const close=()=>edit(undefined)
  return <View style={[s.card,{gap:6,padding:14}]}>
    <View style={[s.row,{gap:6}]}>
      <Pressable style={[s.row,{flex:1,gap:6}]} onPress={()=>expand(!expanded)} accessibilityState={{expanded}}>
        <Icon name="note.text" size={18} color={colors.blue}/>
        <Text style={s.drawerLabel}>项目协作备忘</Text>
        <Icon name={expanded?'chevron.up':'chevron.down'} size={11} color={colors.dim}/>
      </Pressable>
      <Text style={s.caption}>自动附带</Text>
      <Switch accessibilityLabel="自动附带项目备忘" value={memo?.autoAttach ?? false} trackColor={{true:colors.green}}
        onValueChange={on=>set(saveMemo(project,memo?.text ?? '',on))}/>
    </View>
    {expanded && <Pressable style={[s.row,{paddingVertical:5}]} onPress={()=>edit(memo?.text ?? '')}>
      <Text numberOfLines={2} style={[s.muted,{flex:1,color:memo?.text?colors.soft:colors.muted}]}>{memo?.text || '添加协作约定或项目约束'}</Text>
      <Icon name="pencil" size={15} color={colors.dim}/>
    </Pressable>}
    {text!=null && <Sheet title="项目协作备忘" close={close} done={()=>{set(saveMemo(project,text.trim(),memo?.autoAttach ?? false));close()}}>
      <TextInput multiline autoFocus value={text} onChangeText={edit} style={[s.input,{minHeight:150,textAlignVertical:'top'}]}/>
    </Sheet>}
  </View>
}

export function ProjectsTab({client,direct,go,create,active}:{active:boolean,client:Client,direct:Direct,go(id:string,turn?:string):void,create(project?:string):void}){
  const {local}=client
  const {projects}=local.catalog
  const {ids,name,groups,view,counts,hidden:macHidden}=useMemo(()=>sessionList(local,client.visibleSummary,'',false,new Date(),'全部',false,direct),
    [client.summary,local,projects,client.listRevision,local.listView,direct.chats])
  const hidden=macHidden+direct.chats.filter(c=>c.archived).length
  const folders=local.folders ?? {}
  const [query,search]=useState('')
  const [focused,focus]=useState(false)
  const searching=focused || !!query
  const [scope,enter]=useState<Scope>()
  const [gallery,openGallery]=useState(false)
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
    show('分类显示')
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
  function options(id:string){select(id);show('分组选项')}
  function update(changes:NonNullable<typeof local.folders>){
    for(const [id,change] of Object.entries(changes))folders[id]={...folders[id],...change}
    local.folders=folders
    client.organize({folders:changes})
    close()
  }
  const projectIds=ids.filter(id=>projects.some(p=>p.id===id))
  const visible=projectIds.filter(id=>counts.get(id) && name(id).toLowerCase().includes(query.trim().toLowerCase()))
  const samePin=(id:string)=>!!folders[id]?.pinned===!!folders[target]?.pinned
  const siblings=visible.filter(samePin)
  const index=siblings.indexOf(target)
  function move(offset:number){
    const ordered=moveChat(projectIds.filter(samePin),siblings,target,siblings[index+offset])
    update(Object.fromEntries(ordered.map((id,order)=>[id,{order}])))
  }
  const archive=()=>enter({title:'归档',archived:true})
  const strategy=view.mode==='none'?'不分组':'按'+labels[view.mode]+(local.autoCollapse===false?' · 全部展开':' · >3 自动收缩')
  const sections=homeSections(groups,view.mode,local.autoCollapse,new Date())
  const external=groups.reduce((n,g)=>n+g.rows.filter(item=>isExternal(item.row)).length,0)
  const action=(title:string,icon:SymbolName,color:string,press:()=>void,detail='')=>
    <Pressable style={s.listRow} onPress={press}>
      {icon!=='briefcase' && <View style={s.rowLine}/>}
      <View style={[styles.tile,{backgroundColor:color}]}>
        <Icon name={icon} color="white" size={20} weight="regular"/>
      </View>
      <Text style={[s.text,{flex:1}]}>{title}</Text>
      {!!detail && <Text style={styles.detail}>{detail}</Text>}
      <Icon name="chevron.right" size={12} color={colors.dim}/>
    </Pressable>
  function item(id:string,index:number){
    const project=projects.find(p=>p.id===id)!
    const collapsed=sections.some(g=>g.project===id && g.collapsed)
    return <View style={[s.listRow,{paddingRight:8,gap:3}]} key={id}>
      {index>0 && <View style={s.rowLine}/>}
      <Pressable style={[s.row,{flex:1,height:56,gap:13}]} onPress={()=>enter({project:id,title:name(id)})}
        onLongPress={readOnly?undefined:()=>options(id)}>
        <View style={styles.tile}>
          <Icon name="folder.fill" size={26} color={colors.blue}/>
        </View>
        <View style={[s.row,{flex:1,gap:6}]}>
          <Text style={[s.text,{flexShrink:1}]} numberOfLines={1}>{name(id)}{folders[id]?.pinned?' · 置顶':''}</Text>
          {project.isolation && project.isolation!=='auto' &&
            <Text style={[s.badge,styles.policy]} numberOfLines={1}>{policy(project)}</Text>}
        </View>
        <Text style={styles.detail}>{counts.get(id)??0} 个会话{collapsed?' · 已收缩':''}</Text>
      </Pressable>
      <Tap accessibilityLabel={'在'+name(id)+'新建聊天'} style={s.navButton} onPress={()=>create(id)}>
        <Icon name="plus.bubble" color={colors.blue} weight="regular"/>
      </Tap>
    </View>
  }
  const form=menu==='重命名'
  return <Transition back={()=>enter(undefined)} page={!!scope && (pop=>
    <Transition back={()=>openGallery(false)} page={!!scope.project && active && gallery && (closeGallery=>
      <ProjectDeliverables client={client} project={scope.project!} title={scope.title}
        back={closeGallery} go={(id,turn)=>{openGallery(false);go(id,turn)}}>
        <ProjectMemo project={scope.project!}/>
      </ProjectDeliverables>)}>
        <ChatList direct={direct} scope={scope} back={pop} active={active && !gallery} client={client} go={go} create={create}
          header={scope.project && <View style={{padding:14,gap:10}}>
            <ProjectMemo key={String(gallery)} project={scope.project}/>
            <Pressable style={[s.listRow,{borderRadius:12}]} onPress={()=>openGallery(true)}>
              <Icon name="photo.on.rectangle" color={colors.blue} size={19}/>
              <Text style={[s.text,{flex:1}]}>交付物</Text><Icon name="chevron.right" color={colors.dim} size={12}/>
            </Pressable>
          </View>}/>
    </Transition>)}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <View style={s.navButton}/><Text style={s.navTitle}>项目</Text>
      <Tap accessibilityLabel="新建聊天" style={s.navButton} onPress={()=>create()}><Icon name="plus.circle"/></Tap>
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
      {action('临时工作区','briefcase','#FA9D3B',()=>enter({title:'临时工作区',temporary:true}))}
      {action('外部','arrow.up.right.square','#6863D9',()=>enter({title:'外部',external:true}),String(external))}
      {action('归档','archivebox','#748094',archive,String(hidden))}
      {action('分类显示','slider.horizontal.3','#17ABA5',display,strategy)}
      <Text style={styles.label}>项目</Text>
      {visible.length ? visible.map(item) : <EmptyState icon={query.trim()?'magnifyingglass':'folder'}
        title={query.trim()?'没有匹配的项目':'暂无项目会话'}/>}
    </ScrollView>
    {!!menu && <Sheet title={menu} close={close} disabled={form && !text.trim()}
      done={form?()=>update({[target]:{name:text.trim()}}):menu==='分类显示'?apply:undefined}>
      {menu==='分类显示' && <ViewOptions view={choice} setView={change=>choose({...choice,...change})}
        collapse={collapse} toggle={toggle}
        edit={readOnly?undefined:()=>{apply();enter({title:'调整顺序',editing:true})}}/>}
      {menu==='分组选项' && <>
        <Option title={folders[target]?.pinned?'取消置顶':'置顶'} onPress={()=>update({[target]:{pinned:!folders[target]?.pinned}})}/>
        <Option title="重命名" onPress={()=>{type(name(target));show('重命名')}}/>
        {index>0 && <Option title="上移" onPress={()=>move(-1)}/>}
        {index<siblings.length-1 && <Option title="下移" onPress={()=>move(1)}/>}
      </>}
      {form && <TextInput style={s.input} autoFocus selectTextOnFocus maxLength={80} value={text} onChangeText={type} placeholder="输入名称"/>}
    </Sheet>}
  </Transition>
}
