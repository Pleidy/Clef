import { useEffect, useState } from 'react'
import { Switch, Text, TextInput, View } from 'react-native'
import { chooseEffort } from '@clef/client-runtime'
import type { Execution } from '@clef/contracts'
import type { ApprovalMode } from './permissions'
import type { Client } from './client'
import { defaultServiceModel, directModelCapability, fetchDirectCapabilities, serviceHostname, shownModels, visibleModels, type Direct, type DirectChoice, type DirectModel } from './direct'
import { EffortSlider, useMacModelPicker } from './MacModelPicker'
import { useDismissal } from './Motion'
import { Option, Sheet } from './Sheet'
import { colors } from './theme'
import { Button, EmptyState, Icon, s, Tap } from './ui'

export type DirectDraft={id:string,model?:string,effort?:string,fast?:boolean}

export function DirectModelSheet({client,direct,initial,close,apply,macInitial,macSession,switchMac,settings}:{
  client:Client,direct:Direct,initial:DirectDraft,close():void,apply(choice:DirectChoice):void,settings():void
  macInitial?:Execution,macSession?:boolean,switchMac?(value:Execution,permission?:ApprovalMode):void
}){
  const {modal,dismiss}=useDismissal()
  const [mode,setMode]=useState<'direct'|'mac'>('direct')
  const local=useDirectModelPicker({active:mode==='direct',client,direct,initial,dismiss,close,apply,settings,
    onSwitchMac:switchMac && (()=>setMode('mac'))})
  const mac=useMacModelPicker({active:mode==='mac',client,session:!!macSession,initial:macInitial,dismiss,close,
    apply:switchMac,onSwitchDirect:()=>setMode('direct')})
  const picker=mode==='direct'?local:mac
  return picker && <Sheet modal={modal} {...picker}/>
}

