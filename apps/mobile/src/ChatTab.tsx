import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PersonaShortcuts } from './Personas.tsx'
import { Composer } from './Composer'
import { DirectChat } from './DirectChat'
import type { ToolsPage } from './ChatTools'
import type { Client } from './client'
import { defaultServiceModel, type Direct } from './direct'
import { composerExecution } from './permissions'
import { temporary } from './ProjectPicker'
import { launchKey } from './tasks'
import { KeyboardPadding } from './Motion'
import { colors } from './theme'
import { Button, s } from './ui'

export function ChatTab({active,client,direct,settings,pair,tools,connection,openQuota}:{
  active:boolean,client:Client,direct:Direct,settings():void,pair():void,tools(page:ToolsPage):void,connection():void,openQuota():void
}){
  const [mode,set]=useState<'Chat'|'Task'>('Chat')
  const mac=direct.prefs.chatMode==='mac'
  const choice=direct.resolveChoice('chat')
  const model=direct.models.find(m=>m.id===choice?.id) ?? direct.defaultModel
  const switchToDirect=()=>direct.rememberChatMode('direct')
  const chat=mode==='Chat'
  const safe=useSafeAreaInsets()
  if(!active)return null
  const macKey=launchKey(temporary,true)
  const macDraft=client.local.drafts[macKey] ?? {text:''}
  return <KeyboardPadding bottom={safe.bottom+50} style={{flex:1}}>
    <View style={[s.top,{justifyContent:'center'}]}>
      <View style={[s.row,{backgroundColor:colors.disabled,padding:3,gap:0,borderRadius:10}]}>
        {(['Chat','Task'] as const).map(name=><Pressable key={name} onPress={()=>set(name)}
          accessibilityState={{selected:mode===name}} style={{width:76,height:30,alignItems:'center',justifyContent:'center',
            borderRadius:7,backgroundColor:mode===name?colors.surface:undefined}}>
          <Text style={[s.muted,{fontWeight:'600',color:mode===name?colors.green:colors.soft}]}>{name}</Text>
        </Pressable>)}
      </View>
    </View>
    {chat && !mac && (model || direct.drafts.has('chat'))?<DirectChat shortcuts={<PersonaShortcuts direct={direct} settings={settings}/>} client={client} direct={direct} model={model} selected={choice} choose={value=>direct.remember('chat',value)}
      macInitial={composerExecution(client.local.catalog,macDraft,undefined,client.local.lastModel?.chat)}
      switchMac={client.online?(execution,permission)=>{
        const saved={execution,selectedProfile:execution.profile,requestedPermission:permission}
        client.rememberModel('chat',saved)
        client.draft(macKey,{...macDraft,project:temporary,...saved})
        direct.rememberChatMode('mac')
      }:undefined} settings={settings}/>:
      (chat?client.online:client.current)?<Composer openQuota={openQuota} key={mode} inTab lightChat={chat} client={client} connection={connection} tools={tools}
        direct={direct} directInitial={choice ?? (model && {id:model.id,model:defaultServiceModel(model)})} settings={settings}
        switchDirect={chat && model ? choice=>{direct.remember('chat',choice);switchToDirect()} : undefined}/>:
        <View style={{flex:1,alignItems:'center',justifyContent:'center',gap:16}}>
          <Text style={s.muted}>{chat?'使用模型服务，或连接电脑开始聊天':'配对电脑后即可选择项目并执行任务'}</Text>
          {chat && <Button title="去配置模型服务" onPress={()=>{switchToDirect();settings()}}/>}
          {chat && mac && model && <Button title="使用模型服务" onPress={switchToDirect}/>}
          <Button quiet={chat} title={client.current?'连接电脑':'去配对电脑'} onPress={client.current?connection:pair}/>
        </View>}
  </KeyboardPadding>
}
