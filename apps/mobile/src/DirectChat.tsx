import { exportChat } from './backup'
import { VoiceChat } from './VoiceChat'
import { memo, useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Image, Keyboard, Pressable, Text, TextInput, View, useColorScheme } from 'react-native'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync } from 'expo-image-picker'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Execution } from '@clef/contracts'
import type { ApprovalMode } from './permissions'
import type { Client } from './client'
import { BookmarkPicker } from './Bookmarks.tsx'
import { addBookmark } from './bookmarks'
import { Handoff } from './Handoff'
import { handoffSummary, directImageUri, type ChatIndex, type DirectDraft, defaultServiceModel, directModelCapability, shownModels, type Direct, type DirectMessage, type DirectChoice, type DirectModel, type LocalChat } from './direct'
import { Avatar } from './Avatar'
import { ComposerCard } from './ComposerCard'
import { DirectModelSheet } from './DirectModelSheet'
import { EphemeralChat } from './EphemeralChat'
import { Response } from './Markdown'
import { MessageActions } from './ChatMenus'
import { useDismissal } from './Motion'
import { Prompt, ReplyBody, ReplyFooter, useCopy, type MessageMenu } from './MessageTools'
import { Reader } from './Reader'
import { image, pick, preview, storage } from './storage'
import { haptic } from './haptic'
import { anchorAt, MenuItem, Option, Sheet } from './Sheet'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'
import { composerInset, type MessageAnchor } from './layout'

export function deleteDirect(direct:Direct,chat:ChatIndex){
  Alert.alert('永久删除会话？',chat.title,[{text:'取消',style:'cancel'},{text:'删除',style:'destructive',onPress:()=>direct.remove(chat)}])
}

function ModelLabel({model,name}:{model?:DirectModel,name?:string}){
  const route=model?.protocol==='anthropic-messages'?'claude':
    model && /openai/i.test(model.name+' '+model.baseUrl)?'codex':undefined
  return <View style={[s.row,{gap:7}]}>
    {route?<Avatar size={26} route={route}/>:<View style={{width:26,height:26,borderRadius:6,alignItems:'center',justifyContent:'center',backgroundColor:colors.serviceCloud}}>
      <Icon name="cloud" size={17} color={colors.onPrimary}/>
    </View>}
    <Text numberOfLines={1} style={[s.caption,{flexShrink:1}]}>{model?.name ?? '模型服务'}{name && ' · '+name}</Text>
  </View>
}

function Thought({text,startedAt,durationMs=0}:{text?:string,startedAt?:number,durationMs?:number}){
  const active=startedAt!=null
  const [open,toggle]=useState(active)
  const [seconds,tick]=useState(()=>Math.floor((active?Date.now()-startedAt:durationMs)/1000))
  useEffect(()=>{
    if(startedAt==null)return
    const timer=setInterval(()=>tick(Math.floor((Date.now()-startedAt)/1000)),1000)
    return ()=>clearInterval(timer)
  },[startedAt])
  return <View style={{gap:8}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} style={[s.row,{gap:6}]} onPress={()=>toggle(!open)}>
      {active && <ActivityIndicator color={colors.green} size="small"/>}
      <Text style={{fontSize:14,color:colors.soft}}>{active?'思考中':'已思考'} {seconds} 秒</Text>
      <Icon name={open?'chevron.down':'chevron.right'} size={11} color={colors.soft}/>
    </Pressable>
    {open && !!text && <Text selectable style={{fontSize:14,lineHeight:21,color:colors.muted,paddingLeft:10,borderLeftWidth:2,borderColor:colors.line}}>{text}</Text>}
  </View>
}

function LiveReply({direct,id,model,name}:{direct:Direct,id:string,model?:DirectModel,name?:string}){
  const [,refresh]=useReducer(n=>n+1,0)
  useEffect(()=>direct.subscribe(id,refresh),[direct,id])
  const live=direct.live.get(id)
  if(!live)return null
  return <View style={{gap:6}}>
    <ModelLabel model={model} name={name}/>
    <ReplyBody id={live.messageId} text="" header={(!live.text || !!live.thinking) && <Thought text={live.thinking} startedAt={live.startedAt}/>}>
      {!!live.text && <Text style={s.response}>{live.text}<Text style={{color:colors.green}}>▏</Text></Text>}
    </ReplyBody>
  </View>
}

async function regenerate(direct:Direct,chat:LocalChat,message:DirectMessage){
  if(direct.requests.has(chat.id))return
  const error=await direct.regenerate(chat,message)
  if(error && error!=='已停止')Alert.alert('重新生成失败',error)
}

