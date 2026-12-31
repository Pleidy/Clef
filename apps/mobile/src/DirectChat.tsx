import { useRef, useState } from 'react'
import { Alert, Image, Keyboard, Pressable, Text, TextInput, View } from 'react-native'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync } from 'expo-image-picker'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Execution } from '@clef/contracts'
import type { ApprovalMode } from './permissions'
import type { Client } from './client'
import { defaultServiceModel, directModelCapability, shownModels, type Direct, type DirectMessage, type DirectChoice, type DirectModel, type LocalChat } from './direct'
import { Avatar } from './Avatar'
import { ComposerCard } from './ComposerCard'
import { DirectModelSheet } from './DirectModelSheet'
import { EphemeralChat } from './EphemeralChat'
import { Response } from './Markdown'
import { MessageActions } from './ChatMenus'
import { useDismissal } from './Motion'
import { Prompt, ReplyBody, ReplyFooter, useCopy, type MessageMenu } from './MessageTools'
import { Reader } from './Reader'
import { ThinkingBubble } from './Running'
import { anchorAt, MenuItem, Option, Sheet } from './Sheet'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'
import { composerInset, type MessageAnchor } from './layout'

export function deleteDirect(direct:Direct,chat:LocalChat){
  Alert.alert('永久删除会话？',chat.title,[{text:'取消',style:'cancel'},{text:'删除',style:'destructive',onPress:()=>direct.remove(chat)}])
}

