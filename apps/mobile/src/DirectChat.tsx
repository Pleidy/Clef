import { useRef, useState } from 'react'
import { Alert, Image, Keyboard, Pressable, Text, TextInput, View } from 'react-native'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync } from 'expo-image-picker'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Client } from './client'
import type { Direct, DirectModel, LocalChat } from './direct'
import { Avatar } from './Avatar'
import { ComposerCard } from './ComposerCard'
import { EphemeralChat } from './EphemeralChat'
import { Response } from './Markdown'
import { Prompt, ReplyBody, ReplyFooter } from './MessageTools'
import { Reader } from './Reader'
import { Running } from './Running'
import { Option, Sheet } from './Sheet'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'
import { composerInset } from './layout'

export function deleteDirect(direct:Direct,chat:LocalChat){
  Alert.alert('永久删除会话？',chat.title,[{text:'取消',style:'cancel'},{text:'删除',style:'destructive',onPress:()=>direct.remove(chat)}])
}

export function DirectChat({client,direct,chat,model,selected,choose,mac,settings}:{
  client:Client,direct:Direct,chat?:LocalChat,model?:DirectModel,selected?:string,choose?(choice:{id:string,model:string}):void,mac?():void,settings():void
}){
  const [text,edit]=useState('')
  const [photo,attach]=useState<string>()
  const [menu,show]=useState('')
  const input=useRef<React.ComponentRef<typeof TextInput>>(null)
  const position=useRef({}).current
  const [history]=useState(()=>new Set(chat?.messages.filter(m=>m.role==='assistant').map(m=>m.id)))
  const safe=useSafeAreaInsets()
  const selection=chat?.model ?? selected
  const name=selection && model?.models.includes(selection)?selection:model?.models[0]
  const request=chat && direct.requests.get(chat.id)
  const close=()=>show('')
  const back=()=>direct.open()
  function send(){
    if(!model)return
    Keyboard.dismiss()
    const target=chat ?? direct.create(model.id)
    target.model=name
    void direct.send(target,model,text.trim(),photo?[photo]:undefined)
    edit('')
    attach(undefined)
  }
  async function pick(camera:boolean){
    close()
    if(camera && !(await requestCameraPermissionsAsync()).granted)return Alert.alert('请在系统设置中允许访问相机')
    const take=camera?launchCameraAsync:launchImageLibraryAsync
    const image=await take({mediaTypes:['images'],base64:true,quality:.85})
    if(!image.canceled)attach(image.assets[0].base64!)
  }
  return <>
    {chat && (chat===direct.temporary?<EphemeralChat back={back} reset={()=>direct.create(chat.modelId,true)}/>:
      <View style={[s.top,{paddingHorizontal:8}]}>
        <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
        <Text style={[s.navTitle,{flex:1}]} numberOfLines={1}>{chat.title}</Text>
        <Tap style={s.navButton} accessibilityLabel="会话详情" onPress={()=>show('会话详情')}><Icon name="ellipsis"/></Tap>
      </View>)}
    {chat?<Reader position={position} latest={chat.messages.at(-1)?.id ?? ''}>
      {chat.messages.map(m=>m.role==='user'?<View key={m.id} style={{gap:6}}>
        {m.images?.map((data,i)=><Image key={i} source={{uri:'data:image/jpeg;base64,'+data}}
          style={{width:160,height:160,borderRadius:8,alignSelf:'flex-end'}}/>)}
        {!!m.text && <Prompt id={m.id} text={m.text}/>}
        {!!m.error && <View style={[s.row,{justifyContent:'flex-end'}]}>
          <Text style={s.caption}>{m.error}</Text>
          {m===chat.messages.at(-1) && model && <Tap style={s.tap} onPress={()=>void direct.send(chat,model)}><Text style={s.kicker}>重试</Text></Tap>}
        </View>}
      </View>:<View key={m.id} style={{gap:6}}>
        <View style={[s.row,{gap:7}]}><Avatar size={26} route={model?.protocol==='anthropic-messages'?'claude':model?.name}/>
          <Text numberOfLines={1} style={[s.caption,{flexShrink:1}]}>{model?model.name+' · '+name:'模型服务'}</Text></View>
        <View style={{backgroundColor:colors.surface,borderRadius:8,paddingHorizontal:12,paddingVertical:10,gap:8}}>
          <ReplyBody id={m.id} text={m.text} defaultExpanded={!history.has(m.id)}><Response text={m.text}/></ReplyBody>
        </View>
        <ReplyFooter text={m.text} actions={{insert:()=>{edit(t=>[t,m.text].filter(Boolean).join('\n'));input.current?.focus()}}}/>
      </View>)}
      {request && <Running key="running" label="思考中"/>}
    </Reader>:<>
      <View style={{flex:1,alignItems:'center',justifyContent:'center',gap:14}}>
        <Image source={require('../icon.png')} style={{width:68,height:68,borderRadius:14}}/>
        <Text style={{fontSize:22,fontWeight:'600',color:colors.ink}}>想聊点什么？</Text>
        <Text style={[s.muted,{textAlign:'center',lineHeight:24}]}>直接发送文字、图片或语音{'\n'}无需选择项目或连接电脑</Text>
      </View>
      <View style={[s.row,{justifyContent:'center',height:52,gap:6}]}>
        <Icon name="folder" size={14} color={colors.muted}/><Text style={s.caption}>切换到 Task，选择项目后使用电脑上的 CLI</Text>
      </View>
    </>}
    <View style={{backgroundColor:colors.rail,paddingBottom:chat?composerInset(safe.bottom):0}}>
      <ComposerCard client={client} id={chat?.id ?? 'direct'} direct input={input} connection={settings}
        stopDirect={request?()=>request.abort():undefined} disabled={!model?.hasKey || !name || !text.trim() && !photo} send={send}
        field={{value:text,placeholder:'发消息…',onChangeText:edit}}
        attachments={photo && <Pressable accessibilityLabel="移除图片" onPress={()=>attach(undefined)} style={{alignSelf:'flex-start'}}>
          <Image source={{uri:'data:image/jpeg;base64,'+photo}} style={[s.draft,{width:68}]}/>
          <View style={s.draftRemove}><Icon name="xmark.circle.fill" size={18}/></View>
        </Pressable>}
        add={<Tap accessibilityLabel="添加图片" style={[s.navButton,{width:34}]} onPress={()=>show('添加图片')}><Icon name="plus.circle" size={28}/></Tap>}>
        <Tap style={[s.model,{gap:5}]} disabled={!!request} onPress={()=>show('选择模型')}>
          <Text style={s.modelName} numberOfLines={1}>模型服务 · {name ?? '选择模型'}</Text>
          <Icon name="chevron.right" size={11} color={colors.muted}/>
        </Tap>
      </ComposerCard>
    </View>
    {!!menu && <Sheet title={menu} close={close}>
      {menu==='选择模型'?<>
        {direct.models.filter(m=>m.hasKey).flatMap(m=>m.models.map(id=><Option key={m.id+id} title={id} detail={m.name} selected={model===m && name===id} onPress={()=>{
          if(chat){chat.modelId=m.id;chat.model=id;direct.save(chat)}else choose?.({id:m.id,model:id})
          close()
        }}/>))}
        {mac && <Option title="Mac 模型" icon="desktopcomputer" next onPress={()=>{close();mac()}}/>}
        <Option next title="模型服务设置" onPress={()=>{close();settings()}}/>
      </>:menu==='添加图片'?<>
        <Option icon="photo" title="照片" onPress={()=>void pick(false)}/>
        <Option icon="camera" title="拍照" onPress={()=>void pick(true)}/>
      </>:chat && <>
        <Option title={chat.pinned?'取消置顶':'置顶聊天'} onPress={()=>{chat.pinned=!chat.pinned;direct.save(chat);close()}}/>
        <Option title={chat.archived?'取消归档':'归档会话'} onPress={()=>{chat.archived=!chat.archived;direct.save(chat);back()}}/>
        <Option title="永久删除" onPress={()=>deleteDirect(direct,chat)}/>
      </>}
    </Sheet>}
  </>
}
