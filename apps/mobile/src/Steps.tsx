import { Pressable, Text, View } from 'react-native'
import type { ExternalTurn, ExternalImage } from '@clef/contracts'
import { description, elapsed, type ProcessStep } from '@clef/product/process'
import { useMemo, useState } from 'react'
import type { Client } from './client'
import { PictureRow, remotePicture } from './Pictures'
import { Entry, Prompt, SteerLabel } from './MessageTools'
import { colors } from './theme'
import { Icon, s } from './ui'
import { FileChanges } from './FileChanges'
import type { ConversationTurn } from './conversation'

export function Truncated({length,text}:{length?:number,text?:string}) {
  return length && length>(text?.length ?? 0) ? <Text style={s.caption}>已截断，共 {length} 个字符</Text> : null
}

type ProcessItem=ExternalTurn['process'][number]

export function RecordedPrompt({text,images,length,client,session,steer}:{
  text?:string,images?:ExternalImage[],length?:number,client:Client,session:string,steer?:boolean
}) {
  const pictures=useMemo(()=>images?.map(i=>({...remotePicture(client,session,i.file,true),name:i.name}))??[],[images,client,session])
  if(!text && !pictures.length)return null
  return <View style={{gap:8}}>
    {!!pictures.length && (client.contentEnabled ? <PictureRow pictures={pictures}/> :
      <Text style={s.caption}>{pictures.length} 张图片</Text>)}
    {!!text && <Prompt text={text}/>}
    <Truncated text={text} length={length}/>
    {steer && <SteerLabel/>}
  </View>
}

export function Exchange({item,session,client,details}:{
  item:Extract<ProcessItem,{kind:'steer'|'question'}>,session:string,client:Client,details?:boolean
}) {
  if(item.kind==='steer')return <RecordedPrompt {...item} session={session} client={client} steer/>
  const {title,answer,options}=item.question
  return <View style={{gap:8}}>
    <Entry name="checkmark.shield" label={title || '回答问题'} text={answer || '未回答'}/>
    <Truncated length={item.titleLength} text={title}/>
    <Truncated length={item.answerLength} text={answer}/>
    {details && options.map((option,i)=><View key={i}>
      <Text selectable style={s.caption}>{i+1} · {option}</Text>
      <Truncated length={item.optionLengths?.[i]} text={option}/>
    </View>)}
    {details && item.optionCount!=null && item.optionCount>options.length && <Text style={s.caption}>还有 {item.optionCount-options.length} 个选项未显示</Text>}
  </View>
}

export function Step({item,turn,client,session,agent}:{item:ProcessStep,turn:ConversationTurn,client:Client,session:string,agent?():void}) {
  const [open,set]=useState(false)
  const files=item.category==='edit' ? turn.files.filter(f=>item.paths?.some(path=>path===f.path || path.endsWith('/'+f.path))) : []
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={agent ?? (()=>set(!open))}
      style={[s.row,{minHeight:44,gap:7}]}>
      <Text style={[s.summary,{flex:1,color:colors.soft}]} numberOfLines={1} ellipsizeMode="middle">{description(item)}</Text>
      {item.ms!=null && item.ms>=1000 && <Text style={s.caption}>{elapsed(item.ms)}</Text>}
      <Icon name={open?'chevron.down':'chevron.right'} size={12} color={colors.dim}/>
    </Pressable>
    {open && <View style={{backgroundColor:colors.rail,borderRadius:16,paddingVertical:12,paddingHorizontal:13,marginTop:5,marginBottom:7,gap:6}}>
      {!!item.command && <Text selectable style={s.mono}>$ {item.command}</Text>}
      {item.outputTruncated && <Text style={s.caption}>输出（末尾部分）</Text>}
      {!!item.output && <Text selectable style={s.mono}>{item.output}</Text>}
      {!item.output && !item.command && !!item.value && <Text selectable style={s.text}>{item.value}</Text>}
      {item.exitCode!=null && <Text style={s.caption}>退出码 {item.exitCode}</Text>}
      {!!item.error && item.error!==item.output && item.error!=='退出码 '+item.exitCode &&
        <Text selectable style={s.mono}>{item.error}</Text>}
      {!!files.length && <FileChanges files={files} client={client} session={session} turn={turn.id}/>}
    </View>}
  </View>
}
