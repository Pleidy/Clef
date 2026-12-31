import { useState } from 'react'
import { Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native'
import type { Client } from './client'
import type { Direct } from './direct'
import { DirectModelSheet } from './DirectModelSheet'
import { newPersona, openPersona, personaModel, personas, savePersonas, type Persona } from './personas'
import { haptic } from './haptic'
import { MenuItem, Option, Sheet } from './Sheet'
import { colors } from './theme'
import { EmptyState, Icon, s, Tap, type SymbolName } from './ui'

type Props={direct:Direct,settings():void}
function Avatar({item,size}:{item:Persona,size:number}){
  return <View style={{width:size,height:size,borderRadius:size/5,backgroundColor:item.color,alignItems:'center',justifyContent:'center'}}>
    <Icon name={item.icon as SymbolName} color="white" size={size*.56} weight="regular"/>
  </View>
}

export function PersonaShortcuts({direct,settings}:Props){
  const [rows]=useState(personas)
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{flexGrow:0}}
    contentContainerStyle={{paddingHorizontal:14,gap:8}}>
    {rows.slice(0,4).map(item=><Pressable key={item.id} onPress={()=>openPersona(direct,item,settings)}
      style={[s.row,{padding:6,paddingRight:11,gap:6,borderRadius:18,backgroundColor:colors.surface}]}>
      <Avatar item={item} size={23}/><Text style={[s.caption,{color:colors.soft}]}>{item.name}</Text>
    </Pressable>)}
  </ScrollView>
}

export function PersonasScreen({client,direct,settings,back}:Props & {client:Client,back():void}){
  const [rows,set]=useState(personas)
  const [query,search]=useState('')
  const [focus,focused]=useState(false)
  const [item,edit]=useState<Persona>()
  const [picking,pick]=useState(false)
  const index=rows.findIndex(p=>p.id===item?.id)
  const close=()=>edit(undefined)
  function store(next:Persona[]){set(savePersonas(next));close()}
  function save(position:number){
    const next=rows.filter(p=>p.id!==item!.id)
    next.splice(position,0,item!)
    store(next)
  }
  const visible=rows.filter(p=>[p.name,p.description,p.model].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const bound=item && personaModel(direct,item)
  return <View style={{flex:1}}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>AI 助手</Text>
      <Tap style={s.navButton} accessibilityLabel="新建助手" onPress={()=>edit(newPersona())}><Icon name="plus.circle" size={23}/></Tap>
    </View>
    <View>
      <TextInput accessibilityLabel="搜索助手" style={[s.search,{paddingLeft:33}]} value={query} onChangeText={search}
        onFocus={()=>focused(true)} onBlur={()=>focused(false)} clearButtonMode="while-editing"/>
      <View pointerEvents="none" style={[s.searchHint,(focus || !!query) && {justifyContent:'flex-start'}]}>
        <Icon name="magnifyingglass" size={16} color={colors.dim}/>{!focus && !query && <Text style={[s.text,{color:colors.dim}]}>搜索</Text>}
      </View>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <Text style={[s.caption,{paddingHorizontal:16,paddingVertical:10}]}>常用助手</Text>
      {visible.map((p,i)=><Pressable key={p.id} style={[s.listRow,{height:76,gap:12}]} onPress={()=>openPersona(direct,p,settings)}
        accessibilityHint="轻点聊天，长按编辑" onLongPress={()=>{haptic('light');edit(p)}}>
        {i>0 && <View style={[s.rowLine,{left:76}]}/>}
        <Avatar item={p} size={48}/>
        <View style={[s.col,{gap:4}]}>
          <Text style={s.text} numberOfLines={1}>{p.name}</Text>
          <View style={[s.row,{gap:7}]}>
            <Text style={[s.muted,{flexShrink:1}]} numberOfLines={1}>{personaModel(direct,p).model ?? '选择模型'}</Text>
            {p.fast && <Text style={s.badge}>快速</Text>}
            {p.effort && <Text style={s.badge}>{p.effort==='high'?'高推理':p.effort}</Text>}
            {p.webSearch && <Text style={[s.badge,{color:colors.green,backgroundColor:colors.selection}]}>联网开启</Text>}
          </View>
        </View>
        <Icon name="bubble.left" color={colors.blue} weight="regular"/>
      </Pressable>)}
      {!visible.length && <EmptyState icon="person" title={rows.length?'没有匹配的助手':'暂无助手'}/>}
      <Text style={[s.muted,{textAlign:'center',padding:18}]}>{visible.length} 位 AI 助手</Text>
    </ScrollView>
    {item && (picking && bound?.service?<DirectModelSheet client={client} direct={direct} settings={()=>{close();settings()}}
      initial={{id:bound.service.id,model:bound.model,effort:item.effort,fast:item.fast}} close={()=>pick(false)}
      apply={choice=>edit({...item,modelId:choice.id,model:choice.model,effort:choice.effort,fast:choice.fast})}/>:
      <Sheet title={index<0?'新建助手':'编辑助手'} close={close} done={()=>save(index<0?rows.length:index)} disabled={!item.name.trim()}>
        <View style={{gap:10}}>
          <TextInput style={s.input} placeholder="助手名称" value={item.name} onChangeText={name=>edit({...item,name})}/>
          <TextInput style={s.input} placeholder="简介" value={item.description} onChangeText={description=>edit({...item,description})}/>
          <TextInput multiline style={[s.input,{minHeight:110}]} placeholder="系统提示词" value={item.systemPrompt}
            onChangeText={systemPrompt=>edit({...item,systemPrompt})}/>
          <View style={s.row}>{(['bubble.left','translate','network','globe','pencil.line'] as const).map((icon,i)=>{
            const color=['#3887EF','#2396C7','#7264CE','#0BA98B','#F39A40'][i]
            return <Tap key={icon} style={[s.tap,{opacity:icon===item.icon?1:.55}]} onPress={()=>edit({...item,icon,color})}>
              <Avatar item={{...item,icon,color}} size={34}/>
            </Tap>
          })}</View>
          <Option next title="模型与思考强度" detail={bound?.model ?? '选择模型'}
            onPress={()=>{if(bound?.service)pick(true);else{close();settings()}}}/>
          <View style={s.option}><Text style={[s.text,{flex:1}]}>联网搜索</Text>
            <Switch value={!!item.webSearch} onValueChange={webSearch=>edit({...item,webSearch})} trackColor={{true:colors.green}}/>
          </View>
          {index>0 && <Option title="上移" onPress={()=>save(index-1)}/>}
          {index>=0 && index<rows.length-1 && <Option title="下移" onPress={()=>save(index+1)}/>}
          {index>=0 && <MenuItem danger icon="trash" title="删除助手" onPress={()=>store(rows.filter(p=>p.id!==item.id))}/>}
        </View>
      </Sheet>)}
  </View>
}