type Popup={message:DirectMessage,anchor?:MessageAnchor}
const Message=memo(function Message({direct,chat,message:m,model,name,expanded,popup,rollback,retry}:{
  direct:Direct,chat:LocalChat,message:DirectMessage,model?:DirectModel,name?:string,expanded:boolean,
  popup(value:Popup):void,rollback(message:DirectMessage):void,retry:boolean
}){
  const menu:MessageMenu=(_,event,bubble)=>popup({message:m,anchor:{message:event?anchorAt(event):{x:24,y:120},bubble}})
  if(m.kind==='divider')return <Pressable style={[s.row,{paddingVertical:10}]} accessibilityHint="撤销清除上下文"
    onPress={()=>direct.divider(chat,m.id)}>
    <View style={[s.line,{flex:1}]}/><Text style={s.caption}>已清除上下文 · 以下为新对话</Text><View style={[s.line,{flex:1}]}/>
  </Pressable>
  if(m.role==='user')return <View style={{gap:6}}>
    {m.images?.map((data,i)=><Pressable key={i} style={{alignSelf:'flex-end'}} onLongPress={e=>{haptic('light');menu(m.text,e)}}>
      <Image source={{uri:directImageUri(data)}} style={{width:160,height:160,borderRadius:8}}/>
    </Pressable>)}
    {!!m.text && <Prompt direct id={m.id} text={m.text} onMenu={menu}/>}
    {!!m.error && <View style={s.row}>
      <Text style={[s.caption,{flex:1,textAlign:'right'}]}>{m.error}</Text>
      {retry && model && <Tap style={s.tap} onPress={()=>void direct.send(chat,model)}><Text style={s.kicker}>重试</Text></Tap>}
    </View>}
  </View>
  return <View style={{gap:6}}>
    <ModelLabel model={model} name={name}/>
    <ReplyBody id={m.id} text={m.text} defaultExpanded={expanded}
      header={!!m.thinking && <Thought text={m.thinking} durationMs={m.durationMs}/>}>
      <Response text={m.text} onMenu={menu}/>
    </ReplyBody>
    <ReplyFooter text={m.text} endedAt={m.createdAt} actions={{rollback:()=>rollback(m),
      regenerate:()=>void regenerate(direct,chat,m)}}/>
  </View>
})

function Usage({chat}:{chat:LocalChat}){
  let input=0,output=0,cached=0
  for(const {usage} of chat.messages)if(usage){
    input+=usage.input
    output+=usage.output
    cached+=usage.cached ?? 0
  }
  return <View style={{backgroundColor:colors.surface,borderRadius:12,padding:14,gap:6}}>
    <Text style={s.text}>Token 用量</Text>
    <Text style={s.caption}>输入 {input}　输出 {output}　缓存命中 {cached}</Text>
  </View>
}

