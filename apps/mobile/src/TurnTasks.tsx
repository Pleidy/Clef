import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { ExternalAgent, ExternalTool } from '@clef/contracts'
import type { AgentTree, TurnChild } from './dispatch'
import type { Client } from './client'
import { NativeChat } from './DispatchPanel'
import { Response } from './Markdown'
import { Prompt } from './MessageTools'
import { Operations, recorded } from './Steps'
import { Button, Icon, s } from './ui'

type Props={client:Client,session:string}
type Page=AgentTree & {messages?:{role:string,text:string,tools?:ExternalTool[]}[],next?:number}
const labels={running:'进行中',completed:'已完成',stopped:'已停止',failed:'失败',missing:'没有留下记录'}

export function useAgents(client:Client,session:string,running:boolean,count:number) {
  const [tree,set]=useState<AgentTree>({agents:[]})
  useEffect(()=>{
    if(!client.contentEnabled || !client.online)return
    let live=true,timer:ReturnType<typeof setTimeout>
    async function load(){
      const page:Page=await client.tool({kind:'subagents',session}).catch(()=>undefined)
      if(!live || !page)return
      set(old=>JSON.stringify(old)===JSON.stringify(page)?old:page)
      if(running)timer=setTimeout(load,5000)
    }
    void load()
    return ()=>{live=false;clearTimeout(timer)}
  },[client,session,client.online,running,count])
  return tree
}

function Row({child,press}:{child:TurnChild,press():void}){
  const {task,agent}=child
  return <Pressable accessibilityRole="button" style={[s.row,{minHeight:44}]} onPress={press}>
    <Icon name="arrow.triangle.branch" size={15}/>
    <Text style={[s.text,{flex:1}]} numberOfLines={2}>{task?.title??agent?.name}</Text>
    <Text style={s.caption}>{agent?labels[agent.status]:task?.issue??task?.state}</Text>
    <Icon name="chevron.right" size={12}/>
  </Pressable>
}

function Detail({client,session,agent,enter,back,close}:Props & {agent:ExternalAgent,enter(agent:ExternalAgent):void,back():void,close():void}){
  const [page,set]=useState<Page>()
  const [note,report]=useState('正在读取…')
  const [offset,more]=useState(0)
  useEffect(()=>{
    let live=true
    void client.tool({kind:'subagents',session,agent:agent.nativeId,offset}).then((value:Page)=>{
      if(!live)return
      set(old=>offset?{...value,messages:[...old?.messages??[],...value.messages??[]]}:value)
      report(value.messages?.length?'':'没有留下记录')
    },()=>{if(live)report('无法读取子任务')})
    return ()=>{live=false}
  },[client,session,agent.nativeId,offset])
  return <SafeAreaView style={s.root}>
    <View style={s.row}>
      <Pressable accessibilityLabel="返回上一级" style={s.tap} onPress={back}><Icon name="chevron.left"/></Pressable>
      <Text numberOfLines={2} style={[s.text,{flex:1}]}>{agent.name} · {labels[agent.status]}</Text>
      <Pressable accessibilityLabel="关闭子任务" style={s.tap} onPress={close}><Icon name="xmark"/></Pressable>
    </View>
    <ScrollView contentContainerStyle={s.content}>
      {page?.agents.filter(a=>a.parentId===agent.nativeId).map(a=><Row key={a.nativeId} child={{agent:a}} press={()=>enter(a)}/>)}
      {page?.messages?.map((m,i)=><View key={i}>
        {!!m.tools?.length && <Operations items={recorded(m.tools)}/>}
        {!!m.text && (m.role==='user'?<Prompt text={m.text}/>:<Response text={m.text}/>)}
      </View>)}
      {!!note && <Text style={s.caption}>{note}</Text>}
      {page?.next!=null && <Button quiet title="加载更多记录" onPress={()=>more(page.next!)}/>}
    </ScrollView>
  </SafeAreaView>
}
export function TurnTasks({client,session,items}:Props & {items:TurnChild[]}){
  const [stack,set]=useState<TurnChild[]>([])
  const back=()=>set(stack.slice(0,-1))
  const close=()=>set([])
  const current=stack.at(-1)
  return <View style={s.inset}>
    <Text style={s.caption}>派出了 {items.length} 个子任务</Text>
    {items.map(child=><Row key={child.agent?.nativeId??child.task!.key} child={child}
      press={()=>child.task?.session?client.view(child.task.session.session):set([child])}/>)}
    {current && <Modal presentationStyle="fullScreen" onRequestClose={back}>
      {current.agent?<Detail key={current.agent.nativeId} client={client} session={session} agent={current.agent}
        enter={agent=>set([...stack,{agent}])} back={back} close={close}/>:
        <NativeChat task={current.task!} parent="主会话" client={client} close={close} back={back}/>}
    </Modal>}
  </View>
}
