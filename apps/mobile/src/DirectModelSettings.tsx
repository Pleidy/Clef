import { useState } from 'react'
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { PhoneService } from '@clef/contracts'
import type { Client } from './client'
import { requestDirect, serviceId, serviceKey, type Direct } from './direct'
import { KeyboardPadding } from './Motion'
import { colors } from './theme'
import { Button, EmptyState, Icon, s, Tap } from './ui'

const protocols={'openai-responses':'OpenAI Responses','openai-chat':'OpenAI Chat','anthropic-messages':'Anthropic'}
const card={backgroundColor:colors.surface,borderRadius:10,paddingHorizontal:16}
const row=[s.row,{minHeight:54}]
const line={height:.5,backgroundColor:colors.line}

export function DirectModelSettings({direct,client,back}:{direct:Direct,client:Client,back():void}){
  const [draft,set]=useState<PhoneService>()
  const [names,models]=useState('')
  const [secret,change]=useState('')
  const [busy,wait]=useState(false)
  const saved=direct.models.find(m=>m.id===draft?.id)
  const host=client.current?.host
  const synced=direct.models.filter(m=>m.host && m.host===host).length
  const online=client.online && client.supportsServices
  const remote=saved?.source==='sync'
  const control=online && client.canDecide && (!remote || saved.host===host)
  const editable=!remote || control
  const moved=saved && saved.baseUrl!==draft?.baseUrl.trim()
  const status=!client.online?'未连接 Mac':!online?'请更新电脑端':(client.canDecide?'':'只读 · ')+'已同步 '+synced+' 个服务'
  function select(service?:PhoneService){
    change('')
    models(service?.models.join('\n') ?? '')
    set(service)
  }
  const valid=draft && PhoneService.safeParse({id:draft.id,name:draft.name,protocol:draft.protocol,
    credentialType:draft.credentialType,baseUrl:draft.baseUrl.trim(),models:[...new Set(names.split(/[,，\n]/).map(m=>m.trim()).filter(Boolean))]})
  const service=valid?.success?valid.data:undefined
  const ready=!!service?.models.length && !busy
  async function perform(action:'test'|'save'|'sync'|'push'|'pull'|'delete'){
    wait(true)
    try{
      if(action==='delete'){
        if(remote)await client.tool({kind:'deleteService',id:saved!.id})
        await direct.deleteModel(saved!.id)
      }else if(service){
        let token=secret
        if(moved && saved?.hasKey && !token)throw Error('服务地址已改变，请重新输入密钥')
        if(action==='test'){
          await requestDirect(service,[{role:'user',text:'ping'}],undefined,token)
          return Alert.alert('连接成功',service.name)
        }
        if(action==='pull'){
          const result=await client.tool({kind:'pullServiceKey',id:service.id,baseUrl:service.baseUrl})
          token=result.key
        }else if(action==='push'){
          token=token || await serviceKey(service.id) || ''
          if(!token)throw Error('请先填写 API Key')
          await client.tool({kind:'pushServiceKey',service,key:token})
        }else if(action==='sync'||remote && control){
          await client.tool({kind:'saveService',service})
        }
        await direct.saveModel(service,token)
      }
      select()
    }catch(e){Alert.alert(action==='test'?'连接失败':'操作失败',(e as Error).message)}
    finally{wait(false)}
  }
  function field(title:string,id:'name'|'baseUrl'|'models'|'key',hint:string){
    if(!draft)return
    const value=id==='key'?secret:id==='models'?names:draft[id]
    return <>
      <View style={line}/>
      <View style={row}>
        <Text style={s.text}>{title}</Text>
        <TextInput accessibilityLabel={title} placeholder={hint} placeholderTextColor={colors.dim}
          editable={editable || id==='key'} value={value} secureTextEntry={id==='key'} multiline={id==='models'}
          autoCapitalize="none" autoCorrect={false} keyboardType={id==='baseUrl'?'url':'default'}
          style={[s.muted,{flex:1,textAlign:'right',color:colors.soft}]}
          onChangeText={v=>id==='key'?change(v):id==='models'?models(v):set({...draft,[id]:v})}/>
      </View>
    </>
  }
  return <KeyboardPadding style={{flex:1}}>
    <View style={[s.top,{paddingHorizontal:12}]}>
      <Tap style={{width:80}} accessibilityLabel="返回" onPress={()=>draft?select():back()}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>{draft?saved?'编辑服务':'添加服务':'模型服务'}</Text>
      <View style={{width:80}}>{!draft && <Tap style={s.tap} onPress={()=>select({id:serviceId(),name:'',baseUrl:'',models:[],
        protocol:'openai-responses',credentialType:'bearer'})}><Text style={[s.muted,{color:colors.green}]}>＋ 添加服务</Text></Tap>}</View>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:14,gap:12}}>
      <View style={s.row}>
        <Icon name="arrow.triangle.2.circlepath" size={15} color={colors.green}/>
        <Text style={[s.muted,{flex:1}]}>与 Mac 同步</Text><Text style={s.caption}>{status}</Text>
      </View>
      {!draft && !direct.models.length && <EmptyState icon="square.3.layers.3d" title="暂无模型服务" detail="点右上角添加服务，或连接 Mac 同步。"/>}
      {!draft?direct.models.map(m=><Pressable key={m.id} onPress={()=>select(m)} style={[card,{gap:12,paddingVertical:15}]}>
        <View style={s.row}>
          <Text style={[s.title,{flex:1}]}>{m.name}</Text>
          <Text style={s.caption}>{protocols[m.protocol]}</Text><Icon name="chevron.right" size={12} color={colors.dim}/>
        </View>
        <Text style={s.muted}>Base URL　{m.baseUrl}</Text>
        <View style={[s.row,{flexWrap:'wrap'}]}>{m.models.map(id=><Text key={id} style={{backgroundColor:colors.idleRow,
          color:colors.blue,fontSize:12,paddingHorizontal:8,lineHeight:22,borderRadius:5,overflow:'hidden'}}>{id}</Text>)}</View>
        <View style={line}/>
        <View style={s.row}><Icon name="key" size={15} color={m.hasKey?colors.green:colors.secondary}/>
          <Text style={[s.caption,{flex:1}]}>{m.source==='local'?'本机 · ':''}{m.hasKey?'已配置密钥':m.hasRemoteKey?'仅同步配置，密钥需控制权限单独同步':'未配置密钥'}</Text>
          {m.isDefault && <Text style={s.caption}>默认</Text>}
        </View>
      </Pressable>):<>
        <View style={card}>
          {Object.entries(protocols).map(([id,label])=><Pressable key={id} disabled={!editable} style={row} onPress={()=>set({...draft,
            protocol:id as PhoneService['protocol'],credentialType:id==='anthropic-messages'?'api-key':'bearer'})}>
            <Text style={[s.text,{flex:1}]}>{label}</Text>
            {draft.protocol===id && <Icon name="checkmark" size={16} color={colors.green}/>}
          </Pressable>)}
          {draft.protocol==='anthropic-messages' && <View style={row}>
            {(['api-key','bearer'] as const).map(value=><Pressable disabled={!editable} key={value} style={[s.tap,{flex:1}]}
              onPress={()=>set({...draft,credentialType:value})}>
              <Text style={{color:draft.credentialType===value?colors.green:colors.soft}}>{value==='api-key'?'x-api-key':'Bearer'}</Text>
            </Pressable>)}
          </View>}
          {field('服务名称','name','服务名称')}
          {field('Base URL','baseUrl','https://…/v1')}
          {field('API Key','key',saved?.hasKey && !moved?'•••••••• · 存本机钥匙串':'输入密钥')}
          {field('模型','models','每行一个模型 ID')}
        </View>
        <Text style={s.caption}>{moved?'地址已改变，请重新填写密钥。':'密钥保存在本机钥匙串，只有单独同步密钥时才会传给 Mac。'}</Text>
        <Button quiet disabled={!ready} title="测试连接" onPress={()=>perform('test')}/>
        <Button disabled={!ready} title={remote && control?'保存并同步配置':'保存并设为默认'} onPress={()=>perform('save')}/>
        {control && <>
          {!remote && <Button quiet disabled={!ready} title="同步配置到 Mac" onPress={()=>perform('sync')}/>}
          {saved?.hasRemoteKey && !moved && <Button quiet disabled={!ready} title="从 Mac 同步密钥" onPress={()=>perform('pull')}/>}
          <Button quiet disabled={!ready || !secret && (!saved?.hasKey || !!moved)} title="同步配置和密钥到 Mac" onPress={()=>perform('push')}/>
        </>}
        {saved && editable && <Button quiet danger disabled={busy} title="删除服务" onPress={()=>Alert.alert('删除服务？',
          remote?'将从 Mac 和本机删除此服务及密钥。':saved.name,[{text:'取消',style:'cancel'},
          {text:'删除',style:'destructive',onPress:()=>perform('delete')}])}/>}
      </>}
    </ScrollView>
  </KeyboardPadding>
}
