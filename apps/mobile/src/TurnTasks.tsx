import { useEffect, useState } from 'react'
import { Modal, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { ExternalAgent, ExternalTool } from '@clef/contracts'
import type { AgentTree, TurnChild } from './dispatch'
import type { Client } from './client'
import { NativeChat } from './DispatchPanel'
import { Recorded } from './Recorded'
import { refreshTurns, type TurnPage } from './reading'
import { recordedTurns } from '../../../packages/provider-admin/src/turns.ts'
import { colors } from './theme'
import { Icon, s } from './ui'

type Props={client:Client,session:string}
type Page=AgentTree & TurnPage & {messages?:{role:'assistant'|'user'|'tool',text:string,steer?:boolean,tools?:ExternalTool[]}[]}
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
  return <Pressable accessibilityRole="button" style={[s.row,{minHeight:28,gap:8}]} hitSlop={8} onPress={press}>
    <Text numberOfLines={1} style={[s.caption,{flex:1}]}>{task?.title??agent?.name}</Text>
    <Text style={s.caption}>{agent?labels[agent.status]:task?.issue??task?.state}</Text>
    <Icon name="chevron.right" size={12} color={colors.muted}/>
  </Pressable>
}

function Detail({client,session,agent,enter,back,close}:Props & {agent:ExternalAgent,enter(agent:ExternalAgent):void,back():void,close():void}){
  const [page,set]=useState<Page>()
  const [note,report]=useState('正在读取…')
  const id=agent.nativeId
  const current=page?.agents.find(a=>a.nativeId===id) ?? agent
  useEffect(()=>{
    if(!client.online)return
    let live=true,timer:ReturnType<typeof setTimeout>
    async function load(){
      try{
        const action={kind:'subagents',session,agent:id} as const
        let value:Page=await client.tool({...action,...(client.turnHistory?{turnOffset:0}:{offset:0})})
        // Older computers send the oldest messages first.
        while(live && !value.turns && value.next!=null){
          const next:Page=await client.tool({...action,offset:value.next})
          value={...next,messages:[...value.messages ?? [],...next.messages ?? []]}
        }
        if(!live)return
        const status=value.agents.find(a=>a.nativeId===id)?.status ?? agent.status
        if(value.messages){
          const terminal=status==='failed'||status==='stopped'?status:undefined
          const messages=value.messages.map(({tools,...m},i,all)=>({...m,meta:{tools},state:i===all.length-1?terminal:undefined}))
          value.turns=recordedTurns(messages,undefined,status==='running')
        }
        set(old=>refreshTurns(old,value))
        report(value.turns?.length?'':'没有留下记录')
        if(status==='running')timer=setTimeout(load,2000)
      }catch{
        if(live)report('无法读取子任务')
      }
    }
    void load()
    return ()=>{live=false;clearTimeout(timer)}
  },[client,session,id,agent.status,client.online])
  async function earlier(){
    const value:Page=await client.tool({kind:'subagents',session,agent:id,turnOffset:page!.next!}).catch(()=>undefined)
    if(!value?.turns)return report('无法读取更早对话')
    set(old=>old && old.next===page?.next && old.revision===value.revision ?
      {...old,next:value.next,turns:value.turns!.concat(old.turns ?? [])}:old)
    report('')
  }
  return <SafeAreaView style={s.root}>
    <View style={s.row}>
      <Pressable accessibilityLabel="返回上一级" style={s.tap} onPress={back}><Icon name="chevron.left"/></Pressable>
      <Text numberOfLines={2} style={[s.text,{flex:1}]}>{current.name} · {labels[current.status]}</Text>
      <Pressable accessibilityLabel="关闭子任务" style={s.tap} onPress={close}><Icon name="xmark"/></Pressable>
    </View>
    <Recorded client={client} session={session} turns={page?.turns ?? []} note={client.online?note:'等待重新连接…'}
      more={page?.next!=null?earlier:undefined}
      process={(processTurn,before)=>client.tool({kind:'subagents',session,agent:id,processTurn,before}).catch(()=>undefined)}
      replace={turn=>set(old=>old && old.revision===page?.revision ?
        {...old,turns:old.turns?.map(t=>t.number===turn.number?turn:t)}:old)}>
      {page?.agents.filter(a=>a.parentId===id).map(a=><Row key={a.nativeId} child={{agent:a}} press={()=>enter(a)}/>)}
    </Recorded>
  </SafeAreaView>
}
export function TurnTasks({client,session,items}:Props & {items:TurnChild[]}){
  const [stack,set]=useState<TurnChild[]>([])
  const [expanded,expand]=useState(false)
  const back=()=>set(stack.slice(0,-1))
  const close=()=>set([])
  const current=stack.at(-1)
  return <View style={{gap:8}}>
    <Text style={s.caption}>派出 {items.length} 个子任务</Text>
    {(expanded?items:items.slice(0,3)).map(child=><Row key={child.agent?.nativeId??child.task!.key} child={child}
      press={()=>child.task?.session?client.view(child.task.session.session):set([child])}/>)}
    {!expanded && items.length>3 && <Pressable accessibilityRole="button" hitSlop={8}
      style={{alignSelf:'flex-start',minHeight:28,justifyContent:'center'}} onPress={()=>expand(true)}>
      <Text style={s.caption}>还有 {items.length-3} 个</Text>
    </Pressable>}
    {current && <Modal presentationStyle="fullScreen" onRequestClose={back}>
      {current.agent?<Detail key={current.agent.nativeId} client={client} session={session} agent={current.agent}
        enter={agent=>set([...stack,{agent}])} back={back} close={close}/>:
        <NativeChat task={current.task!} parent="主会话" client={client} close={close} back={back}/>}
    </Modal>}
  </View>
}
