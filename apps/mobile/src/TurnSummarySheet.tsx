import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import type { Client } from './client'
import { timeDivider, turnSummary, type ConversationTurn } from './conversation'
import { compactTokens } from './dispatch'
import { duration } from './reading'
import { Sheet } from './Sheet'
import { colors } from './theme'
import { EmptyState, Icon, s } from './ui'

export function TurnSummarySheet({client,turns,info,go,close,back}:{
  client:Client,turns:ConversationTurn[],info?:{totals?:{durationMs?:number},context?:{contextUsed?:number,contextLimit?:number}},
  go(id:string):void,close():void,back?:()=>void
}){
  const [query,type]=useState('')
  const [filter,select]=useState(0)
  const timeline=client.timeline!
  const rows=turnSummary(timeline,turns,client.summary.decisions.filter(d=>d.sessionId===client.selected).map(d=>d.decision))
  const filters=[rows,rows.filter(r=>r.changed),rows.filter(r=>r.decision),rows.filter(r=>r.child)]
  const incomplete=!client.online || !client.contentEnabled || timeline.more
  const files=new Set(turns.flatMap(t=>t.files.map(f=>f.path)))
  const ms=info?.totals?.durationMs
  const text=query.trim().toLowerCase()
  const visible=filters[filter].filter(({turn})=>!text || [turn.user,turn.result.join('\n') || turn.error || turn.running,
    ...turn.files.map(f=>f.path)].some(v=>v?.toLowerCase().includes(text)))
  return <Sheet title={'会话汇总 · 共 '+rows.length+' 轮'} close={close} back={back} height="84%">
    <TextInput style={[s.search,{marginHorizontal:0}]} value={query} onChangeText={type} clearButtonMode="while-editing"
      placeholderTextColor={colors.muted} placeholder="搜索本会话的提问、结论或文件"/>
    <View style={[s.row,s.card]}>
      {[[ '总用时',ms==null?'—':duration(Math.round(ms/1000))],
        ['改动',incomplete && !files.size?'—':files.size+' 个文件'],
        ['上下文',compactTokens(info?.context?.contextUsed)+' / '+compactTokens(info?.context?.contextLimit)]].map(([name,value])=>
        <View key={name} style={[s.col,{alignItems:'center'}]}><Text style={s.caption}>{name}</Text><Text style={s.drawerLabel}>{value}</Text></View>)}
    </View>
    {incomplete && <Text style={s.caption}>{!client.online?'连接已断开，部分汇总信息暂不可用':'当前引擎未提供完整的时间线信息'}</Text>}
    <View style={[s.row,{gap:5,paddingVertical:10}]}>
      {['全部','含改动','有决策/检查','子会话'].map((name,i)=>
        <Pressable key={name} accessibilityRole="button" accessibilityState={{selected:i===filter}} onPress={()=>select(i)}
          style={{flexShrink:1,borderRadius:15,paddingHorizontal:9,paddingVertical:6,backgroundColor:i===filter?colors.green:colors.surface}}>
          <Text style={[s.caption,{color:i===filter?'white':colors.soft}]}>{name} {i && incomplete && !filters[i].length?'—':filters[i].length}</Text>
        </Pressable>)}
    </View>
    {!visible.length && <EmptyState compact icon="magnifyingglass" title="没有匹配的轮次"/>}
    {visible.toReversed().map(({turn,number,changed,decision,child})=>{
      const answer=turn.result.join('\n') || turn.error || turn.running
      return <Pressable key={turn.id} accessibilityRole="button" accessibilityHint="跳到这一轮"
        style={[s.card,{padding:12,gap:5,marginBottom:8}]} onPress={()=>go(turn.id)}>
        <View style={s.row}>
          <Text style={s.responseTitle}>第 {number} 轮</Text>
          {!!turn.startedAt && <Text style={s.caption}>{timeDivider(turn.startedAt)}</Text>}
          <Text style={[s.caption,{marginLeft:'auto'}]}>{[turn.id===client.jump && '已定位',changed && turn.fileCount+' 个文件',decision && '决策/检查',child && '子会话'].filter(Boolean).join(' · ')}</Text>
          <Icon name="chevron.right" size={12} color={colors.dim}/>
        </View>
        <Text numberOfLines={2} style={[s.text,{fontWeight:'500'}]}><Text style={{color:colors.blue}}>问　</Text>{turn.user || '附件'}</Text>
        {!!answer && <Text numberOfLines={2} style={s.muted}>答　{answer}</Text>}
      </Pressable>
    })}
  </Sheet>
}