export function DirectChat({pop,shortcuts,client,direct,chat,model,selected,choose,macInitial,macSession,switchMac,settings}:{
  pop?():void,shortcuts?:React.ReactNode,client:Client,direct:Direct,chat?:LocalChat,model?:DirectModel,selected?:DirectChoice,choose?(choice:DirectChoice):void,settings():void
  macInitial?:Execution,macSession?:boolean,switchMac?(value:Execution,permission?:ApprovalMode):void
}){
  const draftKey=chat?.id ?? 'chat'
  const [{text,images=[]},setDraft]=useState<DirectDraft>(()=>direct.drafts.get(draftKey) ?? {text:''})
  const change=useCallback((fields:Partial<DirectDraft>)=>{
    setDraft(direct.setDraft(draftKey,{text:'',...direct.drafts.get(draftKey),...fields}))
  },[direct,draftKey])
  const [menu,show]=useState('')
  const [value,enter]=useState('')
  const [popup,setPopup]=useState<Popup>()
  const [search,toggleSearch]=useState(false)
  const web=chat?!!chat.webSearch:search
  const tint=web?colors.green:colors.soft
  const {modal,dismiss}=useDismissal()
  const {copy,notice,notify}=useCopy()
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
  const live=chat && direct.live.get(chat.id)
  const replacing=live && chat?.messages.some(m=>m.id===live.messageId)
  const close=()=>show('')
  const back=pop ?? (()=>direct.open())
  const confirmRollback=useCallback((message:DirectMessage)=>{
    if(!chat)return
    haptic('warning')
    const previous=chat.messages[chat.messages.indexOf(message)-1]
    const targetId=message.role==='assistant' && previous?.role==='user'?previous.id:message.id
    Alert.alert('回退到此处？','将删除此条及之后的对话记录。',[
      {text:'取消',style:'cancel'},{text:'回退',style:'destructive',onPress:()=>{
        const removed=direct.rollback(chat,targetId)
        if(removed?.role==='user' && removed.text && !direct.drafts.get(chat.id)?.text.trim())change({text:removed.text})
      }},
    ])
  },[direct,chat,change])
  function apply(choice:DirectChoice){
    if(!chat)return choose?.(choice)
    direct.remember(bucket,choice)
    chat.modelId=choice.id
    chat.model=choice.model
    chat.effort=choice.effort
    chat.fast=choice.fast
    direct.save(chat)
  }
  const dark=useColorScheme()==='dark'
  function share(format:'md'|'png',message?:DirectMessage){
    dismiss(()=>{
      close()
      setPopup(undefined)
      void exportChat(chat!,format,dark,message).catch(e=>Alert.alert('分享失败',e.message))
    })
  }
  const voice=!request && model?.hasKey && name?()=>{
    Keyboard.dismiss()
    close()
    const target=chat ?? direct.create(model.id)
    target.model=name
    target.effort=effort
    target.fast=fast
    target.webSearch=web
    direct.voiceMode(true)
  }:undefined
  function send(){
    if(!model)return
    if(model.hasKey && name)direct.remember(bucket,{id:model.id,model:name,effort,fast})
    Keyboard.dismiss()
    const target=chat ?? direct.create(model.id)
    target.model=name
    target.effort=effort
    target.fast=fast
    target.webSearch=web
    void direct.send(target,model,text.trim(),images.length?images:undefined,draftKey)
    setDraft({text:''})
  }
  async function attach(source:'camera'|'library'|'paste'|'files'){
    close()
    try{
      if(source==='files'){
        const files=await pick('files')
        if(!files.length)return
        try{
          let total=0
          const parts=[]
          for(const file of files){
            if('error' in file)throw Error(file.error)
            if(!/\.(txt|md|markdown|json|log|csv)$/i.test(file.name ?? ''))throw Error('请选择文本文件')
            total+=file.size
            if(total>512*1024)throw Error('文本文件合计不能超过 512 KB')
            parts.push(file.name+'\n'+await image(file).text())
          }
          change({text:[text,...parts].filter(Boolean).join('\n\n')})
        }finally{for(const file of files)if('file' in file)storage.remove(file)}
        return
      }
      if(images.length>=4)return Alert.alert('最多添加 4 张图片')
      if(source==='paste'){
        const photo=await preview().pasteImage()
        try{change({images:[...images,await preview().directPhoto(image(photo).uri)]})}
        finally{storage.remove(photo)}
        return
      }
      if(source==='camera' && !(await requestCameraPermissionsAsync()).granted)return Alert.alert('请在系统设置中允许访问相机')
      const result=source==='camera'?await launchCameraAsync({mediaTypes:['images'],quality:.78}):
        await launchImageLibraryAsync({mediaTypes:['images'],quality:.78,allowsMultipleSelection:true,selectionLimit:4-images.length})
      for(const asset of result.assets ?? []){
        const photo=await preview().directPhoto(asset.uri)
        change({images:[...direct.drafts.get(draftKey)?.images ?? [],photo]})
      }
    }catch(e){Alert.alert('导入失败',(e as Error).message)}
  }
  const clearContext=chat && !request && <Option icon="scissors" title="清除上下文" onPress={()=>{direct.divider(chat);close()}}/>
  if(direct.voice && chat && model)return <VoiceChat direct={direct} chat={chat} model={model}/>
  return <>
    {chat && (chat===direct.temporary?<EphemeralChat back={back} details={()=>show('会话详情')} reset={()=>direct.create(chat.modelId,true,direct.resolveChoice('ephemeral'))}/>:
      <View style={[s.top,{paddingHorizontal:8,backgroundColor:colors.chatTop}]}>
        <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
        <Text style={[s.navTitle,{flex:1}]} numberOfLines={1}>{chat.title}</Text>
        <Tap style={s.navButton} accessibilityLabel="会话详情" onPress={()=>show('会话详情')}><Icon name="ellipsis"/></Tap>
      </View>)}
    {chat?<Reader jump={direct.jump} position={position} latest={(!replacing && live?.messageId) || chat.messages.at(-1)?.id || ''}>
      {chat.messages.map(m=>{
        const service=m.choice?direct.models.find(d=>d.id===m.choice?.id):model
        const label=m.choice?.model ?? name
        if(m.id===live?.messageId)return <LiveReply key={m.id} direct={direct} id={chat.id} model={service} name={label}/>
        return <Message key={m.id} direct={direct} chat={chat} message={m} model={service} name={label} expanded={!history.has(m.id)}
          popup={setPopup} rollback={confirmRollback} retry={!request && !!m.error && m===chat.messages.at(-1) && !!model?.hasKey && !!name}/>
      })}
      {live && !replacing && <LiveReply key={live.messageId} direct={direct} id={chat.id} model={model} name={name}/>}
    </Reader>:<>
      <View style={{flex:1,alignItems:'center',justifyContent:'center',gap:14}}>
        <Image source={require('../icon.png')} style={{width:68,height:68,borderRadius:14}}/>
        <Text style={{fontSize:22,fontWeight:'600',color:colors.ink}}>想聊点什么？</Text>
        <Text style={[s.muted,{textAlign:'center',lineHeight:24}]}>直接发送文字、图片或语音{'\n'}无需选择项目或连接电脑</Text>
        {voice && <Tap style={[s.row,{height:40,borderRadius:20,paddingHorizontal:16,backgroundColor:colors.surface}]} onPress={voice}>
          <Icon name="waveform" color={colors.green}/><Text style={s.text}>语音对话</Text>
        </Tap>}
      </View>
      {shortcuts}
      <View style={[s.row,{justifyContent:'center',height:52,gap:6}]}>
        <Icon name="folder" size={14} color={colors.muted}/><Text style={s.caption}>切换到 Task，选择项目后使用电脑上的 CLI</Text>
      </View>
    </>}
    <View style={{backgroundColor:colors.rail,paddingBottom:chat?composerInset(safe.bottom):0}}>
      {!!notice && <Text style={s.caption} accessibilityLiveRegion="polite">{notice}</Text>}
      <ComposerCard client={client} id={chat?.id ?? 'direct'} direct input={input} connection={settings}
        stopDirect={request?()=>request.abort():undefined} disabled={!model?.hasKey || !name || !text.trim() && !images.length} send={send}
        field={{value:text,placeholder:'发消息…',onChangeText:text=>change({text})}}
        attachments={images.length>0 && <View style={s.row}>{images.map((photo,index)=>
          <Pressable key={photo} accessibilityLabel="移除图片" onPress={()=>change({images:images.filter((_,i)=>i!==index)})}>
            <Image source={{uri:directImageUri(photo)}} style={[s.draft,{width:68}]}/>
            <View style={s.draftRemove}><Icon name="xmark.circle.fill" size={18}/></View>
          </Pressable>)}</View>}
        add={<Tap accessibilityLabel="添加内容" style={[s.navButton,{width:34}]} onPress={()=>show('添加内容')}><Icon name="plus.circle" size={28}/></Tap>}>
        <View style={s.row}>
          <Tap style={[s.model,{gap:5,flex:1}]} disabled={!!request} onPress={()=>initial?show('选择模型'):settings()}>
            <Text style={s.modelName} numberOfLines={1}>{model && name?model.name+' · '+name:model?.hasKey?model.name+' · 请勾选模型':'选择模型'}</Text>
            {showFast && <Icon name="bolt.fill" size={12} color={colors.ink}/>}
            {effort && <Text style={s.modelName}>· {effort}</Text>}
            <Icon name="chevron.right" size={11} color={colors.muted}/>
          </Tap>
          {model && model.protocol!=='openai-chat' && <Pressable accessibilityRole="switch" accessibilityLabel="联网搜索"
            accessibilityState={{checked:web}} hitSlop={4} style={[s.row,{gap:4,paddingHorizontal:8,height:26,borderRadius:13,
              backgroundColor:web?colors.selection:colors.badge}]} onPress={()=>{
              if(chat){chat.webSearch=!web;direct.save(chat)}else toggleSearch(!web)
            }}>
            <Icon name="globe" size={13} color={tint}/><Text style={{fontSize:12,color:tint}}>联网</Text>
            <View style={{width:23,height:14,padding:2,borderRadius:7,backgroundColor:web?colors.green:colors.dim,alignItems:web?'flex-end':'flex-start'}}>
              <View style={{width:10,height:10,borderRadius:5,backgroundColor:colors.onPrimary}}/>
            </View>
          </Pressable>}
        </View>
      </ComposerCard>
    </View>
    {popup && <Sheet title={popup.anchor?'消息选项':'选择文字'} modal={modal} anchor={popup.anchor} full={!popup.anchor} close={()=>setPopup(undefined)}>
      {popup.anchor?<MessageActions copy={popup.message.text?()=>{setPopup(undefined);void copy(popup.message.text)}:undefined}
        bookmark={chat && popup.message.text?()=>{
          addBookmark(popup.message.text,{sourceKind:'direct',sourceTitle:chat.title,sourceSessionId:chat.id,sourceTurnId:popup.message.id})
          haptic('success');setPopup(undefined);notify('已收藏')
        }:undefined}
        select={()=>setPopup({message:popup.message})}>
        {chat && popup.message.role==='assistant' && !request && <MenuItem icon="arrow.clockwise" title="重新生成" onPress={()=>{
          setPopup(undefined)
          void regenerate(direct,chat,popup.message)
        }}/>}
        {popup.message.role==='assistant' && <>
          <MenuItem icon="doc.text" title="导出 Markdown" short="导出" onPress={()=>share('md',popup.message)}/>
          <MenuItem icon="photo" title="生成分享长图" short="长图" onPress={()=>share('png',popup.message)}/>
        </>}
        <MenuItem icon="arrow.uturn.backward" title="回退" danger onPress={()=>dismiss(()=>{
          setPopup(undefined)
          confirmRollback(popup.message)
        })}/>
      </MessageActions>:<Text selectable style={s.text}>{popup.message.text}</Text>}
    </Sheet>}
    {chat && menu==='转交给 Mac 执行'?<Handoff client={client} close={close} created={()=>direct.open()} summary={handoffSummary(chat.messages)}/>:
      menu==='引用收藏'?<Sheet title={menu} height="78%" scrollable={false} close={close}>
        <BookmarkPicker insert={body=>{change({text:[text,body].filter(Boolean).join('\n')});close()}}/>
      </Sheet>:menu==='选择模型' && initial?<DirectModelSheet client={client} direct={direct} initial={initial}
      close={close} apply={apply} macInitial={macInitial} macSession={macSession} switchMac={switchMac} settings={settings}/>:chat && (menu==='修改标题' || menu==='System Prompt')?
      <Sheet title={menu} close={close} disabled={menu==='修改标题' && !value.trim()} done={()=>{
        if(menu==='修改标题')chat.title=value.trim()
        else chat.systemPrompt=value.trim()
        direct.save(chat)
        close()
      }}>
        <TextInput autoFocus multiline={menu==='System Prompt'} style={[s.input,{backgroundColor:colors.surface},menu==='System Prompt' && {minHeight:130}]}
          value={value} onChangeText={enter}/>
      </Sheet>:!!menu && <Sheet title={menu} modal={modal} close={close}>
      {menu==='添加内容'?<>
        {voice && <Option icon="waveform" title="语音对话" onPress={()=>dismiss(voice)}/>}
        <Option icon="photo" title="照片" detail="最多 4 张" onPress={()=>dismiss(()=>void attach('library'))}/>
        <Option icon="camera" title="拍照" onPress={()=>dismiss(()=>void attach('camera'))}/>
        {preview().hasImage() && <Option icon="doc.on.clipboard" title="粘贴图片" onPress={()=>dismiss(()=>void attach('paste'))}/>}
        <Option icon="doc.text" title="导入文本文件" detail="最多 512 KB" onPress={()=>dismiss(()=>void attach('files'))}/>
        <Option icon="star" title="引用收藏" next onPress={()=>show('引用收藏')}/>
        {clearContext}
      </>:chat && <>
        {client.current && <Option icon="desktopcomputer" title="转交给 Mac 执行" next onPress={()=>show('转交给 Mac 执行')}/>}
        <Usage chat={chat}/>
        <Option icon="doc.text" title="导出 Markdown" onPress={()=>share('md')}/>
        <Option icon="photo" title="生成分享长图" onPress={()=>share('png')}/>
        <Option title="修改标题" next onPress={()=>{enter(chat.title);show('修改标题')}}/>
        <Option title="System Prompt" next onPress={()=>{enter(chat.systemPrompt ?? '');show('System Prompt')}}/>
        {clearContext}
        {chat!==direct.temporary && <>
          <Option title={chat.pinned?'取消置顶':'置顶聊天'} onPress={()=>{chat.pinned=!chat.pinned;direct.save(chat);close()}}/>
          <Option title={chat.archived?'取消归档':'归档会话'} onPress={()=>{chat.archived=!chat.archived;direct.save(chat);back()}}/>
          <Option title="永久删除" onPress={()=>deleteDirect(direct,chat)}/>
        </>}
      </>}
    </Sheet>}
  </>
}
