import { Pressable, Text, View } from 'react-native'
import type { PhoneActivity, ExternalTurn, ExternalImage } from '@clef/contracts'
import { describe, groups, type ProcessAction } from '@clef/product/process'
import { useMemo, useState, type ReactNode } from 'react'
import type { Client } from './client'
import { PictureView, remotePicture } from './Pictures'
import { Entry, Prompt, SteerLabel } from './MessageTools'
import { colors } from './theme'
import { Icon, s } from './ui'
import { duration } from './reading'

export type Row = ProcessAction & {id?:string,error?:string, summaryLength?:number,outputLength?:number, additions?:number, deletions?:number}
export function action(step:PhoneActivity['steps'][number]):Row {
  const {tool,title,detail,command,state,durationMs,error,output,additions,deletions}=step
  return {id:step.id,name:tool || (title==='搜索'?'search':title),value:detail || command || tool || title,status:state,
    command,ms:durationMs,error,output,additions,deletions}
}
export function recorded(item:Extract<ExternalTurn['process'][number],{kind:'tool'}>, files:ExternalTurn['files']):Row {
  const {name,summary,status,durationMs}=item.tool
  return {name,status,value:summary,ms:durationMs,
    command:/^(bash|exec_command|shell|shell_command|run_command|run_shell_command)$/i.test(name)?summary:undefined,
    ...files.find(f=>summary.includes(f.path)),output:item.output,outputLength:item.outputLength,summaryLength:item.summaryLength,
    error:item.exitCode ? '退出码 '+item.exitCode : undefined}
}

export function Truncated({length,text}:{length?:number,text?:string}) {
  return length && length>(text?.length ?? 0) ? <Text style={s.caption}>已截断，共 {length} 个字符</Text> : null
}

function StepGroup({items}:{items:Row[]}) {
  const [open,show]=useState(false)
  if(items.length===1)return <Step item={items[0]}/>
  const {label,repeat}=describe(items)
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>show(!open)} style={[s.row,{minHeight:52,gap:12}]}>
      <Text style={[s.text,{flex:1}]}>{label}{repeat?' × '+repeat:''}</Text>
      <Icon name={open?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>
    </Pressable>
    {open && <View style={{paddingLeft:12}}>{items.map((item,i)=><Step key={item.id ?? i} item={item}/>)}</View>}
  </View>
}

function Step({item:a}:{item:Row}) {
  const [open,show]=useState(false)
  const {label,examples}=describe([a])
  const failed=a.status==='failed'
  const pending=a.status==='running'||a.status==='in_progress'
  const done=a.status==='done'||a.status==='completed'
  const state=failed?'失败':pending?'进行中':a.status==='stopped'?'已中断':a.status==='skipped'?'已跳过':done?'已完成':'待处理'
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>show(!open)} style={[s.row,{minHeight:52,gap:12}]}>
      <Icon name={failed?'exclamationmark.circle':done?'checkmark.circle.fill':pending?'waveform':'circle'}
        color={failed?colors.red:done?colors.green:colors.muted} size={16}/>
      <Text numberOfLines={2} style={[s.text,{flex:1}]}>{label}{examples?' '+examples:''}{!done?' · '+state:''}</Text>
      {a.ms!=null && <Text style={s.caption}>{a.ms<1000?a.ms+' 毫秒':duration(Math.floor(a.ms/1000))}</Text>}
      <Icon name={open?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>
    </Pressable>
    {open && <View style={s.inset}>
      <Text selectable style={a.command?s.mono:s.text}>{a.command || a.value}</Text>
      <Truncated length={a.summaryLength} text={a.value}/>
      <Text style={s.caption}>{state}
        {a.additions!=null && <Text style={{color:colors.green}}> +{a.additions}</Text>}
        {a.deletions!=null && <Text style={{color:colors.red}}> −{a.deletions}</Text>}
      </Text>
      {!!a.error && <Text selectable style={[s.caption,{color:colors.red}]}>{a.error}</Text>}
      {!!a.output && <>
        <Text style={s.caption}>输出尾部</Text>
        <Text selectable style={s.mono}>{a.output}</Text>
        <Truncated length={a.outputLength} text={a.output}/>
      </>}
    </View>}
  </View>
}

type ProcessItem=ExternalTurn['process'][number]

export function RecordedPrompt({text,images,length,client,session,steer}:{
  text?:string,images?:ExternalImage[],length?:number,client:Client,session:string,steer?:boolean
}) {
  const pictures=useMemo(()=>images?.map(i=>({...remotePicture(client,session,i.file,true),name:i.name}))??[],[images,client,session])
  if(!text && !pictures.length)return null
  return <View style={{gap:8}}>
    {!!text && <Prompt text={text}/>}
    <Truncated text={text} length={length}/>
    {client.contentEnabled ? pictures.map((_,index)=><PictureView key={index} pictures={pictures} index={index}/>) :
      !!pictures.length && <Text style={s.caption}>{pictures.length} 张图片</Text>}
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

export function StepList({items,client,session,omitted,earlier,loading,failed}:{
  items:(Row|Exclude<ProcessItem,{kind:'tool'}>)[],client:Client,session?:string,
  omitted:number,earlier():void,loading:boolean,failed:boolean
}) {
  const rows:ReactNode[]=[]
  const starts:number[]=[]
  let index=0
  let run:Row[]=[]
  function flush(){
    for(const group of groups(run,'mobile')){
      starts.push(index)
      rows.push(<StepGroup key={group[0].id ?? omitted+index} items={group}/>)
      index+=group.length
    }
    run=[]
  }
  for(const item of items) {
    if(!('kind' in item)){run.push(item);continue}
    flush()
    starts.push(index)
    const key=omitted+index++
    if(item.kind==='question'||item.kind==='steer') rows.push(<Exchange key={key} details item={item} client={client} session={session!}/>)
    else if(item.kind==='steps')rows.push(<View key={key}>
      {item.steps.map((step,i)=><Step key={i} item={{name:step.title,value:step.title,status:step.status,summaryLength:step.length}}/>)}
      {item.total!=null && item.total>item.steps.length && <Text style={s.caption}>还有 {item.total-item.steps.length} 步未显示</Text>}
    </View>)
    else rows.push(<View key={key} style={{gap:4,paddingVertical:8}}>
      <Text style={s.caption}>{item.kind==='notification'?'后台通知':item.kind==='thinking'?'思考':'中途说明'}</Text>
      <Text selectable style={s.text}>{item.text}</Text>
      <Truncated text={item.text} length={item.length}/>
      {!!item.outputFile && <Text selectable style={s.caption}>{item.outputFile}</Text>}
    </View>)
  }
  flush()
  const [first,show]=useState(()=>Math.max(0,rows.length-5))
  const hidden=first ? starts[first] ?? 0 : 0
  return <>
    {!!(hidden+omitted) && <Pressable style={[s.row,{gap:8,minHeight:44}]} accessibilityRole="button"
      disabled={loading || (!hidden && !client.online)} onPress={hidden?()=>show(0):earlier}>
      <Text style={[s.caption,{flexShrink:1}]}>更早的 {hidden+omitted} 步未显示 · {hidden?'展开':!client.online?'等待重新连接':loading?'加载中…':
        failed?'读取失败，重试':'加载更早步骤'}</Text>
      <Icon name="chevron.down" size={12} color={colors.muted}/>
    </Pressable>}
    {rows.slice(hidden?first:0)}
  </>
}
