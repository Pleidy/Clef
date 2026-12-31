import { useState } from 'react'
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { randomId } from './crypto'
import { requestDirect, type Direct, type DirectModel } from './direct'
import { KeyboardPadding } from './Motion'
import { colors } from './theme'
import { Button, Icon, s, Tap } from './ui'

const empty=():DirectModel=>({id:randomId(),name:'',baseUrl:'',model:'',protocol:'openai',isDefault:true})
const card={backgroundColor:colors.surface,borderRadius:10,paddingHorizontal:16}
const row=[s.row,{minHeight:58}]
const line={height:.5,backgroundColor:colors.line}

export function DirectModelSettings({direct,back}:{direct:Direct,back():void}){
  const [draft,set]=useState(()=>direct.defaultModel ?? empty())
  const [secret,change]=useState('')
  const [testing,test]=useState(false)
  const saved=direct.models.find(m=>m.id===draft.id)
  const ready=!!(draft.name.trim() && draft.baseUrl.trim() && draft.model.trim() && (secret || saved))
  function select(model:DirectModel){
    change('')
    set(model)
  }
  async function connect(){
    test(true)
    try{
      await requestDirect(draft,[{role:'user',text:'ping'}],undefined,secret)
      Alert.alert('连接成功',draft.name)
    }catch(e){Alert.alert('连接失败',(e as Error).message)}
    finally{test(false)}
  }
  function field(title:string,id:'name'|'baseUrl'|'model'|'key',hint:string){
    return <>
      <View style={line}/>
      <View style={row}>
        <Text style={s.text}>{title}</Text>
        <TextInput accessibilityLabel={title} placeholder={hint} placeholderTextColor={colors.dim}
          value={id==='key'?secret:draft[id]} secureTextEntry={id==='key'} autoCapitalize="none" autoCorrect={false}
          keyboardType={id==='baseUrl'?'url':'default'} style={[s.muted,{flex:1,textAlign:'right',color:colors.soft}]}
          onChangeText={v=>id==='key'?change(v):set({...draft,[id]:v})}/>
      </View>
    </>
  }
  return <KeyboardPadding style={{flex:1}}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>直连模型</Text>
      <Tap style={s.navButton} accessibilityLabel="新增模型" onPress={()=>select(empty())}><Icon name="plus"/></Tap>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:14,gap:12}}>
      {!!direct.models.length && <>
        <Text style={s.muted}>已配置模型</Text>
        <View style={card}>{direct.models.map((m,i)=><View key={m.id}>
          {i>0 && <View style={line}/>}
          <Pressable style={row} onPress={()=>select(m)}>
            <Text style={[s.text,{flex:1}]} numberOfLines={1}>{m.name}</Text>
            <Text style={s.muted}>{m.protocol==='openai'?'OpenAI 兼容':'Anthropic'}{m.isDefault?' · 默认':''}</Text>
            <Icon name={m.id===draft.id?'checkmark':'chevron.right'} size={14} color={m.id===draft.id?colors.green:colors.dim}/>
          </Pressable>
        </View>)}</View>
      </>}
      <Text style={s.muted}>{saved?.name ?? '新增模型'}</Text>
      <View style={card}>
        <View style={row}>
          <Text style={[s.text,{flex:1}]}>协议</Text>
          <View style={[s.row,{backgroundColor:colors.active,borderRadius:8,padding:3,gap:0}]}>
            {(['openai','anthropic'] as const).map(protocol=><Pressable key={protocol}
              onPress={()=>set({...draft,protocol})} style={{paddingHorizontal:10,paddingVertical:6,borderRadius:6,
                backgroundColor:draft.protocol===protocol?colors.surface:undefined}}>
              <Text style={[s.caption,{color:draft.protocol===protocol?colors.green:colors.soft}]}>{protocol==='openai'?'OpenAI 兼容':'Anthropic'}</Text>
            </Pressable>)}
          </View>
        </View>
        {field('服务名称','name','服务名称')}
        {field('Base URL','baseUrl','https://…/v1')}
        {field('API Key','key',saved?'•••••••• · 存本机钥匙串':'输入密钥')}
        {field('模型名','model','模型 ID')}
      </View>
      <Text style={s.caption}>手机直接连接模型服务，无需连接 Mac 或启动 CLI。</Text>
      <View style={[s.row,{marginTop:12}]}>
        <View style={{flex:2}}><Button quiet disabled={!ready||testing} title={testing?'测试中…':'测试连接'} onPress={connect}/></View>
        <View style={{flex:3}}><Button disabled={!ready} title="保存并设为默认" onPress={async()=>{
          try{await direct.saveModel(draft,secret);back()}catch(e){Alert.alert('保存失败',(e as Error).message)}
        }}/></View>
      </View>
      {saved && <Button quiet danger title="删除模型" onPress={()=>Alert.alert('删除模型？',saved.name,[
        {text:'取消',style:'cancel'},{text:'删除',style:'destructive',onPress:async()=>{
          await direct.deleteModel(saved.id)
          select(direct.defaultModel ?? empty())
        }},
      ])}/>}
    </ScrollView>
  </KeyboardPadding>
}