export function useDirectModelPicker({active,client,direct,initial,dismiss,close,apply,onSwitchMac,settings}:{
  active:boolean,client:Client,direct?:Direct,initial?:DirectDraft,dismiss(action:()=>void):void,close():void
  apply?(choice:DirectChoice):void,onSwitchMac?():void,settings?():void
}){
  const [page,open]=useState<'模型服务'|'模型'>()
  const [query,search]=useState('')
  const [pending,setDraft]=useState<DirectDraft & {autoEffort?:boolean} | undefined>(initial)
  const [,refresh]=useState(0)
  const service=direct?.models.find(m=>m.id===pending?.id) ?? direct?.defaultModel ?? direct?.models[0]
  useEffect(()=>{
    if(!active || !direct || !service?.hasKey || direct.capabilities.has(service.id))return
    void fetchDirectCapabilities(service).then(live=>{
      direct.capabilities.set(service.id,live)
      refresh(n=>n+1)
    })
  },[active,direct,service])
  if(!active || !direct || !service || !pending)return null
  const capability=(id:string)=>directModelCapability(service,id,client.local.catalog,direct.capabilities.get(service.id))
  const models=shownModels(service)
  const model=pending.model && models.includes(pending.model)?pending.model:undefined
  const cap=model?capability(model):undefined
  const levels=cap?.efforts ?? []
  const effort=pending.autoEffort?(cap?.declared?chooseEffort(levels,pending.effort):undefined):
    levels.includes(pending.effort ?? '')?pending.effort:undefined
  const draft:DirectDraft={id:service.id,model,effort,fast:cap?.fast && pending.fast}
  const back=()=>{open(undefined);search('')}
  function select(next:DirectModel,model=defaultServiceModel(next),reset=false){
    setDraft({id:next.id,model,autoEffort:true,effort:!reset && next.id===draft.id?draft.effort:undefined,
      fast:!reset && draft.fast})
    back()
  }
  const configure=()=>dismiss(()=>{close();settings?.()})
  const tool=[s.row,{gap:6,minHeight:44}]
  const settingsButton=settings && <Tap style={tool} onPress={configure}>
    <Icon name="gearshape" size={15} color={colors.blue}/><Text style={[s.muted,{color:colors.blue}]}>模型服务设置</Text>
  </Tap>
  const filtered=visibleModels(models,query,true)
  const children=page==='模型服务'?<>
      <View style={[s.group,{paddingVertical:6}]}>
        {direct.models.filter(m=>m.hasKey).map(m=><Option key={m.id} title={m.name} selected={service.id===m.id}
          detail={`${serviceHostname(m.baseUrl)} · 已选 ${shownModels(m).length} 个模型`} onPress={()=>m.id===service.id?back():select(m)}/>)}
      </View>
      <View style={{alignSelf:'center'}}>{settingsButton}</View>
    </>:page==='模型' && !models.length?
      <EmptyState icon="cube" title="暂未勾选模型" detail="前往模型服务勾选要使用的模型"
        action={<Button title="去勾选模型" onPress={configure}/>}/>:page==='模型'?<>
      <View style={[s.row,{backgroundColor:colors.surface,borderRadius:10,paddingHorizontal:13,gap:6,marginBottom:14}]}>
        <Icon name="magnifyingglass" size={16} color={colors.muted}/>
        <TextInput style={[s.field,{flex:1,height:40,fontSize:15}]} placeholderTextColor={colors.muted}
          placeholder={`搜索 ${service.name} 的 ${models.length} 个模型…`} autoCorrect={false} autoCapitalize="none"
          clearButtonMode="while-editing" value={query} onChangeText={search}/>
      </View>
      {filtered.length?<View style={[s.group,{paddingVertical:6}]}>
        {filtered.map((id,i)=>{
          const selected=id===draft.model
          const {efforts,fast}=capability(id)
          return <View key={id}>
            {i>0 && !selected && filtered[i-1]!==draft.model && <View style={s.line}/>}
            <Tap accessibilityState={{selected}} onPress={()=>selected?back():select(service,id)}
              style={[s.row,{minHeight:55,paddingHorizontal:7,gap:6,borderRadius:10},selected && {backgroundColor:colors.selection}]}>
              <Text numberOfLines={1} style={[s.text,{flexShrink:1},selected && {color:colors.green,fontWeight:'600'}]}>{id}</Text>
              {efforts.length>0 && <Text style={[s.badge,{lineHeight:18,color:colors.blue,backgroundColor:selected?colors.surface:colors.idleRow}]}>推理</Text>}
              {fast && <Text style={[s.badge,{lineHeight:18,color:colors.green,backgroundColor:selected?colors.surface:colors.selection}]}>快速</Text>}
              {selected && <View style={{marginLeft:'auto'}}><Icon name="checkmark" color={colors.green} size={16}/></View>}
            </Tap>
          </View>
        })}
      </View>:<EmptyState compact icon="magnifyingglass" title="没有匹配的模型"/>}
    </>:<>
      <View style={s.group}>
        <Option icon="cloud" title="模型服务" detail={service.name} next onPress={()=>open('模型服务')}/>
        <View style={s.line}/>
        <Option icon="cube" title="模型" detail={draft.model ?? '请先勾选模型'} next onPress={()=>open('模型')}/>
      </View>
      {levels.length>0 && <View style={s.group}>
        <View style={[s.option,{paddingHorizontal:7}]}>
          <Icon name="speedometer" size={17}/><Text style={[s.text,{flex:1}]}>思考强度</Text>
          <Text style={[s.text,{color:colors.blue}]}>{draft.effort ?? '默认'}</Text>
        </View>
        {levels.length>1 && <>
          <EffortSlider levels={levels} value={draft.effort} change={effort=>setDraft({...draft,effort})}/>
          <View style={[s.row,{justifyContent:'space-between',flexWrap:'wrap',gap:4,marginHorizontal:8,marginBottom:15}]}>
            {levels.map(l=><Text key={l} accessibilityRole="button" accessibilityState={{selected:l===draft.effort}}
              onPress={()=>setDraft({...draft,effort:l===draft.effort?undefined:l})}
              style={[{fontSize:12,paddingVertical:6,color:colors.soft},l===draft.effort && {color:colors.blue,fontWeight:'600'}]}>{l}</Text>)}
          </View>
        </>}
      </View>}
      {cap?.fast && <View style={s.group}>
        <View style={[s.option,{paddingHorizontal:7}]}>
          <Icon name="bolt" size={17}/><Text style={[s.text,{flex:1}]}>快速模式</Text>
          <Switch trackColor={{true:colors.send}} accessibilityLabel="快速模式" value={!!draft.fast} onValueChange={fast=>setDraft({...pending,fast})}/>
        </View>
      </View>}
      <View style={[s.row,{paddingHorizontal:7,justifyContent:'space-between',gap:4}]}>
        <Tap style={tool} onPress={()=>select(direct.defaultModel ?? service,undefined,true)}>
          <Icon name="arrow.counterclockwise" size={15} color={colors.soft}/><Text style={[s.muted,{color:colors.soft}]}>恢复默认</Text>
        </Tap>
        {onSwitchMac && <Tap style={tool} onPress={onSwitchMac}>
          <Icon name="desktopcomputer" size={15} color={colors.blue}/><Text style={[s.muted,{color:colors.blue}]}>切换 Mac 模型</Text>
        </Tap>}
        {settingsButton}
      </View>
    </>
  return {
    title:page==='模型服务'?page:'选择模型',close,back:page?back:undefined,
    height:page==='模型'?'86%' as const:undefined,
    detail:page==='模型' && <Text style={[s.caption,{textAlign:'center',marginTop:-6,marginBottom:9}]}>{service.name} · {models.length} 个模型</Text>,
    disabled:!model,done:page?undefined:()=>dismiss(()=>{close();if(model)apply?.({...draft,model})}),
    children
  }
}
