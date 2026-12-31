import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Composer } from './Composer'
import { DirectChat } from './DirectChat'
import type { ToolsPage } from './ChatTools'
import type { Client } from './client'
import type { Direct } from './direct'
import { KeyboardPadding } from './Motion'
import { Option } from './Sheet'
import { colors } from './theme'
import { Button, s } from './ui'

export function ChatTab({active,client,direct,settings,pair,tools,connection}:{
  active:boolean,client:Client,direct:Direct,settings():void,pair():void,tools(page:ToolsPage):void,connection():void
}){
  const [mode,set]=useState<'Chat'|'Task'>('Chat')
  const [choice,choose]=useState<'mac'|{id:string,model:string}>()
  const model=choice==='mac'?undefined:direct.models.find(m=>m.id===choice?.id && m.hasKey) ?? direct.defaultModel
  const chat=mode==='Chat'
  const safe=useSafeAreaInsets()
  if(!active)return null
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
    {chat && model?<DirectChat client={client} direct={direct} model={model} selected={choice!=='mac'?choice?.model:undefined} choose={choose}
      mac={client.online?()=>choose('mac'):undefined} settings={settings}/>:
      (chat?client.online:client.current)?<Composer key={mode} inTab lightChat={chat} client={client} connection={connection} tools={tools}
        directChoices={chat && direct.models.filter(m=>m.hasKey).flatMap(m=>m.models.map(model=><Option key={m.id+model} title={model} detail={'模型服务 · '+m.name} onPress={()=>choose({id:m.id,model})}/>))}/>:
        <View style={{flex:1,alignItems:'center',justifyContent:'center',gap:16}}>
          <Text style={s.muted}>{chat?'使用模型服务，或连接电脑开始聊天':'配对电脑后即可选择项目并执行任务'}</Text>
          {chat && <Button title="去配置模型服务" onPress={()=>{choose(undefined);settings()}}/>}
          {chat && choice==='mac' && direct.defaultModel && <Button title="使用模型服务" onPress={()=>choose(undefined)}/>}
          <Button quiet={chat} title={client.current?'连接电脑':'去配对电脑'} onPress={client.current?connection:pair}/>
        </View>}
  </KeyboardPadding>
}