export function DirectChat({client,direct,chat,model,selected,choose,macInitial,macSession,switchMac,settings}:{
  client:Client,direct:Direct,chat?:LocalChat,model?:DirectModel,selected?:DirectChoice,choose?(choice:DirectChoice):void,settings():void
  macInitial?:Execution,macSession?:boolean,switchMac?(value:Execution,permission?:ApprovalMode):void
}){
  const draftKey=chat?.id ?? 'chat'
  const [{text,photo},setDraft]=useState(()=>direct.drafts.get(draftKey) ?? {text:''})
  function change(fields:{text?:string,photo?:string}){
    const draft={text,photo,...fields}
    direct.drafts.set(draftKey,draft)
    setDraft(draft)
  }
  const edit=(text:string)=>change({text})
  const attach=(photo?:string)=>change({photo})
  const [menu,show]=useState('')
  const [popup,setPopup]=useState<{message:DirectMessage,anchor?:MessageAnchor}>()
  const {modal,dismiss}=useDismissal()
  const {copy,notice}=useCopy()
  const input=useRef<React.ComponentRef<typeof TextInput>>(null)
  const position=useRef({}).current
  const [history]=useState(()=>new Set(chat?.messages.filter(m=>m.role==='assistant').map(m=>m.id)))
  const safe=useSafeAreaInsets()
  const selection=chat ?? (selected?.id===model?.id?selected:undefined)
  const shown=model?shownModels(model):[]
  const current=selection?.model && shown.includes(selection.model)?selection:undefined
  const name=current?.model ?? shown[0]
  const {effort,fast}=current ?? {}
  const showFast=fast && model && name && directModelCapability(model,name,client.local.catalog,direct.capabilities.get(model.id)).fast
  const bucket=chat && chat===direct.temporary?'ephemeral':'chat'
  const fallback=direct.defaultModel
  const initial=model?.hasKey?{id:model.id,model:name,effort,fast}:fallback && {id:fallback.id,model:defaultServiceModel(fallback)}
  const request=chat && direct.requests.get(chat.id)
  const route=model?.protocol==='anthropic-messages'?'claude':model?.name
  const close=()=>show('')
  const back=()=>direct.open()
  const onMenu=(message:DirectMessage):MessageMenu=>(_,event,bubble)=>{
    setPopup({message,anchor:{message:event?anchorAt(event):{x:24,y:120},bubble}})
  }
  function confirmRollback(message:DirectMessage){
    if(!chat)return
    const previous=chat.messages[chat.messages.indexOf(message)-1]
    const targetId=message.role==='assistant' && previous?.role==='user'?previous.id:message.id
    Alert.alert('回退到此处？','将删除此条及之后的对话记录。',[
      {text:'取消',style:'cancel'},{text:'回退',style:'destructive',onPress:()=>{
        const removed=direct.rollback(chat,targetId)
        if(removed?.role==='user' && removed.text && !text.trim())edit(removed.text)
      }},
    ])
  }
  function apply(choice:DirectChoice){
    if(!chat)return choose?.(choice)
    direct.remember(bucket,choice)
    chat.modelId=choice.id
    chat.model=choice.model
    chat.effort=choice.effort
    chat.fast=choice.fast
    direct.save(chat)
  }
  function send(retry=false){
    if(!model)return
    if(model.hasKey && name)direct.remember(bucket,{id:model.id,model:name,effort,fast})
    if(retry && chat)return void direct.send(chat,model)
    Keyboard.dismiss()
    const target=chat ?? direct.create(model.id)
    target.model=name
    target.effort=effort
    target.fast=fast
    void direct.send(target,model,text.trim(),photo?[photo]:undefined,draftKey)
    setDraft({text:''})
  }
  async function pick(camera:boolean){
    close()
    if(camera && !(await requestCameraPermissionsAsync()).granted)return Alert.alert('请在系统设置中允许访问相机')
    const take=camera?launchCameraAsync:launchImageLibraryAsync
    const image=await take({mediaTypes:['images'],base64:true,quality:.85})
    if(!image.canceled)attach(image.assets[0].base64!)
  }
  return <>
    {chat && (chat===direct.temporary?<EphemeralChat back={back} reset={()=>direct.create(chat.modelId,true,direct.resolveChoice('ephemeral'))}/>:
      <View style={[s.top,{paddingHorizontal:8}]}>
        <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
        <Text style={[s.navTitle,{flex:1}]} numberOfLines={1}>{chat.title}</Text>
        <Tap style={s.navButton} accessibilityLabel="会话详情" onPress={()=>show('会话详情')}><Icon name="ellipsis"/></Tap>
      </View>)}
    {chat?<Reader position={position} latest={chat.messages.at(-1)?.id ?? ''}>
      {chat.messages.map(m=>m.role==='user'?<View key={m.id} style={{gap:6}}>
        {m.images?.map((data,i)=><Pressable key={i} style={{alignSelf:'flex-end'}} onLongPress={e=>onMenu(m)(m.text,e)}>
          <Image source={{uri:'data:image/jpeg;base64,'+data}} style={{width:160,height:160,borderRadius:8}}/>
        </Pressable>)}
        {!!m.text && <Prompt id={m.id} text={m.text} onMenu={onMenu(m)}/>}
        {!!m.error && <View style={[s.row,{alignItems:'center'}]}>
          <Text style={[s.caption,{flex:1,textAlign:'right'}]}>{m.error}</Text>
          {m===chat.messages.at(-1) && model?.hasKey && !!name && <Tap style={s.tap} onPress={()=>send(true)}><Text style={s.kicker}>重试</Text></Tap>}
        </View>}
      </View>:<View key={m.id} style={{gap:6}}>
        <View style={[s.row,{gap:7}]}><Avatar size={26} route={route}/>
          <Text numberOfLines={1} style={[s.caption,{flexShrink:1}]}>{model && name?model.name+' · '+name:model?.name ?? '模型服务'}</Text></View>
        <ReplyBody id={m.id} text={m.text} defaultExpanded={!history.has(m.id)}><Response text={m.text} onMenu={onMenu(m)}/></ReplyBody>
        <ReplyFooter text={m.text} endedAt={m.createdAt} actions={{rollback:()=>confirmRollback(m)}}/>
      </View>)}
      {request && <ThinkingBubble key="running" route={route} title={model?model.name+' · '+name:'模型服务'} label="思考中"/>}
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
      {!!notice && <Text style={s.caption} accessibilityLiveRegion="polite">{notice}</Text>}
      <ComposerCard client={client} id={chat?.id ?? 'direct'} direct input={input} connection={settings}
        stopDirect={request?()=>request.abort():undefined} disabled={!model?.hasKey || !name || !text.trim() && !photo} send={()=>send()}
        field={{value:text,placeholder:'发消息…',onChangeText:edit}}
        attachments={photo && <Pressable accessibilityLabel="移除图片" onPress={()=>attach(undefined)} style={{alignSelf:'flex-start'}}>
          <Image source={{uri:'data:image/jpeg;base64,'+photo}} style={[s.draft,{width:68}]}/>
          <View style={s.draftRemove}><Icon name="xmark.circle.fill" size={18}/></View>
        </Pressable>}
        add={<Tap accessibilityLabel="添加图片" style={[s.navButton,{width:34}]} onPress={()=>show('添加图片')}><Icon name="plus.circle" size={28}/></Tap>}>
        <Tap style={[s.model,{gap:5}]} disabled={!!request} onPress={()=>initial?show('选择模型'):settings()}>
          <Text style={s.modelName} numberOfLines={1}>{model && name?model.name+' · '+name:model?.hasKey?model.name+' · 请勾选模型':'选择模型'}</Text>
          {showFast && <Icon name="bolt.fill" size={12} color={colors.ink}/>}
          {effort && <Text style={s.modelName}>· {effort}</Text>}
          <Icon name="chevron.right" size={11} color={colors.muted}/>
        </Tap>
      </ComposerCard>
    </View>
    {popup && <Sheet title={popup.anchor?'消息选项':'选择文字'} modal={modal} anchor={popup.anchor} full={!popup.anchor} close={()=>setPopup(undefined)}>
      {popup.anchor?<MessageActions copy={popup.message.text?()=>{setPopup(undefined);void copy(popup.message.text)}:undefined}
        select={()=>setPopup({message:popup.message})}>
        <MenuItem icon="arrow.uturn.backward" title="回退" danger onPress={()=>dismiss(()=>{
          setPopup(undefined)
          confirmRollback(popup.message)
        })}/>
      </MessageActions>:<Text selectable style={s.text}>{popup.message.text}</Text>}
    </Sheet>}
    {menu==='选择模型' && initial?<DirectModelSheet client={client} direct={direct} initial={initial}
      close={close} apply={apply} macInitial={macInitial} macSession={macSession} switchMac={switchMac} settings={settings}/>:!!menu && <Sheet title={menu} close={close}>
      {menu==='添加图片'?<>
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
