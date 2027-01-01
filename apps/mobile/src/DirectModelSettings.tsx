import { Transition } from './Transitions'
import { ProxySettings, ProxySheet, proxySummary, serviceProxyLabel } from './ProxySettings'
import { saveProxyPassword, type ServiceProxy } from './proxy'
import { memo, useCallback, useState } from 'react'
import { Alert, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { PhoneService } from '@clef/contracts'
import type { Client } from './client'
import { addModels, fetchDirectModels, normalizeSelectedModels, serviceHostname, serviceId, serviceKey,
  shownModels, testDirect, toggleModelSelection, visibleModels, type Direct } from './direct'
import { KeyboardPadding } from './Motion'
import { Option, Sheet } from './Sheet'
import { colors } from './theme'
import { EmptyState, Icon, s, Tap, type SymbolName } from './ui'

const protocols={'openai-responses':'OpenAI Responses','openai-chat':'OpenAI Chat','anthropic-messages':'Anthropic'}
const nav=[s.top,{paddingHorizontal:6}]
const backButton=[s.navButton,{alignItems:'flex-start' as const,paddingLeft:2}]
const card={backgroundColor:colors.surface,borderRadius:12}
const icon={width:40,height:40,borderRadius:10}
const heading=[s.row,{height:40,paddingHorizontal:10,paddingTop:4}]
const section={fontSize:13.5,color:colors.secondary,flex:1}
const row=[s.row,{height:45,marginLeft:16,paddingRight:16}]
const divider={borderTopWidth:.5,borderTopColor:colors.line}
const value={flex:1,fontSize:15,color:colors.soft,textAlign:'right' as const,paddingVertical:0}
type Props={direct:Direct,client:Client,back():void}

export function DirectModelSettings({direct,client,back}:Props){
  const [selected,select]=useState<PhoneService>()
  const [network,configure]=useState(false)

  const synced=direct.models.filter(m=>m.host && m.host===client.current?.host).length
  const status=!client.online?'未连接 Mac':!client.supportsServices?'请更新电脑端':
    (client.canDecide?'':'只读 · ')+'已与 '+client.current!.name+' 同步 · '+synced+' 个服务'
  return <Transition back={()=>configure(false)} page={network && (pop=><ProxySettings back={pop}/>)}>
    <Transition back={()=>select(undefined)} page={!!selected && (pop=>
      <ServiceDetail direct={direct} client={client} initial={selected} back={pop} network={()=>configure(true)}/>)}>
    <View style={s.root}>
    <View style={nav}>
      <Tap style={backButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>模型服务</Text>
      <Tap style={s.navButton} accessibilityLabel="添加服务" onPress={()=>select({id:serviceId(),name:'',baseUrl:'',models:[],
        protocol:'openai-responses',credentialType:'bearer'})}><Icon name="plus.circle" size={23}/></Tap>
    </View>
    <ScrollView contentContainerStyle={{paddingHorizontal:15,paddingBottom:16}}>
      <View style={[s.row,{height:47,paddingHorizontal:11}]}>
        <Icon name="arrow.triangle.2.circlepath" size={15} color={colors.green}/>
        <Text numberOfLines={1} style={[s.muted,{flex:1,color:colors.soft}]}>{status}</Text>
      </View>
      <Pressable style={[card,s.row,{height:50,paddingHorizontal:15,marginBottom:12}]} onPress={()=>configure(true)}>
        <Icon name="checkmark.shield" size={19} color={colors.green}/>
        <Text style={[s.text,{flex:1}]}>网络代理</Text>
        <Text numberOfLines={1} style={[s.muted,{maxWidth:'60%'}]}>{proxySummary()}</Text>
        <Icon name="chevron.right" size={12} color={colors.dim}/>
      </Pressable>
      {!direct.models.length?<EmptyState icon="square.3.layers.3d" title="暂无模型服务" detail="点右上角添加服务，或连接 Mac 同步。"/>:
        <View style={card}>
          {direct.models.map((m,index)=>{
            const host=serviceHostname(m.baseUrl)
            const shown=shownModels(m)
            const logo=m.protocol==='anthropic-messages'?require('../assets/avatars/claude.png'):
              host.includes('openai.com') || /openai/i.test(m.name)?require('../assets/avatars/codex.png'):undefined
            return <Pressable key={m.id} onPress={()=>select(m)} style={[s.row,{height:76,paddingHorizontal:15,gap:13}]}>
              {index>0 && <View style={{position:'absolute',top:0,left:0,right:0,marginLeft:68,height:.5,backgroundColor:colors.line}}/>}
              <View style={icon}>
                {logo?<Image source={logo} style={icon}/>:<View style={[icon,{backgroundColor:colors.serviceCloud,alignItems:'center',justifyContent:'center'}]}>
                  <Icon name="cloud.fill" size={24} color={colors.onPrimary}/>
                </View>}
                <View style={{position:'absolute',right:-1,bottom:-1,width:10,height:10,borderRadius:5,
                  borderWidth:1.5,borderColor:colors.surface,backgroundColor:m.hasKey?colors.green:colors.missingKey}}/>
              </View>
              <View style={{flex:1,gap:5}}>
                <View style={[s.row,{gap:7}]}>
                  <Text numberOfLines={1} style={{flexShrink:1,color:colors.ink,fontSize:16.5,fontWeight:'600'}}>{m.name}</Text>
                  <Text style={[s.badge,{backgroundColor:colors.folder}]}>{protocols[m.protocol].replace('OpenAI ','')}</Text>
                  {m.isDefault && <Text style={[s.badge,{backgroundColor:colors.selection,color:colors.green}]}>默认</Text>}
                </View>
                <Text numberOfLines={1} style={s.caption}>{host} · 已选 {shown.length}/{m.models.length} 个模型 · {m.hasKey?'密钥就绪':m.hasRemoteKey?'未同步密钥':'未配置密钥'}</Text>
              </View>
              <Icon name="chevron.right" size={12} color={colors.dim}/>
            </Pressable>
          })}
        </View>}
      <View style={[s.row,{marginHorizontal:11,marginTop:12,gap:6}]}>
        <Icon name="lock" size={12} color={colors.muted}/>
        <Text style={{flex:1,fontSize:12.5,color:colors.muted}}>本机与 Mac 共用服务配置，密钥仅存各自钥匙串</Text>
      </View>
    </ScrollView>
    </View>
    </Transition>
  </Transition>
}

const ModelRow=memo(function ModelRow({model,checked,toggle}:{model:string,checked:boolean,toggle(model:string):void}){
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={model} accessibilityState={{checked}}
    style={[row,divider,{height:42}]} onPress={()=>toggle(model)}>
    <Text numberOfLines={1} style={{flex:1,fontSize:15,color:colors.ink}}>{model}</Text>
    <Icon name={checked?'checkmark.circle.fill':'circle'} size={20} color={checked?colors.green:colors.dim}/>
  </Pressable>
})

function ServiceDetail({direct,client,initial,back,network}:Props & {initial:PhoneService,network():void}){
  const [draft,setDraft]=useState(initial)
  const [secret,change]=useState('')
  const [busy,wait]=useState(false)
  const [test,setTest]=useState('未测试')
  const [sheet,show]=useState<'协议'|'添加模型'|'网络代理'>()
  const [proxy,setProxy]=useState<ServiceProxy>()
  const [password,changePassword]=useState<string>()
  const [input,enter]=useState('')
  const [query,search]=useState('')
  const {id,name,protocol,credentialType,baseUrl,models}=draft
  const saved=direct.models.find(m=>m.id===id)
  const routing=proxy ?? {proxyMode:saved?.proxyMode,customProxy:saved?.customProxy}
  const [selected,setSelected]=useState(saved?.selectedModels ?? [])
  const toggle=useCallback((model:string)=>setSelected(current=>toggleModelSelection(models,current,model)),[models])
  const [refreshing,setRefreshing]=useState(false)
  const [refreshed,setRefreshed]=useState(false)
  const [addedManually,setAddedManually]=useState(false)
  const remote=saved?.source==='sync'
  const control=client.online && client.supportsServices && client.canDecide && (!remote || saved.host===client.current?.host)
  const editable=!remote || control
  const moved=saved && saved.baseUrl!==baseUrl.trim()
  const configChanged=!saved || name!==saved.name || protocol!==saved.protocol || credentialType!==saved.credentialType || moved || addedManually
  const modelsChanged=!saved || models.length!==saved.models.length || models.some((model,i)=>model!==saved.models[i])
  const selectionChanged=selected.length!==(saved?.selectedModels?.length ?? 0) || selected.some((model,i)=>model!==saved?.selectedModels?.[i])
  const valid=PhoneService.safeParse({id,name,protocol,credentialType,baseUrl:baseUrl.trim(),models})
  const service=valid.success?valid.data:undefined
  const idle=!busy && !refreshing
  const ready=idle && !!service?.models.length
  const canSave=saved?idle && (!!proxy || selectionChanged || modelsChanged || !!secret || (editable && configChanged)):ready
  const canRefresh=idle && !!baseUrl.trim() && (!!secret || !!saved?.hasKey)
  async function localProxy(){
    if(!routing.customProxy)return routing
    return {...routing,customProxy:await saveProxyPassword(id,routing.customProxy,password)}
  }
  async function refresh(){
    if(moved && saved?.hasKey && !secret)return Alert.alert('服务地址已改变，请重新输入密钥')
    setRefreshing(true)
    try{
      const result=await fetchDirectModels({...draft,...routing,baseUrl:baseUrl.trim(),models:models.length?models:['_']},undefined,secret || undefined,password)
      setDraft(current=>({...current,models:result.models}))
      setSelected(current=>normalizeSelectedModels(result.models,current) ?? [])
      direct.capabilities.set(id,result.capabilities)
      setRefreshed(true)
      setAddedManually(false)
    }catch(e){
      Alert.alert('刷新失败',(e as Error).message)
    }finally{setRefreshing(false)}
  }
  function edit(fields:Partial<PhoneService>){
    setDraft({...draft,...fields})
    setTest('未测试')
  }
  async function perform(action:'test'|'save'|'sync'|'push'|'pull'|'delete'){
    wait(true)
    try{
      if(action==='save' && saved && !secret && (!editable || !configChanged)){
        direct.updateServiceModels(id,models,selected,refreshed || saved.modelsRefreshed,await localProxy())
      }else if(action==='delete'){
        if(remote)await client.tool({kind:'deleteService',id})
        await direct.deleteModel(id)
      }else if(action==='pull' && saved){
        const result=await client.tool({kind:'pullServiceKey',id,baseUrl:saved.baseUrl})
        await direct.saveModel(saved,result.key)
        change('')
        setTest('未测试')
        return Alert.alert('密钥已同步至本机钥匙串')
      }else if(service){
        let token=secret
        if(action==='test')setTest('测试中…')
        if(moved && saved?.hasKey && !token)throw Error('服务地址已改变，请重新输入密钥')
        if(action==='test'){
          const proxied=await testDirect({...service,...routing},undefined,token,password)
          setTest(status=>status==='测试中…'?(proxied?'经代理成功':'连接成功'):status)
          return
        }
        if(action==='push'){
          token=token || await serviceKey(id) || ''
          if(!token)throw Error('请先填写 API Key')
          await client.tool({kind:'pushServiceKey',service,key:token})
        }else if(action==='sync'||remote && control){
          await client.tool({kind:'saveService',service})
        }
        await direct.saveModel({...service,...await localProxy()},token,selected,refreshed)
      }else throw Error('请填写服务名称和有效的接口地址')
      back()
    }catch(e){
      if(action==='test')setTest(status=>status==='测试中…'?'失败':status)
      Alert.alert(action==='test'?'连接失败':'操作失败',(e as Error).message)
    }finally{wait(false)}
  }
  function actionRow(action:'pull'|'sync'|'push'|'test',icon:SymbolName,title:string,status=''){
    const color=ready?colors.blue:colors.dim
    return <Pressable disabled={!ready} style={[row,divider]} onPress={()=>perform(action)}>
      <Icon name={icon} size={17} color={color}/>
      <Text style={[s.text,{flex:1,color}]}>{title}</Text>
      <Text style={[s.caption,{color:status.endsWith('成功')?colors.green:status==='失败'?colors.red:colors.muted}]}>{status}</Text>
    </Pressable>
  }
  return <KeyboardPadding style={s.root}>
    <View style={nav}>
      <Tap style={backButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text numberOfLines={1} style={[s.navTitle,{flex:1}]}>{name.trim() || (saved?'编辑服务':'添加服务')}</Text>
      <Tap style={s.navButton} disabled={!canSave} onPress={()=>perform('save')}>
        <Text style={{fontSize:16,fontWeight:'600',color:canSave?colors.green:colors.dim}}>保存</Text>
      </Tap>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{paddingHorizontal:15,paddingBottom:12}}>
      <View style={[heading,{height:34,paddingTop:0}]}><Text style={section}>基本信息</Text></View>
      <View style={card}>
        <View style={row}>
          <Text style={s.text}>名称</Text>
          <TextInput accessibilityLabel="名称" style={value} value={name} editable={editable} placeholder="服务名称"
            placeholderTextColor={colors.subtitle} autoCorrect={false} onChangeText={name=>edit({name})}/>
        </View>
        <Pressable disabled={!editable} style={[row,divider]} onPress={()=>show('协议')}>
          <Text style={s.text}>协议</Text>
          <Text style={value}>{protocols[protocol]}</Text>
          <Icon name="chevron.right" size={12} color={colors.dim}/>
        </Pressable>
        <View style={[row,divider]}>
          <Text style={s.text}>接口地址</Text>
          <TextInput accessibilityLabel="接口地址" style={value} value={baseUrl} editable={editable} placeholder="https://…/v1"
            placeholderTextColor={colors.subtitle} autoCapitalize="none" autoCorrect={false} keyboardType="url" onChangeText={baseUrl=>edit({baseUrl})}/>
        </View>
      </View>
      <View style={heading}><Text style={section}>密钥与网络</Text></View>
      <View style={card}>
        <View style={row}>
          <Text style={s.text}>API Key</Text>
          <TextInput accessibilityLabel="API Key" style={value} value={secret} secureTextEntry autoCapitalize="none" autoCorrect={false}
            placeholder={saved?.hasKey && !moved?'已存本机钥匙串':moved?'地址已变，请重填密钥':'未配置本机密钥'}
            placeholderTextColor={colors.subtitle} onChangeText={v=>{change(v);setTest('未测试')}}/>
        </View>
        <Pressable style={[row,divider]} onPress={()=>show('网络代理')}>
          <Text style={s.text}>网络代理</Text>
          <Text style={value}>{serviceProxyLabel(routing)}</Text>
          <Icon name="chevron.right" size={12} color={colors.dim}/>
        </Pressable>
        {control && saved?.hasRemoteKey && !moved && actionRow('pull','key','从 Mac 同步密钥','Mac 已配置')}
        {control && !remote && actionRow('sync','arrow.triangle.2.circlepath','同步配置到 Mac')}
        {control && (secret || (saved?.hasKey && !moved)) && actionRow('push','arrow.up.circle','推送密钥到 Mac')}
        {actionRow('test','waveform.path.ecg','测试连接',test)}
      </View>
      <View style={heading}>
        <Text style={section}>可用模型 · 已选 {selected.length}/{models.length}</Text>
        <Tap style={[s.row,{gap:3,height:40}]} disabled={!canRefresh} onPress={refresh}>
          <Icon name="arrow.clockwise" size={13} color={canRefresh?colors.blue:colors.dim}/>
          <Text style={{fontSize:13,color:canRefresh?colors.blue:colors.dim}}>{refreshing?'刷新中…':'刷新'}</Text>
        </Tap>
        {models.length>0 && <Tap style={{justifyContent:'center',height:40}} onPress={()=>setSelected(selected.length?[]:models)}>
          <Text style={{fontSize:13,color:colors.blue}}>{selected.length?'清空':'全选'}</Text>
        </Tap>}
        <Tap style={[s.row,{gap:4,height:40}]} disabled={!editable} onPress={()=>{enter('');show('添加模型')}}>
          <Icon name="plus" size={15} color={editable?colors.blue:colors.dim}/>
          <Text style={{fontSize:14,color:editable?colors.blue:colors.dim}}>添加</Text>
        </Tap>
      </View>
      <View style={card}>
        <View style={[s.row,{marginHorizontal:12,marginTop:11,marginBottom:4,height:34,paddingHorizontal:10,
          backgroundColor:colors.folder,borderRadius:8,gap:6}]}>
          <Icon name="magnifyingglass" size={15} color={colors.subtitle}/>
          <TextInput accessibilityLabel="搜索模型" value={query} onChangeText={search} clearButtonMode="always"
            placeholder={'搜索 '+models.length+' 个模型…'} placeholderTextColor={colors.subtitle} autoCapitalize="none"
            autoCorrect={false} style={{flex:1,fontSize:14,color:colors.ink,paddingVertical:0}}/>
        </View>
        {selected.length>0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{paddingHorizontal:12,paddingTop:6,paddingBottom:11,gap:7}}>
          {selected.map(model=><Pressable key={model} accessibilityLabel={'取消选择 '+model} accessibilityRole="button"
            style={[s.row,{borderRadius:15,paddingHorizontal:10,height:28,gap:6,backgroundColor:colors.chip}]} onPress={()=>toggle(model)}>
            <Text style={{fontSize:13,color:colors.blue}}>{model}</Text><Icon name="xmark" size={11} color={colors.blue}/>
          </Pressable>)}
        </ScrollView>}
        {visibleModels(models,query,true).map(model=>
          <ModelRow key={model} model={model} checked={selected.includes(model)} toggle={toggle}/>)}
      </View>
      {saved && editable && <Tap style={[card,s.tap,{height:59,marginTop:16}]} disabled={busy} onPress={()=>Alert.alert('删除服务？',
        remote?'将从 Mac 和本机删除此服务及密钥。':'将从本机删除此服务及密钥。',[{text:'取消',style:'cancel'},
        {text:'删除',style:'destructive',onPress:()=>perform('delete')}])}>
        <Text style={[s.text,{color:colors.red}]}>删除服务</Text>
      </Tap>}
    </ScrollView>
    {sheet==='网络代理' && <ProxySheet initial={routing} secret={password} close={()=>show(undefined)}
      settings={()=>{setTest('未测试');network()}} apply={(p,password)=>{
        setProxy(p)
        changePassword(password)
        setTest('未测试')
        show(undefined)
      }}/>}
    {sheet==='协议' && <Sheet title="协议" close={()=>show(undefined)} done={()=>show(undefined)}>
      {(Object.keys(protocols) as PhoneService['protocol'][]).map(key=>
        <Option key={key} title={protocols[key]} selected={protocol===key} onPress={()=>{
          if(protocol!==key)edit({protocol:key,credentialType:key==='anthropic-messages'?'api-key':'bearer'})
          if(key!=='anthropic-messages')show(undefined)
        }}/>)}
      {protocol==='anthropic-messages' && <>
        <Text style={[s.caption,{margin:8}]}>认证方式</Text>
        {(['api-key','bearer'] as const).map(type=><Option key={type} title={type==='api-key'?'x-api-key':'Bearer'}
          selected={credentialType===type} onPress={()=>edit({credentialType:type})}/>)}
      </>}
    </Sheet>}
    {sheet==='添加模型' && <Sheet title="添加模型" close={()=>show(undefined)} disabled={!input.trim()} done={()=>{
      const next=addModels(models,input)
      if(next.length>models.length){
        edit({models:next})
        setSelected([...selected,...next.slice(models.length)])
        setAddedManually(true)
      }
      search('')
      show(undefined)
    }}>
      <TextInput autoFocus multiline value={input} onChangeText={enter} style={[s.input,{backgroundColor:colors.surface,minHeight:100}]}
        placeholder="输入模型 ID，多个用逗号或换行分隔" placeholderTextColor={colors.subtitle} autoCapitalize="none" autoCorrect={false}/>
    </Sheet>}
  </KeyboardPadding>
}
